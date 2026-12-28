'use strict';
// The member's and visitor's pages (src/routes/user.js, public.js, handover.js, documents.js, pwa.js), the less
// travelled paths: forms posted with fields missing, accounts in unusual states, passkey steps that go wrong, limits
// reached, contact details partly filled in, and the car not ready.
const { db, createUser, inDays, startServer, Client, PNG, putStoredFile } = require('../helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../../src/config');
const time = require('../../src/time');
const auth = require('../../src/auth');
const mail = require('../../src/mail');
const passkeys = require('../../src/passkeys');
const { saveBrand } = require('../../src/brand');

let srv;
const realFetch = globalThis.fetch;
before(async () => { srv = await startServer(); });
after(() => srv.close());

const client = () => new Client(srv.base);
async function signedIn(over = {}) {
  const u = createUser(over);
  const c = client();
  await c.login(u.email);
  return { u, c };
}
const readyCar = () => db.prepare("UPDATE vehicles SET plate = '12-345-67', make = 'טויוטה', model = 'קורולה', status = 'available' WHERE id = 1").run();
const booking = (u, start, end, status = 'approved') => Number(db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind, created_by, created_at)
  VALUES (1, ?, ?, ?, ?, 'booking', ?, ?)`).run(u.id, start, end, status, u.id, time.stamp()).lastInsertRowid);

test('the contact line: phone only, e-mail only, both, or the sender address', async () => {
  const footer = async () => /site-footer">([\s\S]*?)<\/p>/.exec((await realFetch(`${srv.base}/`).then((r) => r.text())))?.[1] || '';
  saveBrand({ contact_phone: '050-1234567', contact_email: '' });
  assert.match(await footer(), /tel:0501234567/);
  assert.doesNotMatch(await footer(), /mailto:/);
  saveBrand({ contact_phone: '', contact_email: 'info@site.test' });
  assert.match(await footer(), /mailto:info@site\.test/);
  saveBrand({ contact_phone: '050-1234567', contact_email: 'info@site.test' });
  assert.match(await footer(), /0501234567[\s\S]* · [\s\S]*info@site\.test/);
  saveBrand({ contact_phone: '', contact_email: '' });
  config.smtp = { host: 'smtp.x' };
  try {
    assert.match(await footer(), new RegExp(`mailto:${config.mailFrom}`));
  } finally {
    config.smtp = null;
  }
  assert.doesNotMatch(await footer(), /ליצירת קשר/);
});

test('the rules page with its own title, and the privacy page with analytics', async () => {
  const v = db.prepare('SELECT MAX(version) AS v FROM policies').get().v + 1;
  db.prepare('INSERT INTO policies (version, content, created_at) VALUES (?, ?, ?)').run(v, '# נהלי הגמ״ח\n\nתוכן.', time.stamp());
  try {
    const p = await (await realFetch(`${srv.base}/policy`)).text();
    assert.equal((p.match(/<h1/g) || []).length, 1, 'one main heading: the rules\' own');
    assert.match(p, /נהלי הגמ״ח/);
  } finally {
    db.prepare('DELETE FROM policies WHERE version = ?').run(v);
  }
  config.vercelAnalytics = true;
  try {
    assert.match(await (await realFetch(`${srv.base}/privacy`)).text(), /Vercel Web Analytics/);
  } finally {
    config.vercelAnalytics = false;
  }
});

test('signing in: already signed in, nothing typed, a passkey that fails or names a deleted account, too many tries', async (t) => {
  const { c } = await signedIn({ email: 'already@site.test' });
  assert.equal((await c.get('/login?next=/me/license')).location, '/me/license');
  assert.equal((await c.get('/register')).location, '/me');
  const v = client();
  assert.equal((await v.post('/login', {})).status, 401);
  assert.equal((await v.post('/login', { email: 'already@site.test' })).status, 401, 'no password typed');
  assert.equal((await v.post('/login/code', {})).status, 400, 'no address for a code');
  assert.equal((await v.post('/login/code/verify', {})).status, 401, 'no address and no code: a wrong code');

  t.mock.method(passkeys, 'authenticate', async () => { throw new Error('המפתח לא זוהה.'); });
  const r = await v.post('/login/passkey', {});
  assert.equal(r.status, 401);
  assert.match(r.text, /המפתח לא זוהה\. התחילו את הכניסה מחדש/);
  passkeys.authenticate.mock.mockImplementation(async () => ({ userId: 999999 }));
  assert.equal((await v.post('/login/passkey', { token: 't', credential: 'c' })).location, '/login');
  t.mock.method(auth, 'throttled', (key) => key.startsWith('passkey:'));
  assert.equal((await v.post('/login/passkey', {})).status, 429);
  auth.throttled.mock.restore();
  assert.equal((await v.get('/auth/google/callback?code=x&state=y')).location, '/login', 'Google sign-in is off here');
});

test('a forgotten password: nothing typed, an e-mail that really went out, a reset with fields missing or that loses a race', async (t) => {
  const v = client();
  assert.equal((await v.post('/password/forgot', {})).status, 400);
  const u = createUser({ email: 'forgot@site.test' });
  t.mock.method(mail, 'passwordReset', async () => true);
  config.smtp = { host: 'smtp.x' };
  try {
    const r = await v.post('/password/forgot', { email: 'forgot@site.test' });
    assert.equal(r.status, 200);
    assert.doesNotMatch(r.text, /מצב פיתוח/);
    assert.equal(db.prepare('SELECT delivered FROM password_resets WHERE user_id = ? ORDER BY rowid DESC').get(u.id).delivered, 1);
  } finally {
    config.smtp = null;
  }
  assert.equal((await v.post('/password/reset', {})).status, 400);
  const token = auth.createPasswordReset(u.id);
  let r = await v.post('/password/reset', { token, password: 'Quiet-River-Stone-8' });
  assert.equal(r.status, 400);
  assert.match(r.text, /הסיסמאות אינן זהות/);
  t.mock.method(auth, 'resetPassword', async () => null);
  r = await v.post('/password/reset', { token, password: 'Quiet-River-Stone-8', confirm: 'Quiet-River-Stone-8' });
  assert.equal(r.status, 400, 'used up by another tab at the same moment');
  auth.resetPassword.mock.restore();
  t.mock.method(auth, 'throttled', (key) => key.startsWith('reset-set:'));
  assert.equal((await v.post('/password/reset', { token })).status, 429);
});

test('the personal area: a license to upload, one waiting, turning notifications off, an unexpected failure cancelling', async (t) => {
  const { u, c } = await signedIn({ email: 'license@site.test', status: 'license_update' });
  assert.match((await c.get('/me')).text, /class="btn btn-primary" href="\/me\/license"/, 'the upload button');
  db.prepare("UPDATE users SET pending_license_file = 'p.png', pending_license_expiry = ? WHERE id = ?").run(time.addDays(time.today(), 300), u.id);
  assert.match((await c.get('/me/license')).text, /ממתין לבדיקת המנהל/);
  const fd = new FormData();
  fd.set('license', new Blob([PNG], { type: 'image/png' }), 'l.png');
  await c.post('/me/license', fd, '/me/license');
  assert.match(c.flash().text, /תאריך תוקף עתידי/, 'no date');
  const r = await c.post('/me/push/remove', {});
  assert.equal(r.status, 200);

  const { u: d, c: driver } = await signedIn({ email: 'cancel-bug@site.test' });
  const id = booking(d, inDays(9, '10:00'), inDays(9, '12:00'), 'pending');
  t.mock.method(console, 'error', () => {});
  t.mock.method(require('../../src/bookings'), 'cancel', () => { throw new TypeError('bug'); });
  assert.equal((await driver.post(`/me/bookings/${id}/cancel`, {}, '/me/bookings')).status, 500);
});

test('the calendar: the car without details, in service or disabled, and the manager\'s booking window', async () => {
  const { c } = await signedIn({ email: 'cal@site.test' });
  const admin = await signedIn({ email: 'cal-admin@site.test', role: 'admin' });
  db.prepare("UPDATE vehicles SET plate = '' WHERE id = 1").run();
  assert.match((await c.get('/calendar')).text, /המנהל יעדכן אותם בקרוב/);
  assert.match((await admin.c.get('/calendar')).text, /להזנת פרטי הרכב/);
  db.prepare("UPDATE vehicles SET plate = '12-345-67', make = '', model = '', status = 'service' WHERE id = 1").run();
  let p = (await c.get('/calendar')).text;
  assert.match(p, /הרכב כרגע בטיפול/);
  assert.match(p, / · 12-345-67/, 'no make or model: just the plate');
  db.prepare("UPDATE vehicles SET status = 'disabled' WHERE id = 1").run();
  assert.match((await c.get('/calendar')).text, /הרכב כרגע מושבת/);
  readyCar();

  // Every length of booking, as the manager's window over the calendar says it.
  // All in one week, three weeks ahead (Sunday to Friday), seen in the week view.
  const ahead = time.addDays(time.today(), 21);
  const sunday = time.addDays(ahead, -time.parse(ahead).getDay());
  const at = (d, hm) => `${time.addDays(sunday, d)}T${hm}`;
  const ids = [
    booking(admin.u, at(0, '06:00'), at(1, '07:00'), 'pending'), // only a waiting request opens a window
    booking(admin.u, at(2, '06:00'), at(4, '08:30'), 'pending'),
    booking(admin.u, at(5, '06:00'), at(5, '06:45'), 'pending'),
  ];
  p = (await admin.c.get(`/calendar?view=week&date=${sunday}`)).text;
  assert.match(p, /יום ו־שעה/);
  assert.match(p, /2 ימים ו־2 שעות ו־30 דקות/);
  assert.match(p, />45 דקות</);
  db.prepare(`DELETE FROM bookings WHERE id IN (${ids.join(',')})`).run();
});

test('a new booking: the form with a start only, rules shown, and a form posted empty', async () => {
  readyCar();
  const { getSettings, setSetting } = require('../../src/db');
  const saved = { buffer: getSettings().buffer_minutes, max: getSettings().max_booking_hours };
  setSetting('buffer_minutes', 30);
  setSetting('max_booking_hours', 0);
  try {
    const { c } = await signedIn({ email: 'newb@site.test' });
    const start = inDays(30, '09:00');
    const p = (await c.get(`/bookings/new?start=${start}`)).text;
    assert.match(p, new RegExp(`value="${time.addMinutes(start, 120)}"`), 'two hours by default');
    assert.match(p, /נדרשות 30 דקות התארגנות/);
    assert.doesNotMatch(p, /משך הזמנה מקסימלי/);
    const r = await c.post('/bookings/new', { accept_rules: '1' }, '/bookings/new');
    assert.equal(r.status, 400);
  } finally {
    setSetting('buffer_minutes', saved.buffer);
    setSetting('max_booking_hours', saved.max);
  }
});

test('the rules, accepted for the first time, then back to where the member was going', async () => {
  const { u, c } = await signedIn({ email: 'rules@site.test', acceptPolicy: false });
  const p = (await c.get('/policy/accept?next=/calendar')).text;
  assert.doesNotMatch(p, /אישרת לאחרונה/);
  const version = db.prepare('SELECT MAX(version) AS v FROM policies').get().v;
  const r = await c.post('/policy/accept', { agree: '1', version: String(version), next: '/calendar' }, '/policy/accept');
  assert.equal(r.location, '/calendar');
  assert.ok(db.prepare('SELECT 1 FROM policy_acceptances WHERE user_id = ?').get(u.id));
});

test('passkeys and confirming identity: for members, without a name, failing, another account, too many tries', async (t) => {
  const { c } = await signedIn({ email: 'member-pk@site.test' });
  t.mock.method(passkeys, 'enabled', () => true);
  assert.equal((await c.post('/me/passkeys/options', {}, '/me/security')).status, 403, 'members have no passkeys');
  assert.equal((await c.post('/me/passkeys', {}, '/me/security')).location, '/me/security');

  const a = await signedIn({ email: 'admin-pk@site.test', role: 'admin' });
  const register = t.mock.method(passkeys, 'register', async (req, user, token, cred, name) => ({ name: name || 'מכשיר' }));
  await a.c.post('/me/passkeys', {}, '/me/security');
  assert.equal(register.mock.calls[0].arguments[2], '', 'nothing sent: empty strings, not "undefined"');

  // Confirming identity: an account with a passkey uses it; too many tries; no password typed.
  t.mock.method(passkeys, 'has', () => true);
  assert.match((await a.c.post('/reauth', { password: 'x', back: '/admin' }, '/reauth')).location, /^\/reauth\?back=/);
  passkeys.has.mock.restore();
  t.mock.method(auth, 'throttled', (key) => key.startsWith('reauth:'));
  await a.c.post('/reauth', { password: 'Password1', back: '/admin' }, '/reauth');
  assert.match(a.c.flash().text, /יותר מדי ניסיונות/);
  auth.throttled.mock.restore();
  await a.c.post('/reauth', { back: '/admin' }, '/reauth');
  assert.equal(a.c.flash().text, 'הסיסמה שגויה');

  t.mock.method(passkeys, 'authenticate', async () => { throw new Error('נכשל'); });
  assert.equal((await a.c.post('/reauth/passkey', {}, '/reauth')).location, '/reauth');
  passkeys.authenticate.mock.mockImplementation(async () => ({ userId: 999999 }));
  assert.equal((await a.c.post('/reauth/passkey', {}, '/reauth')).location, '/reauth', 'someone else\'s passkey');
  passkeys.authenticate.mock.mockImplementation(async () => ({ userId: a.u.id }));
  assert.equal((await a.c.post('/reauth/passkey', {}, '/reauth')).location, '/');
});

test('the console\'s main admin inside a site needs a passkey; changing a password on an account that has none', async () => {
  const { c } = await signedIn({ email: 'site-main@site.test', role: 'admin' });
  config.masterConsole = true;
  process.env.ADMIN_EMAIL = 'site-main@site.test';
  try {
    assert.equal((await c.get('/me/security')).status, 200);
  } finally {
    config.masterConsole = false;
    delete process.env.ADMIN_EMAIL;
  }
  const g = await signedIn({ email: 'google-only@site.test' });
  db.prepare('UPDATE users SET password_hash = NULL WHERE id = ?').run(g.u.id);
  await g.c.post('/me/password', { password: 'Quiet-River-Stone-8' }, '/me/security');
  assert.doesNotMatch(g.c.flash().text, /הנוכחית שגויה/, 'no current password to ask for');
});

test('pickup and return: an unexpected failure, and the car\'s instructions while it is out', async (t) => {
  readyCar();
  db.prepare("UPDATE vehicles SET instructions = 'המפתח בתיבה' WHERE id = 1").run();
  const { u, c } = await signedIn({ email: 'handover-bug@site.test' });
  const id = booking(u, time.addMinutes(time.now(), 10), time.addMinutes(time.now(), 120));
  assert.match((await c.get(`/me/bookings/${id}/handover`)).text, /המפתח בתיבה/);
  t.mock.method(console, 'error', () => {});
  t.mock.method(require('../../src/handover'), 'pickUp', () => { throw new TypeError('bug'); });
  const fd = new FormData();
  fd.set('odometer', '1');
  fd.set('fuel', '50');
  assert.equal((await c.post(`/me/bookings/${id}/pickup`, fd, `/me/bookings/${id}/handover`)).status, 500);
  db.prepare("UPDATE vehicles SET instructions = NULL WHERE id = 1").run();
});

test('the car\'s documents: expired, expiring, an uploader\'s name, a file that is gone, and a name kept from the upload', async () => {
  const admin = await signedIn({ email: 'docs-admin@site.test', role: 'admin', first_name: 'מעלה', last_name: 'מסמכים' });
  const { c } = await signedIn({ email: 'docs-driver@site.test' });
  const add = (kind, expires, over = {}) => Number(db.prepare(`INSERT INTO vehicle_documents (vehicle_id, kind, title, file, original_name, expires_at, visible_to_drivers, uploaded_by, uploaded_at)
    VALUES (1, ?, ?, ?, ?, ?, 1, ?, ?)`).run(kind, over.title ?? null, over.file ?? 'missing.pdf', over.name ?? null, expires, over.by ?? null, time.stamp()).lastInsertRowid);
  const ids = [add('other', time.addDays(time.today(), -2), { title: 'ישן' }), add('other', time.addDays(time.today(), 10), { title: 'בקרוב', by: admin.u.id })];
  const p = (await admin.c.get('/admin/vehicle')).text;
  assert.match(p, /פג ב־/);
  assert.match(p, /badge-pending[^>]*>[^<]*בתוקף עד/);
  assert.match(p, /על ידי מעלה מסמכים/);
  assert.equal((await admin.c.get(`/vehicle/documents/${ids[0]}`)).location, '/admin/vehicle#documents', 'the file is gone');
  assert.equal((await c.get(`/vehicle/documents/${ids[0]}`)).location, '/vehicle/documents');
  putStoredFile('kept.pdf', '%PDF-1.4');
  const kept = add('registration', null, { file: 'kept.pdf' });
  const r = await admin.c.get(`/vehicle/documents/${kept}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /filename\*=UTF-8''.+\.pdf/, 'no original name: named by its kind');
  db.prepare(`DELETE FROM vehicle_documents WHERE id IN (${[...ids, kept].join(',')})`).run();
});

test('an upload whose file name is not UTF-8 keeps the name as it came', async () => {
  const admin = await signedIn({ email: 'latin@site.test', role: 'admin' });
  const token = await admin.c.csrf('/admin/vehicle');
  const boundary = '----latin1test';
  const part = (name, value) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  const body = Buffer.concat([
    part('_csrf', token), part('kind', 'other'), part('title', ''),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="`),
    Buffer.from([0x63, 0xe9, 0x2e, 0x70, 0x64, 0x66]), // "cé.pdf" in Latin-1: not valid UTF-8
    Buffer.from('"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4 x\r\n'), Buffer.from(`--${boundary}--\r\n`),
  ]);
  const res = await realFetch(`${srv.base}/admin/vehicle/documents`, {
    method: 'POST', redirect: 'manual', body,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, origin: srv.base, cookie: Object.entries(admin.c.cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
  });
  assert.equal(res.status, 303);
  const doc = db.prepare('SELECT * FROM vehicle_documents ORDER BY id DESC LIMIT 1').get();
  assert.equal(doc.original_name, Buffer.from([0x63, 0xe9, 0x2e, 0x70, 0x64, 0x66]).toString('latin1'));
});

test('the console\'s app manifest: its own name and start page, no booking shortcuts', async () => {
  config.master = true;
  try {
    const m = await (await realFetch(`${srv.base}/manifest.webmanifest`)).json();
    assert.equal(m.start_url, '/master');
    assert.match(m.description, /מרכז הניהול/);
    assert.equal(m.shortcuts, undefined);
  } finally {
    config.master = false;
  }
});

test('the last paths: another manager inside a site with the console, a booking that fails unexpectedly, the rules accepted with nowhere to return, a password changed with the right current one, signing in again, rules without a title, and a retry that sent nothing', async (t) => {
  const other = await signedIn({ email: 'other-manager@site.test', role: 'admin' });
  config.masterConsole = true;
  process.env.ADMIN_EMAIL = 'someone-else@site.test';
  try {
    assert.doesNotMatch((await other.c.get('/me/security')).text, /מרכז הניהול דורש/, 'not the console\'s admin: no passkey required');
  } finally {
    config.masterConsole = false;
    delete process.env.ADMIN_EMAIL;
  }

  readyCar();
  const { c } = await signedIn({ email: 'book-bug@site.test' });
  t.mock.method(console, 'error', () => {});
  const createRequest = t.mock.method(require('../../src/bookings'), 'createRequest', () => { throw new TypeError('bug'); });
  assert.equal((await c.post('/bookings/new', { accept_rules: '1', start: inDays(40, '09:00'), end: inDays(40, '11:00') }, '/bookings/new')).status, 500);
  createRequest.mock.restore();

  const fresh = await signedIn({ email: 'rules-home@site.test', acceptPolicy: false });
  const version = db.prepare('SELECT MAX(version) AS v FROM policies').get().v;
  assert.equal((await fresh.c.post('/policy/accept', { agree: '1', version: String(version) }, '/policy/accept')).location, '/me');

  await fresh.c.post('/me/password', { current: 'Password1', password: 'Quiet-River-Stone-8' }, '/me/security');
  assert.match(fresh.c.flash().text, /הסיסמה עודכנה|עודכנה/);
  assert.equal((await fresh.c.get('/login')).location, '/calendar', 'already signed in: to the calendar');

  const v = db.prepare('SELECT MAX(version) AS v FROM policies').get().v + 1;
  db.prepare('INSERT INTO policies (version, content, created_at) VALUES (?, ?, ?)').run(v, 'בלי כותרת.', time.stamp());
  try {
    assert.match(await (await realFetch(`${srv.base}/policy`)).text(), /<h1>נהלי השאלת הרכב<\/h1>/);
  } finally {
    db.prepare('DELETE FROM policies WHERE version = ?').run(v);
  }

  const admin = await signedIn({ email: 'retry-none@site.test', role: 'admin' });
  t.mock.method(mail, 'retryFailed', () => 3);
  t.mock.method(mail, 'drainOutbox', async () => ({ sent: 0 }));
  await admin.c.post('/admin/settings/outbox-retry', {}, '/admin/settings');
  assert.equal(admin.c.flash().type, 'warning');
  assert.match(admin.c.flash().text, /נשלחו 0 מתוך 3/);
});

test('passkeys on, inside a site with the console: its main admin is told a passkey is required, another manager is not', async (t) => {
  t.mock.method(passkeys, 'enabled', () => true);
  t.mock.method(passkeys, 'consoleRequires', () => true);
  const main = await signedIn({ email: 'pk-main@site.test', role: 'admin' });
  const other = await signedIn({ email: 'pk-other@site.test', role: 'admin' });
  config.masterConsole = true;
  process.env.ADMIN_EMAIL = 'pk-main@site.test';
  try {
    assert.match((await main.c.get('/me/security')).text, /נדרש מפתח גישה/);
    assert.doesNotMatch((await other.c.get('/me/security')).text, /נדרש מפתח גישה/);
  } finally {
    config.masterConsole = false;
    delete process.env.ADMIN_EMAIL;
  }
  await other.c.post('/me/password', { password: 'Quiet-River-Stone-8' }, '/me/security');
  assert.equal(other.c.flash().text, 'הסיסמה הנוכחית שגויה', 'the current password was not typed');
});

test('the privacy page covers the license and the pickup and return photos, and stays marked as a draft until approved', async () => {
  const page = (await client().get('/privacy')).text;
  assert.match(page, /טיוטה/);
  assert.match(page, /צילום הרישיון/);
  assert.match(page, /תמונות מהאיסוף ומההחזרה:<\/strong> שנה/); // handover.purgeOldPhotos()
  assert.match(page, /30 יום אחרי הדחייה/); // src/jobs.js
  assert.match(page, /אחרי 90 יום/); // src/jobs.js
  assert.match((await client().get('/policy')).text, /טיוטה/);
});
