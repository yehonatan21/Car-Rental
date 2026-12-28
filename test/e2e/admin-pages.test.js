'use strict';
// The manager's pages (src/routes/admin/*), the less travelled paths: forms posted with fields missing, each answer an
// action can give, accounts in unusual states, the system card on a hosted database, reports for odd periods, and
// the dashboard's lists when they are long or have gaps.
const { db, createUser, getUser, getBooking, inDays, startServer, Client } = require('../helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../../src/config');
const time = require('../../src/time');
const mail = require('../../src/mail');
const shared = require('../../src/routes/admin/shared');

let srv, admin, me;
before(async () => {
  srv = await startServer();
  me = createUser({ role: 'admin', email: 'admin@pages.test' });
  admin = new Client(srv.base);
  await admin.login('admin@pages.test');
});
after(() => srv.close());

const flash = () => admin.flash()?.text || '';
const booking = (u, start, end, over = {}) => Number(db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind, created_by, created_at, notes, purpose, block_reason)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(over.vehicle ?? 1, u?.id ?? null, start, end, over.status ?? 'approved', over.kind ?? 'booking', u?.id ?? null,
  time.stamp(), over.notes ?? null, over.purpose ?? null, over.reason ?? null).lastInsertRowid);
const readyCar = () => db.prepare("UPDATE vehicles SET plate = '12-345-67', make = 'טויוטה', model = 'קורולה', status = 'available' WHERE id = 1").run();

test('the approval message: every outcome of the e-mails', () => {
  const b = { email: 'u@x.test' };
  assert.match(shared.approvalNotice(b, undefined)[1], /נשלחים ברקע/);
  assert.equal(shared.approvalNotice(b, { delivered: false })[0], 'warning');
  assert.match(shared.approvalNotice(b, { delivered: true, user: false })[1], /שליחת מייל האישור אל u@x\.test נכשלה/);
  assert.match(shared.approvalNotice(b, { delivered: true, user: true, admins: false })[1], /שליחת העותק למנהלים נכשלה/);
  assert.equal(shared.approvalNotice(b, { delivered: true, user: true, admins: true })[1], 'ההזמנה אושרה. נשלח מייל אישור אל u@x.test ועותק למנהלים.');
  assert.equal(shared.approvalNotice(b, { delivered: true, user: false, admins: null }, { notifyUser: false })[1], 'ההזמנה אושרה. לא נשלח מייל למשתמש.');
  assert.equal(shared.fullName({ first_name: 'א' }), 'א');
  assert.equal(shared.fullName({ last_name: 'ב' }), 'ב');
});

test('adding a user: every field missing, a manager without an invitation, an ID number that is taken', async () => {
  let r = await admin.post('/admin/users/new', { role: 'admin' }, '/admin/users/new');
  assert.equal(r.status, 400);
  assert.match(r.text, /יש למלא שם פרטי ושם משפחה/);
  assert.match(r.text, /מספר תעודת הזהות אינו תקין/);
  assert.match(r.text, /מספר הטלפון הנייד אינו תקין/);
  assert.match(r.text, /כתובת הדואר האלקטרוני אינה תקינה/);
  assert.match(r.text, /<option value="admin" selected>/, 'the choice is kept');
  assert.match(r.text, /<option value="user" >/);
  assert.match(r.text, /name="send_invite" value="1" >/, 'and so is "no invitation"');
  const other = createUser({ email: 'taken-id@pages.test' });
  r = await admin.post('/admin/users/new', { first_name: 'א', last_name: 'ב', id_number: other.id_number, phone: '0501234567', email: 'new@pages.test', license_expiry: time.addDays(time.today(), -1) }, '/admin/users/new');
  assert.match(r.text, /מספר תעודת הזהות הזה כבר שייך/);
  assert.match(r.text, /חייב להיות עתידי/);
});

test('a new user whose invitation could not be e-mailed: the link is shown, saying why', async (t) => {
  t.mock.method(mail, 'invitation', async () => false);
  config.smtp = { host: 'smtp.x' };
  try {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ first_name: 'ח', last_name: 'ד', id_number: '000000018', phone: '0501234567', email: 'invite-fail@pages.test', send_invite: '1' })) fd.set(k, v);
    const r = await admin.post('/admin/users/new', fd, '/admin/users/new');
    assert.equal(r.status, 200);
    assert.match(r.text, /שליחת המייל נכשלה/);
    assert.match(r.text, /יתבקש להעלות רישיון נהיגה/);
  } finally {
    config.smtp = null;
  }
});

test('the users list and a user\'s card: a new license waiting, a PDF license', async () => {
  const u = createUser({ email: 'pdf@pages.test', license_file: 'old.pdf' });
  db.prepare("UPDATE users SET pending_license_file = 'new.png' WHERE id = ?").run(u.id);
  assert.match((await admin.get('/admin/users?q=pdf@pages')).text, /חדש לבדיקה/);
  assert.match((await admin.get(`/admin/users/${u.id}`)).text, /פתיחת הקובץ/);
});

test('actions on a user: each answer, including the unusual ones', async (t) => {
  const act = async (u, name, body = {}) => { await admin.post(`/admin/users/${u.id}/${name}`, body, `/admin/users/${u.id}`); return flash(); };
  const pending = createUser({ email: 'pending@pages.test', status: 'pending' });
  assert.match(await act(pending, 'approve'), /תוקף הרישיון אינו עתידי/, 'no date at all');
  assert.equal(await act(pending, 'license/approve', { license_expiry: time.addDays(time.today(), 300) }), 'אין רישיון חדש לאישור');
  db.prepare("UPDATE users SET pending_license_file = 'p.png' WHERE id = ?").run(pending.id);
  assert.equal(await act(pending, 'license/approve'), 'תוקף הרישיון אינו עתידי');
  assert.equal(await act(pending, 'license/approve', { license_expiry: time.addDays(time.today(), 300) }), 'הרישיון אושר. יש לאשר גם את המשתמש');
  db.prepare("UPDATE users SET pending_license_file = 'p2.png' WHERE id = ?").run(pending.id);
  const requested = t.mock.method(mail, 'licenseRequested', async () => true);
  await act(pending, 'license/reject');
  assert.equal(requested.mock.calls[0].arguments[1], 'הרישיון שהועלה לא אושר', 'a default note for the member');

  const plain = createUser({ email: 'plain@pages.test' });
  assert.equal(await act(plain, 'remove-admin'), 'המשתמש אינו מנהל');
  assert.equal(await act(plain, 'level', { level: 'owner' }), 'רמת הרשאה קיימת רק למנהלים');
  const other = createUser({ email: 'other-admin@pages.test', role: 'admin' });
  assert.match(await act(other, 'level', { level: 'nonsense' }), /: מנהל$/, 'an unknown level is the usual one');
  assert.equal(await act(other, 'passkeys/remove'), 'אין מפתחות גישה');
  db.prepare("INSERT INTO passkeys (id, user_id, public_key, created_at) VALUES ('k1', ?, 'x', ?)").run(other.id, time.stamp());
  assert.match(await act(other, 'passkeys/remove'), /הוסרו 1 מפתחות גישה/);

  // A reset link: e-mailed, or shown because the e-mail failed.
  config.smtp = { host: 'smtp.x' };
  try {
    t.mock.method(mail, 'passwordReset', async () => true);
    assert.match(await act(plain, 'send-reset'), /נשלח אל plain@pages\.test קישור/);
    mail.passwordReset.mock.mockImplementation(async () => false);
    const r = await admin.post(`/admin/users/${plain.id}/send-reset`, {}, `/admin/users/${plain.id}`);
    assert.match(r.text, /שליחת המייל נכשלה/);
  } finally {
    config.smtp = null;
  }
});

test('a manager\'s new password for someone: unknown users, oneself, nothing typed, and the member told by e-mail', async (t) => {
  assert.equal((await admin.get('/admin/users/999999/password')).location, '/admin/users');
  assert.equal((await admin.post('/admin/users/999999/password', { password: 'x' }, '/admin/users')).location, '/admin/users');
  assert.equal((await admin.get(`/admin/users/${me.id}/password`)).location, '/me/security');
  assert.equal((await admin.post(`/admin/users/${me.id}/password`, { password: 'Quiet-River-Stone-8' }, '/admin/users')).location, '/me/security');
  const u = createUser({ email: 'newpass@pages.test' });
  assert.equal((await admin.post(`/admin/users/${u.id}/password`, {}, `/admin/users/${u.id}/password`)).status, 400);
  t.mock.method(mail, 'passwordSetByAdmin', async () => true);
  config.smtp = { host: 'smtp.x' };
  try {
    await admin.post(`/admin/users/${u.id}/password`, { password: 'Quiet-River-Stone-8', notify: '1' }, `/admin/users/${u.id}/password`);
    assert.match(flash(), /ונשלח מייל שהסיסמה הוחלפה/);
  } finally {
    config.smtp = null;
  }
  assert.equal((await admin.post('/admin/users/999999/delete', { confirm: '1' }, '/admin/users')).location, '/admin/users');
});

test('the console\'s main admin, inside a site: protected from the site\'s other managers', async () => {
  const boss = createUser({ email: 'site-boss@pages.test', role: 'admin' });
  config.masterConsole = true;
  process.env.ADMIN_EMAIL = 'site-boss@pages.test';
  try {
    await admin.post(`/admin/users/${boss.id}/delete`, { confirm: '1' }, `/admin/users/${boss.id}`);
    assert.match(flash(), /המנהל הראשי של מרכז הניהול/);
    assert.ok(getUser(boss.id));
  } finally {
    config.masterConsole = false;
    delete process.env.ADMIN_EMAIL;
  }
});

test('the reminders card: a run just now, a late one by an unknown trigger, and never', async () => {
  const keys = ['last_run', 'last_run_by', 'last_run_ms'];
  const saved = db.prepare(`SELECT key, value FROM job_state WHERE key IN (${keys.map(() => '?').join(',')})`).all(...keys);
  const set = (at, by) => {
    db.prepare(`DELETE FROM job_state WHERE key IN (${keys.map(() => '?').join(',')})`).run(...keys);
    if (at) db.prepare("INSERT INTO job_state (key, value) VALUES ('last_run', ?), ('last_run_by', ?), ('last_run_ms', '5')").run(at, by);
  };
  const card = async () => (await admin.get('/admin/settings?tab=health')).text.match(/id="jobs"[\s\S]*?<\/dl>/)[0];
  try {
    set(time.stamp(), 'cron');
    let c = await card();
    assert.match(c, /לפני פחות מדקה\) · הפעלה מתוזמנת/);
    assert.match(c, /תקין/);
    set(time.stamp(new Date(Date.now() - 45 * 60000)), 'manual');
    c = await card();
    assert.match(c, /לפני 45 דקות\) · manual/, 'minutes, and a trigger without a name of its own');
    assert.match(c, /מאחר/);
    // How long the run took is saved in whole milliseconds: 0 (or not saved yet) is "unknown".
    const { lastRun } = require('../../src/jobs');
    assert.equal(lastRun().ms, 5);
    db.prepare("UPDATE job_state SET value = '0' WHERE key = 'last_run_ms'").run();
    assert.equal(lastRun().ms, null);
    set(null);
    assert.match(await card(), /התזכורות טרם רצו/);
  } finally {
    set(null);
    for (const r of saved) db.prepare('INSERT INTO job_state (key, value) VALUES (?, ?)').run(r.key, r.value);
  }
});

test('the e-mail card names how the connection to the mail server is encrypted', async () => {
  const card = async (smtp) => {
    config.smtp = smtp;
    return (await admin.get('/admin/settings?tab=integrations')).text.match(/<section class="card" id="email">[\s\S]*?<\/section>/)[0];
  };
  try {
    assert.match(await card({ host: 'smtp.x', port: 465, secure: true }), /smtp\.x:465<\/code> \(TLS\)/);
    assert.match(await card({ host: 'smtp.x', port: 587, secure: false }), /smtp\.x:587<\/code> \(STARTTLS\)/);
  } finally {
    config.smtp = null;
  }
});

test('the system card on a hosted database, in each Vercel environment', async () => {
  const { db: raw } = require('../../src/db');
  const saved = { remote: raw.remote, database: config.database, key: config.databaseKeyExpiresAt };
  const env = ['VERCEL_ENV', 'VERCEL_GIT_COMMIT_REF', 'VERCEL_GIT_COMMIT_SHA', 'VERCEL_GIT_COMMIT_MESSAGE'];
  try {
    raw.remote = true;
    config.database = { ...config.database, url: 'libsql://cars-org.turso.io', from: 'LIBSQL_URL' };
    config.databaseKeyExpiresAt = '2027-11-25T00:00:00Z';
    Object.assign(process.env, { VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_SHA: 'abcdef1234' });
    let p = (await admin.get('/admin/settings?tab=health')).text;
    assert.match(p, /מסד נתונים קבוע \(Turso\)/);
    assert.match(p, /Production \(main\)/);
    assert.match(p, /<code>abcdef1<\/code> <\/dd>/, 'a commit without its message');
    assert.match(p, /תקף עד 25\/11\/2027/);
    config.databaseKeyExpiresAt = null;
    Object.assign(process.env, { VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_MESSAGE: 'Fix the thing\nmore' });
    p = (await admin.get('/admin/settings?tab=health')).text;
    assert.match(p, /preview \(—\)/);
    assert.match(p, /Fix the thing</);
    assert.match(p, /ללא תפוגה/);
  } finally {
    raw.remote = saved.remote;
    config.database = saved.database;
    config.databaseKeyExpiresAt = saved.key;
    for (const k of env) delete process.env[k];
  }
});

test('retrying failed e-mails: all sent, or some still waiting', async (t) => {
  t.mock.method(mail, 'retryFailed', () => 2);
  t.mock.method(mail, 'drainOutbox', async () => ({ sent: 2 }));
  await admin.post('/admin/settings/outbox-retry', {}, '/admin/settings');
  assert.equal(flash(), '2 המיילים נשלחו.');
  mail.drainOutbox.mock.mockImplementation(async () => ({ sent: 1 }));
  await admin.post('/admin/settings/outbox-retry', {}, '/admin/settings');
  assert.match(flash(), /נשלחו 1 מתוך 2/);
});

test('reports: a chosen period running into the future, quick answers, waiting requests and an empty period', async () => {
  const u = createUser({ email: 'quick@pages.test' });
  const id = booking(u, inDays(-2, '10:00'), inDays(-2, '11:00'), { status: 'pending' });
  db.prepare('UPDATE bookings SET created_at = ? WHERE id = ?').run(`${time.addDays(time.today(), -3)} 10:00:00`, id);
  const answered = booking(u, inDays(-1, '10:00'), inDays(-1, '12:00'), { status: 'completed' });
  db.prepare('UPDATE bookings SET created_at = ? WHERE id = ?').run(`${time.addDays(time.today(), -3)} 09:00:00`, answered);
  db.prepare("INSERT INTO booking_history (booking_id, from_status, to_status, at) VALUES (?, 'pending', 'approved', ?)").run(answered, `${time.addDays(time.today(), -3)} 09:10:00`);
  const from = time.addDays(time.today(), -5);
  const to = time.addDays(time.today(), 5);
  const p = (await admin.get(`/admin/settings?tab=reports&from=${from}&to=${to}`)).text;
  assert.match(p, /ימים עד היום/);
  assert.match(p, new RegExp(`name="from" value="${from}"`));
  assert.match(p, /1\d דק׳/, 'answered within minutes (ten minutes, rounded to a tenth of an hour)');
  assert.match(p, /href="\/admin\/bookings\?status=pending">1</);
  const empty = (await admin.get('/admin/settings?tab=reports&from=2020-01-01&to=2020-01-31')).text;
  assert.match(empty, /אין שימוש בתקופה/);
  assert.doesNotMatch(empty, /ממוצע \d/, 'no average when there were no bookings');
});

test('the action log: an actor without a name, and no entries at all', async () => {
  const nameless = createUser({ email: 'nameless@pages.test', first_name: '', last_name: '' });
  db.prepare('UPDATE users SET first_name = \'\', last_name = \'\' WHERE id = ?').run(nameless.id);
  db.prepare("INSERT INTO audit_log (actor_id, action, at) VALUES (?, 'settings.update', ?)").run(nameless.id, time.stamp());
  assert.match((await admin.get('/admin/audit')).text, new RegExp(`#${nameless.id}`));
  const saved = db.prepare('SELECT * FROM audit_log').all();
  db.exec('DELETE FROM audit_log');
  try {
    assert.match((await admin.get('/admin/audit')).text, /עדיין אין פעולות ביומן/);
  } finally {
    const put = db.prepare('INSERT INTO audit_log (id, actor_id, action, target_type, target_id, details, at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const r of saved) put.run(r.id, r.actor_id, r.action, r.target_type, r.target_id, r.details, r.at);
  }
});

test('bookings: by car when there are several, blocks only, forms posted empty, and a booking\'s page in detail', async (t) => {
  readyCar();
  const second = db.prepare("INSERT INTO vehicles (plate, make, model) VALUES ('99-999-99', 'רכב', 'שני')").run().lastInsertRowid;
  try {
    const p = (await admin.get(`/admin/bookings?kind=block&vehicle=${second}`)).text;
    assert.match(p, /<option value="block" selected>/);
    assert.match(p, /כל הרכבים/);
  } finally {
    db.prepare('DELETE FROM vehicles WHERE id = ?').run(second);
  }
  let r = await admin.post('/admin/bookings/new', {}, '/admin/bookings/new');
  assert.equal(r.location, '/admin/bookings/new?start=');
  r = await admin.post('/admin/blocks/new', {}, '/admin/blocks/new');
  assert.equal(r.location, '/admin/blocks/new');
  const start = inDays(3, '09:00');
  assert.match((await admin.get(`/admin/blocks/new?start=${start}`)).text, new RegExp(`value="${start}"`));

  const u = createUser({ email: 'detail@pages.test', status: 'blocked' });
  const block = booking(null, inDays(20, '08:00'), inDays(20, '18:00'), { kind: 'block', reason: 'טיפול' });
  const req = booking(u, inDays(20, '10:00'), inDays(20, '12:00'), { status: 'pending', notes: 'הערה לנהג' });
  db.prepare("INSERT INTO booking_history (booking_id, from_status, to_status, at) VALUES (?, NULL, 'pending', ?)").run(req, time.stamp());
  const page = (await admin.get(`/admin/bookings/${req}`)).text;
  assert.match(page, /הערה לנהג/);
  assert.match(page, /חסימה: טיפול/);
  assert.match(page, /flash flash-error">[^<]*החשבון אינו פעיל להזמנות/, 'the member\'s problem with booking');
  assert.match(page, /<td data-label="על ידי">מערכת<\/td>\s*<td data-label="הערה"><\/td>/);
  t.mock.method(mail, 'bookingRejected', async () => true);
  await admin.post(`/admin/bookings/${req}/reject`, {}, `/admin/bookings/${req}`);
  assert.equal(getBooking(req).status, 'rejected');
  db.prepare('DELETE FROM bookings WHERE id IN (?, ?)').run(block, req);
});

test('the dashboard: a car not ready, licenses, documents without a title, cars out with gaps, and a long list', async () => {
  db.prepare("UPDATE vehicles SET plate = '' WHERE id = 1").run();
  try {
    assert.match((await admin.get('/admin')).text, /עוד לא הוזנו פרטי הרכב/);
  } finally {
    readyCar();
  }
  createUser({ email: 'expired@pages.test', license_expiry: time.addDays(time.today(), -3), status: 'license_update' });
  db.prepare(`INSERT INTO vehicle_documents (vehicle_id, kind, file, expires_at, uploaded_at) VALUES (1, 'other', 'doc.pdf', ?, ?)`)
    .run(time.addDays(time.today(), -1), time.stamp());
  const u = createUser({ email: 'outdriver@pages.test', phone: '' });
  db.prepare('UPDATE users SET phone = \'\' WHERE id = ?').run(u.id);
  const out = booking(u, inDays(-1, '08:00'), inDays(-1, '09:00'));
  db.prepare('UPDATE bookings SET picked_up_at = ? WHERE id = ?').run(time.stamp(), out);
  const ids = [];
  for (let i = 1; i <= 11; i++) ids.push(booking(u, inDays(i, '06:00'), inDays(i, '07:00')));
  const p = (await admin.get('/admin')).text;
  assert.match(p, /stat warn/);
  assert.match(p, /בדיקה משתמש<\/a> – [^<]*<span class="badge[^"]*">פג/);
  assert.match(p, new RegExp(`מסמך &quot;${require('../../src/routes/documents').DOC_KINDS.other}&quot;: בתוקף עד [^<]*\\(עבר!\\)`), 'named by its kind when it has no title');
  assert.match(p, /נאסף /);
  assert.match(p, /לכל 11 ההזמנות הקרובות/);
  db.prepare(`DELETE FROM bookings WHERE id IN (${[out, ...ids].join(',')})`).run();
  db.exec("DELETE FROM vehicle_documents WHERE file = 'doc.pdf'");
});

test('the car: an unknown status keeps the current one', async () => {
  readyCar();
  await admin.post('/admin/vehicle', { plate: '12-345-67', status: 'flying' }, '/admin/vehicle');
  assert.equal(db.prepare('SELECT status FROM vehicles WHERE id = 1').get().status, 'available');
});

test('the last details: no failed e-mails, a member chosen for a manual booking, an entry made by the system', async (t) => {
  t.mock.method(mail, 'retryFailed', () => 0);
  t.mock.method(mail, 'drainOutbox', async () => ({ sent: 0 }));
  await admin.post('/admin/settings/outbox-retry', {}, '/admin/settings');
  assert.equal(flash(), 'אין מיילים שנכשלו.');
  const member = createUser({ email: 'chosen@pages.test' });
  assert.match((await admin.get(`/admin/bookings/new?user=${member.id}`)).text, new RegExp(`<option value="${member.id}" selected>`));
  db.prepare("INSERT INTO audit_log (actor_id, action, at) VALUES (NULL, 'settings.update', ?)").run(time.stamp());
  assert.match((await admin.get('/admin/audit')).text, /<td data-label="מבצע\/ת">מערכת<\/td>/);
});

test('the dashboard: a license expiring soon, and a car not back from a booking never picked up (every booking must be returned)', async () => {
  readyCar();
  createUser({ email: 'soon@pages.test', license_expiry: time.addDays(time.today(), 10) });
  const nameless = createUser({ email: 'out-nameless@pages.test' });
  db.prepare("UPDATE users SET first_name = '', last_name = '' WHERE id = ?").run(nameless.id);
  const late = booking(nameless, inDays(-1, '08:00'), inDays(-1, '09:00'));
  const { setSetting } = require('../../src/db');
  setSetting('handover_required', 1);
  try {
    const p = (await admin.get('/admin')).text;
    assert.match(p, /בקרוב/);
    assert.match(p, new RegExp(`הזמנה #${late}</a>\\s*– האיסוף לא נרשם, החזרה`));
  } finally {
    setSetting('handover_required', 0);
    db.prepare('DELETE FROM bookings WHERE id = ?').run(late);
  }
});
