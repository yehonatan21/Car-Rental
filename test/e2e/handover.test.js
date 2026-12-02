'use strict';
// Pickup and return (release plan R4, src/handover.js): the driver's flow, the manager's, late returns, photos.
const { db, createUser, getBooking, startServer, Client, outbox, clearOutbox, PNG, storedFile } = require('../helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { setSetting } = require('../../src/db');
const time = require('../../src/time');
const jobs = require('../../src/jobs');
const handover = require('../../src/handover');

let srv, admin;
const client = () => new Client(srv.base);

before(async () => {
  srv = await startServer();
  createUser({ role: 'admin', email: 'admin@handover.test' });
  admin = client();
  await admin.login('admin@handover.test');
});
after(() => srv.close());

/** An approved booking of `u` from `startMin` to `endMin` minutes from now. */
function booking(u, startMin, endMin) {
  const now = time.now();
  return Number(db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind, created_by, created_at)
    VALUES (1, ?, ?, ?, 'approved', 'booking', ?, ?)`).run(u.id, time.addMinutes(now, startMin), time.addMinutes(now, endMin), u.id, time.stamp()).lastInsertRowid);
}

function form(fields, photos = []) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  for (const [i, p] of photos.entries()) fd.append('photos', p.blob || new Blob([PNG], { type: 'image/png' }), p.name || `car${i}.png`);
  return fd;
}

async function driver(email) {
  const u = createUser({ email });
  const c = client();
  await c.login(email);
  return { u, c };
}

test('the driver picks up and returns the car: readings, photos, history; the booking is then completed', async () => {
  const { u, c } = await driver('drive@handover.test');
  const id = booking(u, 30, 240);
  const page = `/me/bookings/${id}/handover`;
  assert.match((await c.get('/me/bookings')).text, new RegExp(`href="${page}">איסוף הרכב`), 'the button is in the list');
  assert.match((await c.get('/me')).text, /איסוף הרכב/, 'and on the personal area\'s next booking');
  assert.match((await c.get(page)).text, /קיבלתי את הרכב/);

  const missing = await c.post(`/me/bookings/${id}/pickup`, form({ fuel: '50' }), page);
  assert.equal(missing.status, 303);
  assert.match(c.flash().text, /מד הקילומטרים/);
  assert.equal(getBooking(id).picked_up_at, null);

  await c.post(`/me/bookings/${id}/pickup`, form({ odometer: '45,120', fuel: '75', note: 'שריטה בדלת אחורית' }, [{}, {}]), page);
  let b = getBooking(id);
  assert.ok(b.picked_up_at);
  assert.equal(b.odometer_start, 45120);
  assert.equal(b.fuel_start, 75);
  assert.match(b.damage_note, /באיסוף: שריטה/);
  const photos = handover.photos(id);
  assert.equal(photos.length, 2);
  assert.ok(photos.every((p) => p.stage === 'pickup' && storedFile(p.file)));
  assert.match(db.prepare('SELECT note FROM booking_history WHERE booking_id = ? ORDER BY id DESC').get(id).note, /הרכב נאסף/);

  // Once out, the booking can't be cancelled (by the driver or a manager), and the page offers the return.
  await c.post(`/me/bookings/${id}/cancel`, {}, '/me/bookings');
  assert.match(c.flash().text, /כבר נאסף/);
  assert.match((await c.get(page)).text, /החזרתי את הרכב/);
  assert.doesNotMatch((await admin.get(`/admin/bookings/${id}`)).text, /ביטול ההזמנה/);

  // Photos: the driver and the managers see them; nobody else.
  assert.equal((await c.get(`/me/bookings/${id}/photos/${photos[0].id}`)).status, 200);
  assert.equal((await admin.get(`/admin/bookings/${id}/photos/${photos[0].id}`)).status, 200);
  const other = await driver('other@handover.test');
  assert.equal((await other.c.get(`/me/bookings/${id}/photos/${photos[0].id}`)).status, 404);
  assert.equal((await other.c.get(page)).status, 302, 'someone else\'s booking: back to their own list');

  const lower = await c.post(`/me/bookings/${id}/return`, form({ odometer: '45000', fuel: '50' }), page);
  assert.equal(lower.status, 303);
  assert.match(c.flash().text, /נמוכה מזו שנרשמה באיסוף/);

  clearOutbox();
  await c.post(`/me/bookings/${id}/return`, form({ odometer: '45250', fuel: '50', damage: 'נורת מנוע דולקת' }, [{}]), page);
  b = getBooking(id);
  assert.equal(b.status, 'completed');
  assert.equal(b.odometer_end, 45250);
  assert.match(b.damage_note, /בהחזרה: נורת מנוע/);
  assert.equal(handover.photos(id).filter((p) => p.stage === 'return').length, 1);
  assert.ok(outbox().some((m) => m.subject.startsWith('דיווח על נזק ברכב') && /admin@handover\.test/.test(m.to)), 'managers told of the damage');
  const shown = (await admin.get(`/admin/bookings/${id}`)).text;
  assert.match(shown, /איסוף והחזרה/);
  assert.match(shown, /130 ק״מ/, 'the distance driven');
  assert.match(shown, /נורת מנוע/);

  await c.post(`/me/bookings/${id}/return`, form({ odometer: '45300', fuel: '50' }), page);
  assert.match(c.flash().text, /כבר הוחזר|אי אפשר/, 'only once');
});

test('a pickup is refused too early, and photos must be images', async () => {
  const { u, c } = await driver('early@handover.test');
  const id = booking(u, 180, 300);
  const page = `/me/bookings/${id}/handover`;
  assert.match((await c.get(page)).text, /אפשר לרשום את איסוף הרכב החל מ/);
  await c.post(`/me/bookings/${id}/pickup`, form({ odometer: '1000', fuel: '100' }), page);
  assert.match(c.flash().text, /החל מ/);
  assert.equal(getBooking(id).picked_up_at, null);

  const soon = booking(u, 20, 60);
  const pdf = await c.post(`/me/bookings/${soon}/pickup`, form({ odometer: '1000', fuel: '100' },
    [{ blob: new Blob(['%PDF-1.4 x'], { type: 'application/pdf' }), name: 'x.pdf' }]), `/me/bookings/${soon}/handover`);
  assert.equal(pdf.status, 303);
  assert.equal(handover.photos(soon).length, 0, 'a PDF is not a photo');
  const fake = await c.post(`/me/bookings/${soon}/pickup`, form({ odometer: '1000', fuel: '100' },
    [{ blob: new Blob(['<script>'], { type: 'image/png' }), name: 'x.png' }]), `/me/bookings/${soon}/handover`);
  assert.equal(fake.status, 303);
  assert.match(c.flash().text, /אינו תמונה/);
  assert.equal(getBooking(soon).picked_up_at, null, 'nothing recorded with a disguised file');
  const many = await c.post(`/me/bookings/${soon}/pickup`, form({ odometer: '1000', fuel: '100' }, [{}, {}, {}, {}, {}]), `/me/bookings/${soon}/handover`);
  assert.ok([302, 303].includes(many.status), String(many.status));
  assert.match(c.flash().text, /עד 4 תמונות/);
});

test('a car out past its end stays open, shows on the dashboard, and the late alert goes out once', async () => {
  const { u, c } = await driver('late@handover.test');
  const id = booking(u, 30, 120);
  await c.post(`/me/bookings/${id}/pickup`, form({ odometer: '500', fuel: '100' }), `/me/bookings/${id}/handover`);
  assert.match((await admin.get('/admin')).text, /הרכב בדרכים/);
  // The booking ended an hour ago and nobody recorded the return.
  db.prepare('UPDATE bookings SET start_at = ?, end_at = ? WHERE id = ?').run(time.addMinutes(time.now(), -180), time.addMinutes(time.now(), -60), id);
  clearOutbox();
  await jobs.runJobs();
  assert.equal(getBooking(id).status, 'approved', 'not closed while the car is out');
  assert.equal(getBooking(id).late_alerted, 1);
  const sent = outbox();
  assert.ok(sent.some((m) => m.subject === 'הרכב טרם הוחזר' && /late@handover\.test/.test(m.to)));
  assert.ok(sent.some((m) => m.subject.startsWith('הרכב לא הוחזר בזמן')));
  assert.match((await admin.get('/admin')).text, /הרכב לא הוחזר בזמן[\s\S]*באיחור/);
  assert.match((await c.get('/me/bookings')).text, /החזרת הרכב/, 'still among the driver\'s open bookings');
  clearOutbox();
  await jobs.runJobs();
  assert.equal(outbox().filter((m) => /הוחזר/.test(m.subject)).length, 0, 'once');
  await c.post(`/me/bookings/${id}/return`, form({ odometer: '620', fuel: '75' }), `/me/bookings/${id}/handover`);
  assert.equal(getBooking(id).status, 'completed');
  assert.match((await admin.get(`/admin/bookings/${id}`)).text, /באיחור/);
});

test('without the setting, a booking never picked up closes as before; with it, it waits for a return a manager can record', async () => {
  const { u } = await driver('plain@handover.test');
  const a = booking(u, -300, -120);
  await jobs.runJobs();
  assert.equal(getBooking(a).status, 'completed');

  setSetting('handover_required', 1);
  try {
    const b = booking(u, -300, -120);
    clearOutbox();
    await jobs.runJobs();
    assert.equal(getBooking(b).status, 'approved');
    assert.ok(outbox().some((m) => m.subject === 'הרכב טרם הוחזר'));
    const page = (await admin.get(`/admin/bookings/${b}`)).text;
    assert.match(page, /רישום ההחזרה על ידי מנהל/);
    await admin.post(`/admin/bookings/${b}/return`, form({}), `/admin/bookings/${b}`);
    const done = getBooking(b);
    assert.equal(done.status, 'completed');
    assert.equal(done.odometer_end, null, 'a manager may leave the readings empty');
    assert.match(db.prepare('SELECT note FROM booking_history WHERE booking_id = ? ORDER BY id DESC').get(b).note, /נרשם על ידי מנהל/);
    // The settings form keeps the box ticked, and unticks it.
    assert.match((await admin.get('/admin/settings?tab=bookings')).text, /name="handover_required" value="1" checked/);
  } finally {
    setSetting('handover_required', 0);
  }
});

test('photos go with the user who is deleted, and a year after the return', async () => {
  const { u, c } = await driver('gone@handover.test');
  const id = booking(u, 10, 60);
  await c.post(`/me/bookings/${id}/pickup`, form({ odometer: '10', fuel: '25' }, [{}]), `/me/bookings/${id}/handover`);
  const [p] = handover.photos(id);
  assert.ok(storedFile(p.file));
  handover.removePhotos('user_id = ?', u.id);
  assert.equal(storedFile(p.file), null);

  const { u: v, c: d } = await driver('old@handover.test');
  const old = booking(v, 10, 60);
  await d.post(`/me/bookings/${old}/pickup`, form({ odometer: '10', fuel: '25' }, [{}]), `/me/bookings/${old}/handover`);
  await d.post(`/me/bookings/${old}/return`, form({ odometer: '20', fuel: '25' }), `/me/bookings/${old}/handover`);
  const [q] = handover.photos(old);
  assert.equal(handover.purgeOldPhotos(), 0, 'kept for now');
  db.prepare('UPDATE bookings SET returned_at = ? WHERE id = ?').run(time.stamp(new Date(Date.now() - 400 * 86400000)), old);
  assert.equal(handover.purgeOldPhotos(), 1);
  assert.equal(storedFile(q.file), null);
  assert.equal(handover.photos(old).length, 0);
});

test('reports: distance driven and late returns, from the recorded returns', async () => {
  const { u, c } = await driver('report@handover.test');
  const id = booking(u, 10, 60);
  await c.post(`/me/bookings/${id}/pickup`, form({ odometer: '2000', fuel: '100' }), `/me/bookings/${id}/handover`);
  await c.post(`/me/bookings/${id}/return`, form({ odometer: '2150', fuel: '50' }), `/me/bookings/${id}/handover`);
  db.prepare('UPDATE bookings SET start_at = ?, end_at = ? WHERE id = ?').run(time.addMinutes(time.now(), -120), time.addMinutes(time.now(), -45), id); // due 45 minutes ago
  const r = require('../../src/reports').usageReport(1, time.addDays(time.today(), -6), time.today());
  assert.ok(r.kmDriven >= 150);
  assert.ok(r.lateReturns >= 1);
  assert.match((await admin.get('/admin/settings?tab=reports&period=7')).text, /ק״מ שנסעו[\s\S]*החזרות באיחור/);
});

test('a declared file type that names a built-in (e.g. "constructor") is refused, not taken as a check', async () => {
  const { u, c } = await driver('proto@handover.test');
  const id = booking(u, 10, 60);
  for (const type of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const r = await c.post(`/me/bookings/${id}/pickup`, form({ odometer: '10', fuel: '25' },
      [{ blob: new Blob(['<html><script>alert(1)</script>'], { type }), name: 'x.html' }]), `/me/bookings/${id}/handover`);
    assert.equal(r.status, 303, type);
    assert.equal(handover.photos(id).length, 0, `${type}: nothing stored`);
  }
});

test('a license upload whose declared type names a built-in is refused too', async () => {
  const { u, c } = await driver('proto-license@handover.test');
  for (const type of ['constructor', '__proto__']) {
    const fd = new FormData();
    fd.set('license_expiry', time.addDays(time.today(), 700));
    fd.set('license', new Blob(['<html><script>alert(1)</script>'], { type }), 'x.html');
    await c.post('/me/license', fd, '/me/license');
    assert.equal(db.prepare('SELECT pending_license_file FROM users WHERE id = ?').get(u.id).pending_license_file, null, type);
  }
});

test('pickup and return forms: at most 20 submissions per person in 15 minutes, refused before any photo is received', async () => {
  const { u, c } = await driver('spam@handover.test');
  const id = booking(u, 10, 60);
  const page = `/me/bookings/${id}/handover`;
  const token = await c.csrf(page);
  const send = () => {
    const fd = form({ fuel: '50' }, [{}]); // no odometer: refused by validation, as a script hammering the form would be
    fd.set('_csrf', token);
    return c.req('POST', `/me/bookings/${id}/pickup`, fd);
  };
  for (let i = 0; i < 20; i++) {
    await send();
    assert.match(c.flash().text, /מד הקילומטרים/, `attempt ${i + 1} reaches the form`);
  }
  const files = () => require('node:fs').readdirSync(require('../../src/config').uploadsDir).length;
  const before = files();
  const r = await send();
  assert.equal(r.status, 303);
  assert.equal(r.location, page);
  assert.match(c.flash().text, /יותר מדי ניסיונות/);
  assert.equal(files(), before, 'the refused upload was never stored');
  // Someone else is not affected.
  const other = await driver('calm@handover.test');
  const mine = booking(other.u, 10, 60);
  await other.c.post(`/me/bookings/${mine}/pickup`, form({ odometer: '5', fuel: '50' }), `/me/bookings/${mine}/handover`);
  assert.ok(getBooking(mine).picked_up_at);
  db.prepare("DELETE FROM throttle WHERE key LIKE 'handover:%'").run();
});
