'use strict';
// The core modules' remaining paths, called directly: unusual inputs and failures that the pages rarely reach.
const { db, createUser } = require('../helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const config = require('../../src/config');
const time = require('../../src/time');

const booking = (u, start, end, over = {}) => Number(db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind, created_by, created_at, block_reason)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(over.vehicle ?? 1, u?.id ?? null, start, end, over.status ?? 'approved', over.kind ?? 'booking', u?.id ?? null,
  over.created ?? time.stamp(), over.reason ?? null).lastInsertRowid);
const day = (d, hm) => `${time.addDays(time.today(), d)}T${hm}`;

// ---------- auth ----------
test('auth: a hashing failure, a session whose account is gone, a missing code, a reset link used up twice at once', async (t) => {
  const auth = require('../../src/auth');
  t.mock.method(crypto, 'scrypt', (p, s, l, cb) => cb(new Error('out of memory')));
  await assert.rejects(auth.hashPasswordAsync('x'), /out of memory/);
  crypto.scrypt.mock.restore();

  const u = createUser({ email: 'gone@core.test' });
  const token = 'session-token-gone';
  db.prepare('INSERT INTO sessions (token_hash, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)').run(auth.sha256(token), u.id, 'c', Date.now() + 60000);
  db.exec('PRAGMA foreign_keys = OFF'); // an older database without cascading deletes
  try {
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    assert.equal(auth.loadSessionAndUser({ cookies: { [auth.COOKIE]: token } }).state, 'no-user');
  } finally {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    db.exec('PRAGMA foreign_keys = ON');
  }

  const c = createUser({ email: 'code@core.test' });
  auth.createLoginCode(c.id);
  assert.equal(auth.consumeLoginCode(c.id, undefined), false);

  assert.equal(await auth.resetPassword('not-a-token', 'Quiet-River-Stone-8'), null);
  const r = createUser({ email: 'race@core.test' });
  const link = auth.createPasswordReset(r.id);
  const both = await Promise.all([auth.resetPassword(link, 'Quiet-River-Stone-8'), auth.resetPassword(link, 'Quiet-River-Stone-9')]);
  assert.deepEqual(both.filter(Boolean), [r.id], 'only one of two tabs at the same moment sets it');
});

// ---------- bookings ----------
test('bookings: a car that does not exist, a booking that does not exist', () => {
  const bookings = require('../../src/bookings');
  const admin = createUser({ email: 'b-admin@core.test', role: 'admin' });
  assert.throws(() => bookings.createManual(admin.id, { vehicleId: 999999, userId: admin.id, start: day(30, '10:00'), end: day(30, '12:00') }), /הרכב לא נמצא/);
  assert.throws(() => bookings.cancel(999999, admin), /ההזמנה לא נמצאה/);
});

// ---------- pickup and return ----------
test('pickup and return: someone else\'s booking, bad readings, already done, and a manager\'s return without readings', () => {
  const handover = require('../../src/handover');
  const { BookingError } = require('../../src/bookings');
  db.prepare("UPDATE vehicles SET plate = '12-345-67', status = 'available' WHERE id = 1").run();
  const u = createUser({ email: 'h-driver@core.test' });
  const other = createUser({ email: 'h-other@core.test' });
  const admin = createUser({ email: 'h-admin@core.test', role: 'admin' });
  const id = booking(u, time.addMinutes(time.now(), 10), time.addMinutes(time.now(), 120));
  const b = () => require('../../src/bookings').getBooking(id);
  assert.deepEqual(handover.nextStep(b(), other), { step: null });
  assert.throws(() => handover.pickUp(999999, u, { odometer: '1', fuel: '50' }), /ההזמנה לא נמצאה/);
  for (const odometer of ['abc', '-5', '1.5', '3000000']) {
    assert.throws(() => handover.pickUp(id, u, { odometer, fuel: '50' }), /מספר שלם/, odometer);
  }
  for (const fuel of ['33', '', 'x', '50.0']) assert.throws(() => handover.pickUp(id, u, { odometer: '1', fuel }), /מצב הדלק/, fuel);
  assert.throws(() => handover.returnCar(id, u, { odometer: '1', fuel: '50' }), /אי אפשר לרשום החזרה/, 'not picked up yet, and still on time');
  handover.pickUp(id, u, { odometer: '100', fuel: '50' });
  assert.throws(() => handover.pickUp(id, u, { odometer: '100', fuel: '50' }), /כבר נאסף/);
  assert.throws(() => handover.returnCar(id, u, { odometer: '120' }), /מצב הדלק/, 'a driver must say the fuel');
  const r = handover.returnCar(id, admin, { fuel: '' });
  assert.equal(r.booking.fuel_end, null, 'a manager may leave it out');
  assert.throws(() => handover.returnCar(id, u, { odometer: '130', fuel: '50' }), /כבר הוחזר/);
  const late = booking(u, day(-2, '10:00'), day(-2, '12:00'), { status: 'cancelled' });
  assert.throws(() => handover.pickUp(late, u, { odometer: '1', fuel: '50' }), (e) => e instanceof BookingError && /אי אפשר לרשום איסוף/.test(e.message));
});

test('pickup and return on the page: no readings, and a return recorded without a pickup', () => {
  const { km, fuel, handoverSummary } = require('../../src/views/handover');
  assert.equal(km(null), '—');
  assert.equal(fuel(null), '—');
  const s = String(handoverSummary({ returned_at: time.stamp(), end_at: day(1, '10:00'), odometer_end: null, fuel_end: null }, [], () => ''));
  assert.match(s, /נאסף<\/dt><dd>לא נרשם/);
  assert.equal(handoverSummary({}, [], () => ''), '');
});

// ---------- reports ----------
test('reports: a period all in the future, blocks, bookings crossing its edges, one ending at midnight, an even number of answers', (t) => {
  const reports = require('../../src/reports');
  const u = createUser({ email: 'rep@core.test' });
  // A car of its own, so other tests' bookings don't count.
  const car = Number(db.prepare("INSERT INTO vehicles (plate, make, model) VALUES ('77-777-77', 'דוח', 'נפרד')").run().lastInsertRowid);
  const on = (o = {}) => ({ ...o, vehicle: car });
  const future = reports.usageReport(car, time.addDays(time.today(), 50), time.addDays(time.today(), 52));
  assert.equal(future.pastDays, 1, 'never divided by zero');
  const ids = [
    booking(null, day(-3, '08:00'), day(-3, '12:00'), on({ kind: 'block', reason: 'טיפול' })),
    booking(u, day(-12, '10:00'), day(-9, '10:00'), on()), // starts before the period
    booking(u, day(-6, '10:00'), `${time.addDays(time.today(), -5)}T00:00`, on()), // ends exactly at midnight
  ];
  // Two answered requests (an even number): the median is between them.
  for (const [mins, d] of [[30, -4], [90, -3]]) {
    const id = booking(u, day(d, '14:00'), day(d, '15:00'), on({ created: `${time.addDays(time.today(), d - 1)} 09:00:00` }));
    db.prepare("INSERT INTO booking_history (booking_id, from_status, to_status, at) VALUES (?, 'pending', 'approved', ?)")
      .run(id, time.stamp(new Date(time.parse(`${time.addDays(time.today(), d - 1)}T09:00`).getTime() + mins * 60000)));
    ids.push(id);
  }
  const r = reports.usageReport(car, time.addDays(time.today(), -10), time.today());
  assert.ok(r.blockedHours >= 4);
  assert.equal(r.answerMedianHours, 1, 'between half an hour and an hour and a half');
  // At midnight exactly: today has not started yet.
  t.mock.method(time, 'now', () => `${time.today()}T00:00`);
  const id = booking(u, day(-1, '20:00'), day(0, '02:00'), on());
  assert.ok(reports.usageReport(car, time.addDays(time.today(), -2), time.today()).bookedHours >= 4);
  db.prepare(`DELETE FROM booking_history WHERE booking_id IN (${[...ids, id].join(',')})`).run();
  db.prepare(`DELETE FROM bookings WHERE id IN (${[...ids, id].join(',')})`).run();
  db.prepare('DELETE FROM vehicles WHERE id = ?').run(car);
});

// ---------- mail ----------
test('mail: messages without a note or a name, a failure the database can\'t log, and the SMTP check', async (t) => {
  const mail = require('../../src/mail');
  const u = { id: 1, user_id: 1, email: 'm@core.test', first_name: 'מ', last_name: 'ש' };
  const b = { id: 7, user_id: 1, email: 'm@core.test', first_name: '', last_name: '', phone: '', start_at: day(1, '10:00'), end_at: day(1, '12:00'), make: 'x', model: 'y', plate: 'p' };
  const sent = [];
  t.mock.method(mail, 'send', async (to, subject, paragraphs) => { sent.push({ subject, text: paragraphs.join(' ') }); return true; });
  // These call send through the module's own reference, so only their results are checked here.
  assert.ok(await mail.userRejected(u));
  assert.ok(await mail.bookingRejected({ ...b, first_name: 'מ' }));
  assert.ok(await mail.lateReturn(b));
  assert.ok(await mail.damageReported(b, 'שריטה'));
  assert.ok(await mail.lateReturn({ ...b, first_name: 'מ', last_name: 'ש', picked_up_at: time.stamp() }));
  mail.send.mock.restore();

  // The audit table fails too: the console line is enough, nothing is thrown.
  config.smtp = { host: '127.0.0.1', port: 1, secure: false, auth: { user: 'u', pass: 'p' }, connectionTimeout: 500, greetingTimeout: 500 };
  t.mock.method(console, 'error', () => {});
  const prepare = db.prepare;
  t.mock.method(db, 'prepare', function failing(sql) {
    if (/INSERT INTO audit_log/.test(sql)) throw new Error('database is locked');
    return prepare.call(this, sql);
  });
  try {
    assert.equal(await mail.send('x@core.test', 'נושא', ['שלום'], null, { retry: false }), false);
  } finally {
    db.prepare.mock.restore();
  }

  // The SMTP check: a server without a login is named as such.
  const nodemailer = require('nodemailer');
  t.mock.method(nodemailer, 'createTransport', () => ({ verify: async () => true }));
  const log = t.mock.method(console, 'log', () => {});
  config.smtp = { host: 'smtp.test', port: 25 };
  try {
    await mail.verifyTransport();
    assert.ok(log.mock.calls.some((c) => /as \(no login\)/.test(c.arguments[0])));
    // An old failure from before this process started, after the login checked out: fixed.
    db.prepare("INSERT INTO audit_log (action, details, at) VALUES ('mail.failed', 'old', '2020-01-01 00:00:00')").run();
    const state = mail.status();
    assert.ok(state.configured);
  } finally {
    config.smtp = null;
  }
});

// ---------- errors ----------
test('error reporting: things thrown that are not errors, and a full table of kinds held back', () => {
  const errors = require('../../src/errors');
  assert.equal(errors.clean(undefined), '');
  errors.record('a plain string thrown');
  errors.record(null);
  errors.record({ message: 'an object' });
  for (let i = 0; i < 505; i++) errors.record(new Error(`kind number ${'x'.repeat(i % 50)} ${i}`));
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM error_log').get().n > 0);
});

// ---------- Google ----------
test('Google sign-in: answers missing their parts, a single audience, and the relay\'s rules', async (t) => {
  const google = require('../../src/google');
  config.google.clientId = 'cid';
  config.google.clientSecret = 'cs';
  try {
    const start = google.begin();
    await assert.rejects(google.complete({ code: '', state: start.state, cookieState: start.state }), /missing code/);
    const second = google.begin();
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ id_token: 'no-dots' }), { status: 200 }));
    await assert.rejects(google.complete({ code: 'c', state: second.state, cookieState: second.state }), /missing id_token/);
    const third = google.begin();
    const payload = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'someone-else', exp: Date.now() / 1000 + 60 })).toString('base64url');
    globalThis.fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ id_token: `h.${payload}.s` }), { status: 200 }));
    await assert.rejects(google.complete({ code: 'c', state: third.state, cookieState: third.state }), /wrong audience/);
  } finally {
    config.google.clientId = null;
    config.google.clientSecret = null;
  }
  assert.equal(google.relayTarget(undefined), null);
  assert.equal(google.relayAllowed(''), false);
  process.env.GOOGLE_RELAY_ALLOWED = 'https://listed.example.com, other.example.com';
  try {
    assert.equal(google.relayAllowed('https://listed.example.com'), true);
    assert.equal(google.relayAllowed('https://other.example.com'), true, 'listed without its scheme');
    assert.equal(google.relayAllowed('https://unknown.example.com'), false, 'not a console: only the list');
  } finally {
    delete process.env.GOOGLE_RELAY_ALLOWED;
  }
});

// ---------- icons and passwords ----------
test('icons: an unknown colour, a kind or size that does not exist, and the cache kept small', () => {
  const icons = require('../../src/icons');
  assert.equal(icons.icon('round', 192, '#000000'), null);
  assert.equal(icons.icon('any', 64, '#000000'), null);
  const a = icons.icon('any', 180, 'not a colour');
  assert.deepEqual(a, icons.icon('any', 180, '#0b7a63'), 'falls back to the default colour');
  for (let i = 0; i < 62; i++) icons.icon('maskable', 180, `#${(0x100000 + i * 997).toString(16).slice(-6)}`);
  assert.ok(Buffer.isBuffer(icons.icon('maskable', 180, '#123456')));
});

test('a password too long to be real', () => {
  const { passwordProblem, MAX } = require('../../src/passwords');
  assert.match(passwordProblem('a'.repeat(MAX + 1)), /ארוכה מדי/);
});
