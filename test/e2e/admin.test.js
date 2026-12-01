'use strict';
// Admin workflows: licenses, user lifecycle, manual bookings, vehicle, settings, policies, 2FA, OTP login.
const { db, createUser, getUser, getBooking, inDays, startServer, Client, outbox, PNG, putStoredFile, storedFile, nextIdNumber } = require('../helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { getSettings } = require('../../src/db');
const time = require('../../src/time');

let srv, admin;
const client = () => new Client(srv.base);
const year = () => time.addDays(time.today(), 365);

before(async () => {
  srv = await startServer();
  createUser({ role: 'admin', email: 'admin@adm.test' });
  admin = client();
  await admin.login('admin@adm.test');
});
after(() => srv.close());

function licenseForm(expiry) {
  const fd = new FormData();
  fd.set('license_expiry', expiry);
  fd.set('license', new Blob([PNG], { type: 'image/png' }), 'new.png');
  return fd;
}

test('license renewal: upload → pending review → admin approves → old file removed', async () => {
  putStoredFile('old.png', 'old');
  const u = createUser({ email: 'renew@adm.test', status: 'license_update', license_file: 'old.png', license_expiry: time.addDays(time.today(), -2) });
  const c = client();
  await c.login('renew@adm.test');
  await c.post('/me/license', licenseForm(time.addDays(time.today(), 700)), '/me/license');
  let row = getUser(u.id);
  assert.ok(row.pending_license_file);
  assert.equal(row.license_file, 'old.png', 'old license kept until approved');
  assert.ok(outbox().some((m) => m.subject === 'רישיון נהיגה חדש ממתין לבדיקה'));
  assert.match((await admin.get(`/admin/users/${u.id}`)).text, /רישיון חדש שהועלה/);
  assert.equal((await admin.get(`/admin/users/${u.id}/license?pending=1`)).status, 200);

  await admin.post(`/admin/users/${u.id}/license/approve`, { license_expiry: time.addDays(time.today(), 690) }, `/admin/users/${u.id}`);
  row = getUser(u.id);
  assert.equal(row.status, 'active', 'reactivated');
  assert.equal(row.license_expiry, time.addDays(time.today(), 690), 'admin-verified date wins');
  assert.equal(row.pending_license_file, null);
  assert.equal(storedFile('old.png'), null, 'old license deleted');
  assert.ok(storedFile(row.license_file));
});

test('license upload validation', async () => {
  const u = createUser({ email: 'upl@adm.test' });
  const c = client();
  await c.login('upl@adm.test');
  await c.post('/me/license', licenseForm(time.addDays(time.today(), -1)), '/me/license');
  assert.match(c.flash().text, /תאריך תוקף עתידי/);
  assert.equal(getUser(u.id).pending_license_file, null, 'rejected upload is discarded');
});

test('admin can reject a newly uploaded license', async () => {
  const u = createUser({ email: 'rej-lic@adm.test' });
  const c = client();
  await c.login('rej-lic@adm.test');
  await c.post('/me/license', licenseForm(year()), '/me/license');
  const pending = getUser(u.id).pending_license_file;
  await admin.post(`/admin/users/${u.id}/license/reject`, { note: 'התמונה מטושטשת' }, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).pending_license_file, null);
  assert.equal(storedFile(pending), null);
  assert.ok(outbox().some((m) => m.subject === 'נדרש עדכון רישיון נהיגה' && m.body.includes('התמונה מטושטשת')));
});

test('user lifecycle: reject, request license, block, reactivate', async () => {
  const pending = createUser({ status: 'pending', email: 'p@adm.test' });
  await admin.post(`/admin/users/${pending.id}/reject`, { note: 'לא מוכר' }, `/admin/users/${pending.id}`);
  assert.equal(getUser(pending.id).status, 'rejected');
  assert.ok(outbox().some((m) => m.subject === 'עדכון לגבי בקשת ההרשמה'));

  const u = createUser({ email: 'life@adm.test' });
  await admin.post(`/admin/users/${u.id}/request-license`, {}, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).status, 'license_update');
  await admin.post(`/admin/users/${u.id}/approve`, { license_expiry: year() }, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).status, 'active');
  await admin.post(`/admin/users/${u.id}/block`, {}, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).status, 'blocked');
  assert.ok(outbox().some((m) => m.subject === 'החשבון שלך הושהה'));
  await admin.post(`/admin/users/${u.id}/approve`, { license_expiry: year() }, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).status, 'active');
});

test('approval requires a future license date', async () => {
  const u = createUser({ status: 'pending' });
  await admin.post(`/admin/users/${u.id}/approve`, { license_expiry: time.addDays(time.today(), -1) }, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).status, 'pending');
  assert.match(admin.flash().text, /אינו עתידי/);
});

test('admin note is saved', async () => {
  const u = createUser();
  await admin.post(`/admin/users/${u.id}/note`, { admin_note: 'נהג/ת זהיר/ה' }, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).admin_note, 'נהג/ת זהיר/ה');
});

test('user card has a permissions section with the right action', async () => {
  const active = createUser();
  const pending = createUser({ status: 'pending' });
  const otherAdmin = createUser({ role: 'admin' });
  let page = (await admin.get(`/admin/users/${active.id}`)).text;
  assert.match(page, /הרשאות<\/h2>/);
  assert.match(page, /משתמש רגיל/);
  assert.match(page, new RegExp(`action="/admin/users/${active.id}/make-admin"`));
  page = (await admin.get(`/admin/users/${pending.id}`)).text;
  assert.doesNotMatch(page, /make-admin/);
  assert.match(page, /ניתן למנות למנהל רק משתמש פעיל/);
  page = (await admin.get(`/admin/users/${otherAdmin.id}`)).text;
  assert.match(page, /מנהל מערכת/);
  assert.match(page, new RegExp(`action="/admin/users/${otherAdmin.id}/remove-admin"`));
  const me = db.prepare("SELECT id FROM users WHERE email = 'admin@adm.test'").get();
  page = (await admin.get(`/admin/users/${me.id}`)).text;
  assert.match(page, /לא ניתן לשנות את ההרשאות של עצמך/);
  assert.doesNotMatch(page, /remove-admin/);
});

test('making a user admin: immediate access, e-mail and audit; removing it revokes access', async () => {
  const u = createUser({ email: 'promote@adm.test', first_name: 'דנה' });
  const c = client();
  await c.login('promote@adm.test');
  assert.equal((await c.get('/admin')).status, 403);

  await admin.post(`/admin/users/${u.id}/make-admin`, {}, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).role, 'admin');
  assert.match(admin.flash().text, /מונה למנהל/);
  assert.equal((await c.get('/admin')).status, 200, 'no re-login needed');
  assert.ok(outbox().some((m) => m.subject === 'קיבלת הרשאות מנהל' && m.to.includes('promote@adm.test')));
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'user.make_admin' AND target_id = ?").get(u.id));

  await admin.post(`/admin/users/${u.id}/make-admin`, {}, `/admin/users/${u.id}`);
  assert.match(admin.flash().text, /כבר מנהל/, 'repeating is harmless (no toggle)');
  assert.equal(getUser(u.id).role, 'admin');

  await admin.post(`/admin/users/${u.id}/remove-admin`, {}, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).role, 'user');
  assert.equal((await c.get('/admin')).status, 403);
  assert.ok(outbox().some((m) => m.subject === 'הרשאות המנהל שלך הוסרו'));
  assert.match((await admin.get('/admin/audit')).text, /user\.remove_admin/);
});

test('only active users can be made admins', async () => {
  for (const status of ['pending', 'blocked', 'rejected', 'license_update']) {
    const u = createUser({ status });
    await admin.post(`/admin/users/${u.id}/make-admin`, {}, `/admin/users/${u.id}`);
    assert.equal(getUser(u.id).role, 'user', status);
    assert.match(admin.flash().text, /רק משתמש פעיל/);
  }
});

test('a new admin can promote others', async () => {
  const a2 = createUser({ email: 'second-admin@adm.test' });
  await admin.post(`/admin/users/${a2.id}/make-admin`, {}, `/admin/users/${a2.id}`);
  const c = client();
  await c.login('second-admin@adm.test');
  const u = createUser();
  await c.post(`/admin/users/${u.id}/make-admin`, {}, `/admin/users/${u.id}`);
  assert.equal(getUser(u.id).role, 'admin');
});

test('users list can be filtered by role', async () => {
  createUser({ role: 'admin', email: 'listed-admin@adm.test' });
  createUser({ email: 'listed-user@adm.test' });
  let page = (await admin.get('/admin/users?role=admin')).text;
  assert.match(page, /listed-admin@adm.test/);
  assert.doesNotMatch(page, /listed-user@adm.test/);
  page = (await admin.get('/admin/users?role=user')).text;
  assert.match(page, /listed-user@adm.test/);
  assert.doesNotMatch(page, /listed-admin@adm.test/);
});

test('user search and status filter', async () => {
  createUser({ first_name: 'זאב', last_name: 'חיפושי', email: 'search@adm.test', status: 'pending' });
  let r = await admin.get('/admin/users?q=חיפושי');
  assert.match(r.text, /search@adm.test/);
  r = await admin.get('/admin/users?status=blocked&q=חיפושי');
  assert.doesNotMatch(r.text, /search@adm.test/);
  r = await admin.get('/admin/users?q=search@adm');
  assert.match(r.text, /זאב חיפושי/);
});

test('manual booking is approved and optionally e-mails the user', async () => {
  const u = createUser({ email: 'manual@adm.test' });
  const r = await admin.post('/admin/bookings/new', { user_id: u.id, start: inDays(20, '09:00'), end: inDays(20, '12:00'), notify: '1' }, '/admin/bookings/new');
  assert.equal(r.status, 303);
  const b = db.prepare('SELECT * FROM bookings WHERE user_id = ?').get(u.id);
  assert.equal(b.status, 'approved');
  assert.ok(outbox().some((m) => m.subject === 'ההזמנה אושרה' && m.to.includes('manual@adm.test')));
  await admin.post('/admin/bookings/new', { user_id: u.id, start: inDays(20, '10:00'), end: inDays(20, '11:00') }, '/admin/bookings/new');
  assert.match(admin.flash().text, /תפוס/);
});

test('booking search filters', async () => {
  const u = createUser({ first_name: 'מסנן', last_name: 'בדיקה' });
  db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, purpose) VALUES (1, ?, ?, ?, 'pending', 'יעד-ייחודי')`)
    .run(u.id, inDays(30), inDays(30, '12:00'));
  assert.match((await admin.get('/admin/bookings?q=מסנן')).text, /יעד-ייחודי/);
  assert.match((await admin.get('/admin/bookings?q=יעד-ייחודי&status=pending')).text, /מסנן בדיקה/);
  assert.doesNotMatch((await admin.get('/admin/bookings?q=יעד-ייחודי&status=approved')).text, /מסנן בדיקה/);
  assert.doesNotMatch((await admin.get(`/admin/bookings?q=מסנן&to=${time.today()}`)).text, /יעד-ייחודי/);
  assert.match((await admin.get(`/admin/bookings?q=מסנן&from=${time.addDays(time.today(), 29)}`)).text, /יעד-ייחודי/);
});

test('removing a maintenance block frees the slot', async () => {
  await admin.post('/admin/blocks/new', { start: inDays(40, '08:00'), end: inDays(40, '12:00'), reason: 'טסט' }, '/admin/blocks/new');
  const block = db.prepare("SELECT * FROM bookings WHERE kind = 'block' AND block_reason = 'טסט'").get();
  await admin.post(`/admin/bookings/${block.id}/cancel`, {}, `/admin/bookings/${block.id}`);
  assert.equal(getBooking(block.id).status, 'cancelled');
});

test('vehicle details and disabled status', async () => {
  await admin.post('/admin/vehicle', {
    plate: '98-765-43', make: 'קיה', model: 'נירו', status: 'disabled', insurance_renewal: time.addDays(time.today(), 3),
    registration_renewal: 'not-a-date', next_service: '', instructions: 'קוד שער 1234', notes: 'שריטה בדלת',
  }, '/admin/vehicle');
  const v = db.prepare('SELECT * FROM vehicles WHERE id = 1').get();
  assert.equal(v.plate, '98-765-43');
  assert.equal(v.status, 'disabled');
  assert.equal(v.registration_renewal, null, 'invalid dates ignored');
  assert.match((await admin.get('/admin')).text, /חידוש ביטוח/, 'dashboard alert');
  createUser({ email: 'veh@adm.test' });
  const c = client();
  await c.login('veh@adm.test');
  try {
    const r = await c.post('/bookings/new', { start: inDays(50), end: inDays(50, '12:00'), accept_rules: '1' }, '/calendar');
    assert.equal(r.location, '/calendar', 'booking is closed while the car is disabled');
    assert.match(c.flash().text, /מושבת/);
  } finally {
    await admin.post('/admin/vehicle', { plate: '98-765-43', status: 'available' }, '/admin/vehicle');
  }
});

test('settings: valid numbers saved, invalid ignored', async () => {
  await admin.post('/admin/settings', { buffer_minutes: '15', cancel_hours_before: '-5', max_booking_hours: 'abc', max_open_bookings: '2',
    pickup_reminder_hours: '24', return_reminder_hours: '2', pending_alert_hours: '24', license_warn_days: '30' }, '/admin/settings');
  const s = getSettings();
  assert.equal(s.buffer_minutes, 15);
  assert.equal(s.cancel_hours_before, 24, 'negative ignored');
  assert.equal(s.max_booking_hours, 168, 'non-numeric ignored');
  assert.equal(s.max_open_bookings, 2);
});

test('policy versions are listed with acceptance counts', async () => {
  await admin.post('/admin/policies', { content: '' }, '/admin/policies');
  assert.match(admin.flash().text, /ריק/);
  await admin.post('/admin/policies', { content: '# גרסה חדשה\n\n- כלל' }, '/admin/policies');
  const page = (await admin.get('/admin/policies')).text;
  assert.match(page, /גרסה חדשה/);
  assert.match((await client().get('/policy')).text, /גרסה 2/);
});

test('two-step verification is gone: no setup, and an account that had it on signs in directly', async () => {
  createUser({ role: 'admin', email: 'twofa@adm.test' }); // its old 2FA columns are no longer read (or created)
  const c = client();
  const r = await c.post('/login', { email: 'twofa@adm.test', password: 'Password1' });
  assert.equal(r.location, '/admin', 'no second step');
  assert.equal((await c.get('/admin')).status, 200);
  const security = (await c.get('/me/security')).text;
  assert.doesNotMatch(security, /דו־שלבי/);
  assert.doesNotMatch((await c.get('/admin')).text, /אימות דו־שלבי/, 'no reminder on the dashboard');
  assert.equal((await c.get('/login/2fa')).location, '/', 'the old page is gone');
  const old = await c.post('/me/2fa/start', {}, '/me/security');
  assert.equal(old.status, 303, 'the old form address now just goes to the main page');
  assert.equal(old.location, '/');
});

test('one-time code login via e-mail', async () => {
  createUser({ email: 'otp@adm.test' });
  const c = client();
  await c.post('/login/code', { email: 'otp@adm.test' });
  const mail = outbox().filter((m) => m.subject.startsWith('קוד התחברות') && m.to.includes('otp@adm.test')).pop();
  const code = /(\d{6})/.exec(mail.body)[1];
  assert.equal(mail.subject, `קוד התחברות: ${code}`, 'code visible in phone notifications');
  const bad = await c.post('/login/code/verify', { email: 'otp@adm.test', code: code === '000000' ? '111111' : '000000' });
  assert.equal(bad.status, 401);
  const r = await c.post('/login/code/verify', { email: 'otp@adm.test', code: `${code.slice(0, 3)} ${code.slice(3)}` });
  assert.equal(r.location, '/calendar', 'a code typed with a space works');
});

test('code login page: development hint when no mail server, resend button', async () => {
  createUser({ email: 'otp2@adm.test' });
  const page = (await client().post('/login/code', { email: 'otp2@adm.test' })).text;
  assert.match(page, /הקוד מודפס בחלון השרת/);
  assert.match(page, /שליחת קוד חדש/);
  const bad = await client().post('/login/code', { email: 'not-an-email' });
  assert.equal(bad.status, 400);
});

test('settings are organised in tabs: general, bookings and reminders, e-mail and sign-in, rules, reports, system health', async () => {
  const page = (await admin.get('/admin/settings')).text;
  const tabs = [...page.matchAll(/<a href="\?tab=(\w+)" role="tab" data-tab="\1"[^>]*aria-selected="(\w+)"[^>]*>[\s\S]*?<span>([^<]+)<\/span><\/a>/g)]
    .map((m) => [m[1], m[3], m[2]]);
  assert.deepEqual(tabs, [['general', 'כללי', 'true'], ['bookings', 'הזמנות ותזכורות', 'false'], ['integrations', 'מיילים והתחברות', 'false'],
    ['policies', 'נהלים', 'false'], ['reports', 'דוחות', 'false'], ['health', 'תקינות המערכת', 'false']]);
  // Each tab's panel holds its own sections.
  const panel = (text, id) => new RegExp(`<div class="tab-panel" id="${id}" role="tabpanel" ?(hidden)?>([\\s\\S]*?)</div>\\s*(<div class="tab-panel"|</div>\\s*</main>)`).exec(text);
  assert.match(panel(page, 'general')[2], /id="branding"[\s\S]*name="org_name"[\s\S]*name="brand_color"/);
  assert.match(panel(page, 'bookings')[2], /id="rules"[\s\S]*name="buffer_minutes"[\s\S]*תזכורות והתראות[\s\S]*name="license_warn_days"/);
  assert.match(panel(page, 'integrations')[2], /id="email"[\s\S]*id="google"/);
  assert.match(panel(page, 'health')[2], /id="system"[\s\S]*href="\/admin\/audit"/);
  // The server shows one tab: no JavaScript is needed (and a stale cached script cannot break the page).
  assert.deepEqual(['general', 'bookings', 'integrations', 'health'].map((id) => Boolean(panel(page, id)[1])), [false, true, true, true]);
  const bookingsTab = (await admin.get('/admin/settings?tab=bookings')).text;
  assert.deepEqual(['general', 'bookings', 'integrations', 'health'].map((id) => Boolean(panel(bookingsTab, id)[1])), [true, false, true, true]);
  assert.match(bookingsTab, /data-tab="bookings"[^>]*aria-selected="true"/);
  assert.equal(panel((await admin.get('/admin/settings?tab=nonsense')).text, 'general')[1], undefined, 'an unknown tab shows the first');

  const r = await admin.post('/admin/settings', { buffer_minutes: '0', cancel_hours_before: '24', max_booking_hours: '168', max_open_bookings: '3',
    pickup_reminder_hours: '24', return_reminder_hours: '2', pending_alert_hours: '24', license_warn_days: '30' }, '/admin/settings');
  assert.equal(r.location, '/admin/settings?tab=bookings', 'saving the rules comes back to their tab');
  await admin.post('/admin/settings/test-email', {}, '/admin/settings');
  admin.flash();
});

test('admin settings: e-mail status panel and test e-mail', async () => {
  const page = (await admin.get('/admin/settings')).text;
  assert.match(page, /id="email"/);
  assert.match(page, /לא מוגדר/);
  await admin.post('/admin/settings/test-email', {}, '/admin/settings');
  const flash = admin.flash();
  assert.equal(flash.type, 'warning', 'saving to the outbox is not reported as a success');
  assert.match(flash.text, /לא נשלח אלא נשמר בתיקייה data\/outbox/);
  assert.doesNotMatch((await admin.get('/admin/settings')).text, /מייל אחרון נשלח בהצלחה/);
  assert.ok(outbox().some((m) => m.subject === 'בדיקת שליחת מייל' && m.to.includes('admin@adm.test')));
});

test('password change requires the current password and logs out other sessions', async () => {
  createUser({ email: 'pw@adm.test' });
  const a = client();
  const b = client();
  await a.login('pw@adm.test');
  await b.login('pw@adm.test');
  await a.post('/me/password', { current: 'wrong', password: 'NewPassword1' }, '/me/security');
  assert.match(a.flash().text, /שגויה/);
  await a.post('/me/password', { current: 'Password1', password: 'NewPassword1' }, '/me/security');
  assert.equal((await a.get('/me')).status, 200, 'current session kept');
  assert.equal((await b.get('/me')).status, 401, 'other session logged out (login form shown)');
  await client().login('pw@adm.test', 'NewPassword1');
});

test('profile: phone can be updated, invalid phone rejected', async () => {
  const u = createUser({ email: 'phone@adm.test' });
  const c = client();
  await c.login('phone@adm.test');
  await c.post('/me/profile', { phone: '052-999 8877' });
  assert.equal(getUser(u.id).phone, '0529998877');
  await c.post('/me/profile', { phone: '123' });
  assert.match(c.flash().text, /אינו תקין/);
  assert.equal(getUser(u.id).phone, '0529998877');
});

test('an admin can upload and approve their own driving license, then book', async () => {
  const me = db.prepare("SELECT * FROM users WHERE email = 'admin@adm.test'").get();
  db.prepare('UPDATE users SET license_verified = 0, license_file = NULL, license_expiry = NULL WHERE id = ?').run(me.id);
  assert.match((await admin.get('/me')).text, /גם מנהל צריך רישיון נהיגה מאושר/);
  assert.match((await admin.get(`/admin/users/${me.id}`)).text, /זה החשבון שלך/);

  const up = await admin.post('/me/license', licenseForm(time.addDays(time.today(), 500)), '/me/license');
  assert.equal(up.location, `/admin/users/${me.id}#license`, 'admins go straight to approving it');
  assert.match((await admin.get(`/admin/users/${me.id}`)).text, /כמנהל ניתן לאשר אותו כאן/);

  await admin.post(`/admin/users/${me.id}/license/approve`, { license_expiry: time.addDays(time.today(), 500) }, `/admin/users/${me.id}`);
  const row = getUser(me.id);
  assert.equal(row.license_verified, 1);
  assert.equal(row.license_expiry, time.addDays(time.today(), 500));
  assert.ok(storedFile(row.license_file));
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'user.license_approve' AND target_id = ? AND details LIKE '%(self)'").get(me.id));
  assert.equal((await admin.get('/bookings/new')).status, 200, 'can book now');
});

test('admins still cannot change their own status or role', async () => {
  const me = db.prepare("SELECT * FROM users WHERE email = 'admin@adm.test'").get();
  for (const action of ['block', 'remove-admin', 'request-license', 'reject']) {
    await admin.post(`/admin/users/${me.id}/${action}`, {}, `/admin/users/${me.id}`);
    assert.match(admin.flash().text, /לא ניתן לבצע פעולה זו על החשבון שלך/, action);
  }
  const row = getUser(me.id);
  assert.equal(row.status, 'active');
  assert.equal(row.role, 'admin');
});

test('hosted without a mail server: the dashboard says e-mails are not being sent', async () => {
  const config = require('../../src/config');
  const saved = { onVercel: config.onVercel, smtp: config.smtp };
  try {
    config.onVercel = true;
    assert.match((await admin.get('/admin')).text, /מיילים לא נשלחים/);
    config.smtp = { host: 'smtp.example.org', port: 465 }; // only rendered, nothing is sent
    assert.doesNotMatch((await admin.get('/admin')).text, /מיילים לא נשלחים/);
  } finally {
    Object.assign(config, saved);
  }
  assert.doesNotMatch((await admin.get('/admin')).text, /מיילים לא נשלחים/, 'not in development, where the outbox is expected');
  const settings = (await admin.get('/admin/settings')).text;
  assert.match(settings, /הודעות על בקשות הזמנה חדשות נשלחות אל המנהלים הפעילים: <span dir="ltr">[^<]*admin@adm\.test/);
});

test('on Vercel without a mail server: settings explain the Vercel steps, the test e-mail is not called sent', async () => {
  const config = require('../../src/config');
  const saved = config.onVercel;
  config.onVercel = true;
  try {
    const page = (await admin.get('/admin/settings')).text;
    assert.match(page, /מיילים לא נשלחים:<\/b> באתר הזה לא הוגדר שרת דואר/);
    assert.match(page, /Environment Variables/);
    assert.match(page, /Redeploy/);
    await admin.post('/admin/settings/test-email', {}, '/admin/settings');
    const flash = admin.flash();
    assert.equal(flash.type, 'warning');
    assert.match(flash.text, /המייל לא נשלח: באתר הזה לא הוגדר שרת דואר/);
  } finally {
    config.onVercel = saved;
  }
});

/** The "add user" form as the admin fills it in. */
function newUserForm(fields = {}, license) {
  const fd = new FormData();
  const values = { first_name: 'רון', last_name: 'כהן', id_number: nextIdNumber(), phone: '052-7654321', email: 'ron@manual.test',
    role: 'user', send_invite: '1', ...fields };
  for (const [k, v] of Object.entries(values)) if (v !== null) fd.set(k, v);
  if (license) fd.set('license', new Blob([license], { type: 'image/png' }), 'license.png');
  return fd;
}

test('admin adds a user manually: active with a checked license, invitation link sets the password', async () => {
  assert.match((await admin.get('/admin/users')).text, /href="\/admin\/users\/new"/);
  assert.equal((await admin.get('/admin/users/new')).status, 200);
  const expiry = time.addDays(time.today(), 400);
  const r = await admin.post('/admin/users/new', newUserForm({ email: 'Ron@Manual.test', license_expiry: expiry }, PNG), '/admin/users/new');
  // No SMTP in tests: the invitation link is shown on a page of its own, with the way back to the new user's card.
  assert.equal(r.status, 200);
  const u = db.prepare("SELECT * FROM users WHERE email = 'ron@manual.test'").get();
  assert.ok(u, 'created (e-mail stored in lowercase)');
  assert.match(r.text, new RegExp(`href="/admin/users/${u.id}"`));
  assert.equal(u.status, 'active');
  assert.equal(u.role, 'user');
  assert.equal(u.license_verified, 1);
  assert.equal(u.license_expiry, expiry);
  assert.equal(u.password_hash, null);
  assert.deepEqual(storedFile(u.license_file), PNG, 'license photo stored');
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'user.create' AND target_id = ?").get(u.id));

  // The link is on that page only: not in the message cookie, not cached. The person also got it in the outbox.
  assert.match(r.text, /המשתמש רון כהן נוצר, אבל לא הוגדר שרת דואר ולכן לא נשלח מייל\./);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(admin.flash(), null);
  assert.doesNotMatch(r.headers.get('set-cookie') || '', /token/);
  const link = /(\/password\/reset\?token=[\w%-]+)/.exec(r.text)?.[1];
  assert.ok(link);
  assert.ok(outbox().some((m) => m.to.includes('ron@manual.test') && m.subject === 'נפתח עבורך חשבון במערכת הזמנת הרכב'));
  const person = new Client(srv.base);
  const page = await person.get(link);
  assert.equal(page.status, 200);
  const token = /name="token" value="([^"]+)"/.exec(page.text)[1];
  await person.post('/password/reset', { token, password: 'Green-Door-Bell-4', confirm: 'Green-Door-Bell-4' });
  await person.login('ron@manual.test', 'Green-Door-Bell-4');
});

test('added without a license date: the person is asked to upload a license first', async (t) => {
  await admin.post('/admin/users/new', newUserForm({ email: 'nolicense@manual.test', send_invite: null }), '/admin/users/new');
  const u = db.prepare("SELECT * FROM users WHERE email = 'nolicense@manual.test'").get();
  assert.equal(u.status, 'license_update');
  assert.equal(u.license_verified, 0);
  assert.match(admin.flash().text, /יתבקש להעלות רישיון נהיגה/);
  assert.ok(!outbox().some((m) => m.to.includes('nolicense@manual.test')), 'no invitation when unticked');

  // Invited without a license and without mail: the link page also says a license will be asked for.
  const shown = await admin.post('/admin/users/new', newUserForm({ email: 'invited-nolicense@manual.test' }), '/admin/users/new');
  assert.equal(shown.status, 200);
  assert.match(shown.text, /לא נשלח מייל\. הוא יתבקש להעלות רישיון נהיגה, ואחרי אישורך יוכל להזמין\. אפשר להעביר לו את הקישור/);

  // With mail that goes out: a message on the new user's card, as before.
  const config = require('../../src/config');
  const savedSmtp = config.smtp;
  config.smtp = { host: 'smtp.example.org' };
  t.after(() => { config.smtp = savedSmtp; });
  t.mock.method(require('../../src/mail'), 'invitation', async () => true);
  const mailed = await admin.post('/admin/users/new', newUserForm({ email: 'mailed@manual.test' }), '/admin/users/new');
  const m = db.prepare("SELECT id FROM users WHERE email = 'mailed@manual.test'").get();
  assert.equal(mailed.status, 303);
  assert.equal(mailed.location, `/admin/users/${m.id}`);
  assert.equal(admin.flash().text, 'המשתמש רון כהן נוצר, ונשלח אליו מייל לבחירת סיסמה. הוא יתבקש להעלות רישיון נהיגה, ואחרי אישורך יוכל להזמין.');

  await admin.post('/admin/users/new', newUserForm({ email: 'newadmin@manual.test', role: 'admin', send_invite: null }), '/admin/users/new');
  const a = db.prepare("SELECT * FROM users WHERE email = 'newadmin@manual.test'").get();
  assert.equal(a.role, 'admin');
  assert.equal(a.status, 'active', 'an admin can manage the system without a license');
});

test('add user: validation errors keep the form, nothing is created', async () => {
  let r = await admin.post('/admin/users/new', newUserForm({ email: 'ron@manual.test' }), '/admin/users/new');
  assert.equal(r.status, 400);
  assert.match(r.text, /(כתובת הדואר האלקטרוני הזו|מספר תעודת הזהות הזה) כבר שייך\/ת למשתמש\/ת באתר הזה: <a href="\/admin\/users\/\d+">/, 'links to the existing account');
  assert.match(r.text, /value="רון"/, 'values kept');
  r = await admin.post('/admin/users/new', newUserForm({ email: 'bad-id@manual.test', id_number: '123456789' }), '/admin/users/new');
  assert.match(r.text, /תעודת הזהות אינו תקין/);
  r = await admin.post('/admin/users/new', newUserForm({ email: 'photo-only@manual.test' }, PNG), '/admin/users/new');
  assert.match(r.text, /יש למלא גם את תאריך התוקף/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE email IN ('bad-id@manual.test', 'photo-only@manual.test')").get().n, 0);
});

test('settings show where the data is kept and the database id', async () => {
  const page = (await admin.get('/admin/settings')).text;
  assert.match(page, /מערכת ונתונים/);
  assert.match(page, /מזהה מסד הנתונים<\/dt><dd><code>[0-9a-f]{8}<\/code>/);
  const config = require('../../src/config');
  const saved = config.onVercel;
  config.onVercel = true;
  try {
    const hosted = require('../../src/db').db.remote;
    assert.match((await admin.get('/admin/settings')).text, hosted ? /נשמרים במסד נתונים קבוע/ : /הנתונים זמניים/);
  } finally {
    config.onVercel = saved;
  }
});

test('a manager sets a new password for a user: signed out everywhere, signs in with it; not for your own account', async () => {
  const u = createUser({ email: 'forgot@adm.test', first_name: 'שירה' });
  const them = client();
  await them.login('forgot@adm.test');
  const card = (await admin.get(`/admin/users/${u.id}`)).text;
  assert.match(card, new RegExp(`href="/admin/users/${u.id}/password"`));

  const form = await admin.get(`/admin/users/${u.id}/password`);
  assert.equal(form.status, 200);
  assert.match(form.text, /סיסמה חדשה[\s\S]*forgot@adm\.test[\s\S]*data-generate-password/);
  let r = await admin.post(`/admin/users/${u.id}/password`, { password: 'short' }, `/admin/users/${u.id}/password`);
  assert.equal(r.status, 400);
  assert.match(r.text, /לפחות 8 תווים/);

  r = await admin.post(`/admin/users/${u.id}/password`, { password: 'Shira-New-77', notify: '1' }, `/admin/users/${u.id}/password`);
  assert.equal(r.location, `/admin/users/${u.id}`);
  assert.match(admin.flash().text, /נקבעה סיסמה חדשה ל־שירה/);
  assert.equal((await them.get('/me')).status, 401, 'signed out everywhere');
  await assert.rejects(client().login('forgot@adm.test', 'Password1'), /login failed/);
  await client().login('forgot@adm.test', 'Shira-New-77');
  const m = outbox().find((x) => x.to.includes('forgot@adm.test') && /סיסמה חדשה/.test(x.subject));
  assert.ok(m);
  assert.doesNotMatch(m.body, /Shira-New-77/, 'the password itself is never e-mailed');
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'user.password_set' AND target_id = ?").get(u.id));

  // Your own password is changed in the personal area, with the current one.
  const me = db.prepare("SELECT id FROM users WHERE email = 'admin@adm.test'").get().id;
  assert.equal((await admin.get(`/admin/users/${me}/password`)).location, '/me/security');
  assert.doesNotMatch((await admin.get(`/admin/users/${me}`)).text, new RegExp(`href="/admin/users/${me}/password"`));
  // Only managers.
  const plain = client();
  await plain.login('forgot@adm.test', 'Shira-New-77');
  assert.equal((await plain.get(`/admin/users/${u.id}/password`)).status, 403);
  assert.equal((await plain.req('POST', `/admin/users/${u.id}/password`, { password: 'Hacked-Pass-9' })).status, 303);
  await client().login('forgot@adm.test', 'Shira-New-77');
});

test('a request is approved or rejected right from the dashboard, the bookings list and the calendar', async () => {
  const u = createUser({ email: 'quick@adm.test' });
  const add = (day) => db.prepare("INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, purpose, kind) VALUES (1, ?, ?, ?, 'pending', 'בדיקה', 'booking')")
    .run(u.id, inDays(day, '08:00'), inDays(day, '09:30')).lastInsertRowid;
  const a = add(40);
  const b = add(41);
  const dash = (await admin.get('/admin')).text;
  assert.match(dash, new RegExp(`action="/admin/bookings/${a}/approve"[\\s\\S]*?name="back" value="/admin"`), 'approve button on the dashboard');
  assert.match((await admin.get('/admin/bookings?status=pending')).text, new RegExp(`action="/admin/bookings/${b}/reject"`), 'and in the list');

  // Back where it was approved from.
  let r = await admin.post(`/admin/bookings/${a}/approve`, { back: '/admin' }, '/admin');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin');
  assert.equal(getBooking(a).status, 'approved');

  // The calendar: the request opens a window with its details and the buttons, which come back to the same view.
  const day = time.addDays(time.today(), 41);
  const back = `/calendar?view=day&date=${day}`;
  const cal = (await admin.get(back)).text;
  assert.match(cal, new RegExp(`data-dialog="bk-${b}"`));
  assert.match(cal, new RegExp(`<dialog class="ev-dialog" id="bk-${b}"[\\s\\S]*?שעה ו־30 דקות[\\s\\S]*?action="/admin/bookings/${b}/reject"[\\s\\S]*?name="back" value="${back.replace('?', '\\?').replace('&', '&amp;')}"`));
  r = await admin.post(`/admin/bookings/${b}/reject`, { back, note: 'תפוס' }, back);
  assert.equal(r.location, back);
  assert.equal(getBooking(b).status, 'rejected');

  // Only this site's own pages: anything else goes to the usual page.
  const c = add(42);
  r = await admin.post(`/admin/bookings/${c}/approve`, { back: '//evil.example/x' }, '/admin');
  assert.equal(r.location, `/admin/bookings/${c}`);
});

test('delete a user: account, bookings and license photos go; actions they did stay without a name', async () => {
  putStoredFile('del-license.png', 'x');
  const u = createUser({ email: 'gone@adm.test', license_file: 'del-license.png' });
  const other = createUser({ email: 'stays@adm.test' });
  const bk = db.prepare("INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind) VALUES (1, ?, ?, ?, 'approved', 'booking')")
    .run(u.id, inDays(30, '08:00'), inDays(30, '10:00')).lastInsertRowid;
  // Something this user did on another's booking (e.g. as a former admin) stays, without the name.
  const theirs = db.prepare("INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind, created_by) VALUES (1, ?, ?, ?, 'approved', 'booking', ?)")
    .run(other.id, inDays(31, '08:00'), inDays(31, '10:00'), u.id).lastInsertRowid;
  const page = (await admin.get(`/admin/users/${u.id}`)).text;
  assert.match(page, /id="delete"[\s\S]*יש לו\/ה 1 הזמנות עתידיות פתוחות/);

  await admin.post(`/admin/users/${u.id}/delete`, {}, `/admin/users/${u.id}`);
  assert.match(admin.flash().text, /יש לסמן את תיבת האישור/);
  assert.ok(getUser(u.id), 'not without the checkbox');

  const r = await admin.post(`/admin/users/${u.id}/delete`, { confirm: '1' }, `/admin/users/${u.id}`);
  assert.equal(r.location, '/admin/users');
  assert.match(admin.flash().text, /נמחק, יחד עם 1 הזמנות/);
  assert.equal(getUser(u.id), undefined);
  assert.equal(getBooking(bk), undefined, 'their bookings are gone');
  assert.equal(getBooking(theirs).created_by, null, "another's booking stays");
  assert.equal(storedFile('del-license.png'), null, 'license photo removed');

  // Not your own account.
  const me = db.prepare("SELECT id FROM users WHERE email = 'admin@adm.test'").get();
  await admin.post(`/admin/users/${me.id}/delete`, { confirm: '1' }, `/admin/users/${me.id}`);
  assert.match(admin.flash().text, /לא ניתן למחוק את החשבון שלך/);
  assert.doesNotMatch((await admin.get(`/admin/users/${me.id}`)).text, /id="delete"/, 'no delete button on your own page');
});

test('action log: Hebrew action names and the people by name', async () => {
  const u = createUser({ email: 'logged@adm.test', first_name: 'לוג', last_name: 'בדיקה' });
  const me = db.prepare("SELECT id FROM users WHERE email = 'admin@adm.test'").get();
  db.prepare("INSERT INTO audit_log (actor_id, action, target_type, target_id, details, at) VALUES (?, 'user.block', 'user', ?, 'בדיקה', '2026-11-19 10:00:00')").run(me.id, u.id);
  const page = (await admin.get('/admin/audit')).text;
  assert.match(page, /<span title="user.block">חסימת משתמש<\/span>/);
  assert.match(page, new RegExp(`<a href="/admin/users/${u.id}">לוג בדיקה</a>`));
});

test('reports: use, idle days, answer time and the busiest users over a period', async () => {
  const u = createUser({ email: 'report@adm.test', first_name: 'דוח', last_name: 'בדיקה' });
  const day = time.addDays(time.today(), -3);
  const id = db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind, created_by, created_at)
    VALUES (1, ?, ?, ?, 'completed', 'booking', ?, ?)`).run(u.id, `${day}T08:00`, `${day}T14:00`, u.id, `${time.addDays(day, -1)} 10:00:00`).lastInsertRowid;
  db.prepare("INSERT INTO booking_history (booking_id, from_status, to_status, at) VALUES (?, 'pending', 'approved', ?)").run(id, `${time.addDays(day, -1)} 12:00:00`);
  const r = require('../../src/reports').usageReport(1, time.addDays(time.today(), -6), time.today());
  assert.ok(r.bookedHours >= 6);
  assert.ok(r.utilizationPct > 0);
  assert.ok(r.idleDays < 7);
  assert.equal(r.weekday[time.parse(day).getDay()].avgHours >= 6, true);
  assert.ok(r.topUsers.some((t) => t.name === 'דוח בדיקה' && t.hours === 6));
  assert.ok(r.answerMedianHours !== null);
  // Settings → Reports (the old address leads there, keeping the period).
  const old = await admin.get('/admin/reports?period=90');
  assert.equal(old.status, 301);
  assert.equal(old.location, '/admin/settings?period=90&tab=reports');
  const page = await admin.get('/admin/settings?tab=reports&period=30');
  assert.equal(page.status, 200);
  assert.match(page.text, /ניצולת הרכב/);
  assert.match(page.text, /דוח בדיקה/);
  assert.match(page.text, /<form class="filters" method="get" action="\/admin\/settings">\s*<input type="hidden" name="tab" value="reports">/);
  assert.doesNotMatch(page.text, /\d{9}/, 'no ID numbers on the page');
  const other = (await admin.get('/admin/settings')).text;
  assert.match(other, /<div class="tab-panel" id="reports" role="tabpanel" data-load hidden><\/div>/, 'not computed for the other tabs');
  assert.doesNotMatch(other, /href="\/admin\/reports"/, 'no longer in the menu');
  assert.equal((await client().get('/admin/settings?tab=reports')).status, 401, 'managers only');
});
