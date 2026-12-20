'use strict';
// The console's pages for every state a client site can be in (src/routes/master/*). The client sites are fakes at
// the network: each test says what a site answers, so the console's own code runs end to end.
process.env.APP_MODE = 'master';
process.env.ADMIN_EMAIL = 'boss@pages.test';
const { db, startServer, Client } = require('../helpers');
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../../src/config');
const master = require('../../src/master');
const auth = require('../../src/auth');
const time = require('../../src/time');

let srv, boss;
const realFetch = globalThis.fetch;
/** host → (method, path, body) → [status, data] (data undefined: not JSON; a thrown error: no answer). */
const sites = new Map();

const status = (over = {}) => ({
  app: 'car-rental', version: { commit: null },
  branding: { name: 'אתר', mailFromName: 'אתר', color: '#0b7a63', contactEmail: '', contactPhone: '', welcomeText: '', logo: false, stored: {} },
  suspended: null, counts: { users: 3, activeUsers: 2, pendingUsers: 0, pendingBookings: 0, upcomingBookings: 1 }, lastBookingAt: null,
  storage: { kind: 'file', id: 'abcd1234', keyExpiresAt: null }, mail: { configured: true, from: 'cars@x.test' }, google: false, googleRelay: null,
  ...over,
});
/** A site answering its status (and its managers) with these; `routes` adds or replaces answers by "METHOD /path". */
function site(host, st = status(), routes = {}) {
  sites.set(host, (method, path, body) => {
    const key = `${method} ${path.split('?')[0]}`;
    if (key in routes) return typeof routes[key] === 'function' ? routes[key](body, path) : routes[key];
    if (key === 'GET /api/manage/status') return [200, st];
    if (key === 'GET /api/manage/admins') return [200, { admins: [] }];
    throw new Error(`no fake answer for ${key}`);
  });
  return `https://${host}`;
}

before(async () => {
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    // Never the real hosting accounts (in some environments a proxy adds real credentials to these).
    if (['api.vercel.com', 'api.turso.tech'].includes(u.host)) throw new Error(`test reached ${u.host}`);
    const fake = sites.get(u.host);
    if (!fake) return realFetch(url, opts);
    const [code, data] = fake(opts.method || 'GET', u.pathname + u.search, opts.body ? JSON.parse(opts.body) : null);
    return new Response(data === undefined ? 'not json' : JSON.stringify(data), { status: code, headers: { 'content-type': 'application/json' } });
  };
  srv = await startServer();
  db.prepare("UPDATE users SET password_hash = ? WHERE email = 'boss@pages.test'").run(auth.hashPassword('Password1'));
  boss = new Client(srv.base);
  await boss.login('boss@pages.test');
});
after(async () => {
  globalThis.fetch = realFetch;
  delete process.env.ADMIN_EMAIL;
  await srv?.close();
});
beforeEach(() => {
  sites.clear();
  for (const c of master.list()) master.remove(c.slug);
  for (const k of ['TURSO_API_TOKEN', 'TURSO_ORG', 'VERCEL_TOKEN', 'VERCEL_TEAM_ID', 'MASTER_SECRET']) delete process.env[k];
  config.smtp = null;
});

const flash = () => boss.flash()?.text || '';
const page = async (slug) => (await boss.get(`/master/clients/${slug}`)).text;

test('a client\'s page: what the site says about itself', async () => {
  master.add({ slug: 'a', name: 'א', url: site('a.example.com', status({
    counts: { users: 9, activeUsers: 5, pendingUsers: 2, pendingBookings: 3, upcomingBookings: 0 }, lastBookingAt: '2026-11-30T10:00',
    storage: { kind: 'temporary', id: 'x' }, google: true, googleRelay: 'https://main.example.com', branding: { ...status().branding, logo: true },
  }), { 'GET /api/manage/admins': [500, undefined] }) });
  let p = await page('a');
  assert.match(p, /stat hot[\s\S]*<b>2<\/b>[\s\S]*stat hot[\s\S]*<b>3<\/b>/, 'waiting users and bookings stand out');
  assert.match(p, /זמני – הנתונים נמחקים!/);
  assert.match(p, /פעילה, דרך כתובת החזרה של/);
  assert.match(p, /30\/11\/2026 10:00/);
  assert.match(p, /לא ניתן לטעון את רשימת המנהלים/);
  assert.match(p, /name="remove_logo"/);

  master.add({ slug: 'b', name: 'ב', url: site('b.example.com', status({ storage: { kind: 'hosted', id: 'h', keyExpiresAt: null }, google: true, mail: { configured: false } })) });
  p = await page('b');
  assert.match(p, /קבוע \(Turso\)/);
  assert.match(p, /ב־Google Cloud צריך להופיע ה־Redirect URI/);
  assert.match(p, /<b>לא מוגדרים<\/b>[\s\S]*כשיוגדרו מיילים במרכז הניהול/);
  assert.doesNotMatch(p, /החלפת מפתח מסד הנתונים/, 'no keys to the services: no key rotation');
  config.smtp = { host: 'smtp.x' };
  master.update('b', { mail_shared_at: time.stamp(), vercel_project: 'car-rental-b' });
  Object.assign(process.env, { TURSO_API_TOKEN: 't', TURSO_ORG: 'org', VERCEL_TOKEN: 'v' });
  p = await page('b');
  assert.match(p, /עדיין לא מוגדרים<\/b> – הגדרות הדואר של מרכז הניהול נשלחו/);
  assert.match(p, /החלפת מפתח מסד הנתונים/);
  // With a mailbox here but no Vercel key to share it with: plainly not set up, without the hint about the console.
  for (const k of ['TURSO_API_TOKEN', 'TURSO_ORG', 'VERCEL_TOKEN']) delete process.env[k];
  master.update('b', { mail_shared_at: null });
  p = await page('b');
  assert.match(p, /<b>לא מוגדרים<\/b> – מנהלים ומשתמשים לא מקבלים מיילים<\/dd>/);
});

test('a client\'s page when its site does not answer, or refuses the console', async () => {
  master.add({ slug: 'off', name: 'כבוי', url: 'https://off.example.com' });
  sites.set('off.example.com', () => { throw new Error('ECONNREFUSED'); });
  let p = await page('off');
  assert.match(p, /אין חיבור לאתר/);
  assert.match(p, /הרשימה תופיע כשיהיה חיבור לאתר/);
  // A new site whose address answers with someone else's token problem: not "still being built".
  db.prepare("UPDATE master_clients SET provisioned = 1, created_at = ? WHERE slug = 'off'").run(time.stamp());
  sites.set('off.example.com', () => [401, { error: 'unauthorized' }]);
  p = await page('off');
  assert.match(p, /אין חיבור לאתר/);
  assert.match(p, /MANAGE_TOKEN/);
});

test('inviting a site\'s manager: every answer the site can give', async () => {
  const answers = [];
  master.add({ slug: 'm', name: 'מ', url: site('m.example.com', status(), {
    'POST /api/manage/admins': (body) => { answers.push(body); return [200, next]; },
  }) });
  let next;
  const invite = async (fields, r) => { next = r; await boss.post('/master/clients/m/managers', fields, '/master/clients/m'); return flash(); };
  assert.match(await invite({}, {}), /אינה תקינה/, 'no address at all');
  assert.match(await invite({ email: 'n@x.test' }, { created: true, emailed: true, link: '/password/reset?token=t' }), /נוצר חשבון מנהל\/ת[\s\S]*עם קישור לבחירת סיסמה/);
  assert.match(await invite({ email: 'n@x.test' }, { promoted: true, emailed: true }), /^החשבון הקיים קיבל הרשאות ניהול[^]*מייל\.$/);
  assert.match(await invite({ email: 'n@x.test' }, { link: '/password/reset?token=t', mailConfigured: true }), /שליחת המייל נכשלה/);
  assert.match(await invite({ email: 'n@x.test' }, { link: '/password/reset?token=t', mailConfigured: false }), /באתר לא מוגדרים מיילים/);
  assert.equal(await invite({ email: 'n@x.test' }, {}), 'החשבון כבר מנהל/ת עבור n@x.test.');
  // A console admin without a name: the invitation says who it is from anyway.
  db.prepare("UPDATE users SET first_name = '', last_name = '' WHERE email = 'boss@pages.test'").run();
  try {
    await invite({ email: 'n@x.test' }, {});
    assert.equal(answers.at(-1).invited_by, 'מנהל השירות');
  } finally {
    db.prepare("UPDATE users SET first_name = 'מנהל', last_name = 'מערכת' WHERE email = 'boss@pages.test'").run();
  }
});

test('the site\'s branding: removing the logo; and unexpected failures still reach the error page', async (t) => {
  let sent;
  master.add({ slug: 'br', name: 'ב', url: site('br.example.com', status(), { 'POST /api/manage/branding': (body) => { sent = body; return [200, { branding: {} }]; } }) });
  const fd = new FormData();
  fd.set('remove_logo', '1');
  await boss.post('/master/clients/br/branding', fd, '/master/clients/br');
  assert.equal(sent.remove_logo, true);
  assert.equal(flash(), 'הפרטים נשמרו באתר של הלקוח');

  // A mistake in the code (not the site's answer) is not turned into a message: it goes to the error page.
  t.mock.method(console, 'error', () => {});
  t.mock.method(master, 'call', async () => { throw new TypeError('bug'); });
  for (const [path, body] of [['/master/clients/br/login', {}], ['/master/clients/br/managers/1/remove', {}]]) {
    assert.equal((await boss.post(path, body, '/master/clients/br')).status, 500, path);
  }
  assert.equal((await boss.get('/master/clients/br/users')).status, 500);
  assert.equal((await boss.get('/master/clients/br/users/1/password')).status, 500);
});

test('a site\'s users: searching, each kind of account, none found, and a new password', async () => {
  const users = [
    { id: 1, firstName: 'א', lastName: 'א', email: 'a@x.test', role: 'admin', status: 'active', hasPassword: true, google: true },
    { id: 2, firstName: 'ב', lastName: 'ב', email: 'b@x.test', role: 'user', status: 'blocked', hasPassword: false, google: false },
  ];
  let emailed = true;
  master.add({ slug: 'u', name: 'ש', url: site('u.example.com', status(), {
    'GET /api/manage/users': (b, path) => [200, path.includes('q=none') ? { total: 2, users: [] } : { total: 2, users }],
    'GET /api/manage/users/2': [200, { user: users[1] }],
    'POST /api/manage/users/2/password': () => [200, { user: users[1], emailed }],
  }) });
  let p = (await boss.get('/master/clients/u/users?q=b')).text;
  assert.match(p, /סיסמה · Google/);
  assert.match(p, /חסום\/ה/);
  assert.match(p, /ללא סיסמה/);
  assert.match(p, />ניקוי</);
  p = (await boss.get('/master/clients/u/users?q=none')).text;
  assert.match(p, /לא נמצאו משתמשים/);
  assert.doesNotMatch((await boss.get('/master/clients/u/users')).text, />ניקוי</);

  assert.equal((await boss.post('/master/clients/u/users/2/password', {}, '/master/clients/u/users/2/password')).status, 400, 'no password typed');
  await boss.post('/master/clients/u/users/2/password', { password: 'Quiet-River-Stone-8', notify: '1' }, '/master/clients/u/users/2/password');
  assert.match(flash(), /ונשלח מייל שהסיסמה הוחלפה/);
  emailed = false;
  await boss.post('/master/clients/u/users/2/password', { password: 'Quiet-River-Stone-9' }, '/master/clients/u/users/2/password');
  assert.doesNotMatch(flash(), /ונשלח מייל/);
});

test('a client\'s details and deleting it: missing fields, and only listing without the services', async () => {
  master.add({ slug: 'd', name: 'שם', url: 'https://d.example.com', manager_email: 'm@x.test' });
  await boss.post('/master/clients/d/details', {}, '/master/clients/d/delete');
  const c = master.get('d');
  assert.equal(c.name, 'שם', 'an empty name keeps the old one');
  assert.equal(c.url, null);
  assert.equal(c.manager_email, null);
  assert.equal(c.manager_invited_at, null);

  const del = (await boss.get('/master/clients/d/delete')).text;
  assert.match(del, /name="mode" value="all" disabled/);
  assert.match(del, /name="mode" value="list" checked/);
  await boss.post('/master/clients/d/delete', {}, '/master/clients/d/delete');
  assert.match(flash(), /אינו תואם/);
  assert.ok(master.get('d'));
});

test('marking server errors as handled: one, several, or none that fit', async () => {
  const fp = 'a1b2c3d4e5f6';
  await boss.post('/master/errors/handled', { site: 'a', fp }, '/master/metrics');
  assert.equal(flash(), 'השגיאה סומנה כטופלה.');
  await boss.post('/master/errors/handled', { site: 'a' }, '/master/metrics');
  assert.equal(flash(), 'לא נמצאה שגיאה לסימון.', 'no fingerprint');
  const body = new URLSearchParams([['item', `a:${fp}`], ['item', 'b:0a0b0c0d0e0f'], ['item', 'bad'], ['_csrf', await boss.csrf('/master/metrics')]]);
  const r = await boss.req('POST', '/master/errors/handled', body); // repeated "item" fields, as the "mark all" form sends
  assert.equal(r.status, 303);
  assert.equal(flash(), '2 שגיאות סומנו כטופלו.', 'the malformed one is skipped');
});

test('a new client and an existing site: every check on the forms', async () => {
  master.add({ slug: 'taken', name: 'x', url: 'https://taken.example.com' });
  let r = await boss.post('/master/clients/new', { contact_email: 'nope', color: 'red' }, '/master/clients/new');
  assert.equal(r.status, 400);
  assert.match(r.text, /יש למלא את שם הלקוח/);
  assert.match(r.text, /המייל ליצירת קשר אינה תקינה/);
  assert.match(r.text, /הצבע אינו תקין/);
  r = await boss.post('/master/clients/new', { name: 'x', slug: 'taken', manager_email: 'm@x.test', contact_email: 'ok@x.test', color: '#123456' }, '/master/clients/new');
  assert.match(r.text, /כבר יש לקוח עם המזהה הזה/);
  assert.doesNotMatch(r.text, /הצבע אינו תקין|המייל ליצירת קשר/);

  r = await boss.post('/master/clients/import', {}, '/master/clients/import');
  assert.equal(r.status, 400);
  assert.match(r.text, /יש למלא את שם הלקוח/);
  assert.match(r.text, /המזהה הקצר/);
  assert.match(r.text, /כתובת האתר אינה תקינה/);
  r = await boss.post('/master/clients/import', { name: 'x', slug: 'taken', url: 'taken.example.com', manager_email: 'bad', vercel_project: 'a b', turso_db: 'c/d' }, '/master/clients/import');
  assert.match(r.text, /כבר יש לקוח עם המזהה הזה/);
  assert.match(r.text, /האתר בכתובת הזו כבר ברשימה/);
  assert.match(r.text, /של המנהל\/ת אינה תקינה/);
  assert.match(r.text, /שם הפרויקט ב־Vercel אינו תקין/);
  assert.match(r.text, /שם מסד הנתונים אינו תקין/);
});

test('the console\'s settings: each connection\'s state, the secret\'s source, the main admin, and the test e-mail', async (t) => {
  let p = (await boss.get('/master/settings')).text;
  assert.match(p, /TURSO_API_TOKEN, TURSO_ORG/);
  assert.match(p, /נוצר ונשמר במסד הנתונים של המרכז/);
  Object.assign(process.env, { TURSO_API_TOKEN: 't', TURSO_ORG: 'org', VERCEL_TOKEN: 'v', VERCEL_TEAM_ID: 'team_1', MASTER_SECRET: 's' });
  p = (await boss.get('/master/settings')).text;
  assert.match(p, /צוות <code dir="ltr">team_1/);
  assert.match(p, /\(MASTER_SECRET\)/);
  delete process.env.VERCEL_TEAM_ID;
  assert.match((await boss.get('/master/settings')).text, /חשבון אישי/);
  p = (await boss.get('/master/settings?tab=signin')).text;
  assert.match(p, /id="signin" role="tabpanel" >/);
  assert.match(p, /מנהל\/ת פעיל\/ה/);
  assert.match(p, />סיסמה</);
  assert.match(p, /כל מנהלי המרכז/);

  const mail = require('../../src/mail');
  t.mock.method(mail, 'test', async () => false);
  await boss.post('/master/settings/test-email', {}, '/master/settings');
  assert.match(flash(), /נכשלה/);
  mail.test.mock.mockImplementation(async () => true);
  await boss.post('/master/settings/test-email', {}, '/master/settings');
  assert.match(flash(), /לא הוגדר שרת דואר/);
  config.smtp = { host: 'smtp.x' };
  await boss.post('/master/settings/test-email', {}, '/master/settings');
  assert.match(flash(), /מייל בדיקה נשלח/);
});

test('the console\'s admins: passkeys shown when on, a missing address, an unknown admin, and a new password e-mailed', async (t) => {
  const passkeys = require('../../src/passkeys');
  const other = db.prepare(`INSERT INTO users (first_name, last_name, id_number, phone, email, password_hash, role, status, created_at, updated_at)
    VALUES ('ע', 'ע', 'adm-x', '', 'other@pages.test', ?, 'admin', 'active', ?, ?)`).run(auth.hashPassword('Password1'), time.stamp(), time.stamp()).lastInsertRowid;
  t.mock.method(passkeys, 'enabled', () => true);
  t.mock.method(passkeys, 'consoleRequires', () => false);
  t.mock.method(passkeys, 'has', (id) => id === Number(other));
  const p = (await boss.get('/master/admins')).text;
  assert.match(p, /מפתח גישה/);
  assert.match(p, /בלי מפתח גישה/);
  assert.match(p, /הסרת מפתחות הגישה/);

  await boss.post('/master/admins', { first_name: 'x' }, '/master/admins');
  assert.match(flash(), /יש למלא שם פרטי וכתובת/);
  assert.equal((await boss.get('/master/admins/99999/password')).location, '/master/admins');
  assert.equal((await boss.post('/master/admins/99999/password', { password: 'x' }, '/master/admins')).location, '/master/admins');
  assert.equal((await boss.post(`/master/admins/${other}/password`, {}, '/master/admins')).status, 400, 'no password typed');

  const mail = require('../../src/mail');
  t.mock.method(mail, 'passwordSetByAdmin', async () => true);
  config.smtp = { host: 'smtp.x' };
  await boss.post(`/master/admins/${other}/password`, { password: 'Quiet-River-Stone-8', notify: '1' }, '/master/admins');
  assert.match(flash(), /ונשלח מייל שהסיסמה הוחלפה/);
  db.prepare('DELETE FROM users WHERE id = ?').run(other);
});

test('the console asks for a passkey first, also on a form post', async (t) => {
  const passkeys = require('../../src/passkeys');
  t.mock.method(passkeys, 'consoleRequires', () => true);
  t.mock.method(passkeys, 'has', () => false);
  const r = await boss.post('/master/settings/test-email', {}, '/me/security');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/me/security#passkeys');
});

test('a new console admin whose invitation could not be e-mailed, and the main admin\'s sign-in details', async (t) => {
  const mail = require('../../src/mail');
  t.mock.method(mail, 'invitation', async () => false);
  config.smtp = { host: 'smtp.x' };
  const r = await boss.post('/master/admins', { email: 'fresh@pages.test', first_name: 'ח' }, '/master/admins');
  assert.equal(r.status, 200);
  assert.match(r.text, /fresh@pages\.test נוסף\/ה, אבל שליחת המייל נכשלה/);
  assert.match((await boss.get('/master/settings?tab=signin')).text, />סיסמה · קוד חד־פעמי במייל</);
  config.smtp = null;
  db.prepare("DELETE FROM users WHERE email = 'fresh@pages.test'").run();

  // ADMIN_EMAIL names an account that is not there yet (it is created at the next start), signing in with Google.
  process.env.ADMIN_EMAIL = 'next@pages.test';
  config.google.clientId = 'gid';
  config.google.clientSecret = 'gs';
  try {
    const p = (await boss.get('/master/settings?tab=signin')).text;
    assert.match(p, /ייווצר בהפעלה הבאה/);
    assert.match(p, />אין סיסמה · Google</);
  } finally {
    process.env.ADMIN_EMAIL = 'boss@pages.test';
    config.google.clientId = null;
    config.google.clientSecret = null;
  }
});

test('the scheduled run tells the health check which sites did not run their jobs', async (t) => {
  const http = require('node:http');
  const pings = [];
  const hc = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { pings.push({ url: req.url, body: b }); res.end('ok'); }); });
  await new Promise((r) => hc.listen(0, '127.0.0.1', r));
  process.env.CRON_SECRET = 'cron-pages';
  process.env.HEALTHCHECK_URL = `http://127.0.0.1:${hc.address().port}/ping`;
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  try {
    master.add({ slug: 'ok', name: 'ok', url: site('ok.example.com', status(), { 'POST /api/manage/run-jobs': [200, { ok: true, reminders: 0 }] }) });
    master.add({ slug: 'broken', name: 'broken', url: site('broken.example.com', status(), { 'POST /api/manage/run-jobs': [500, { message: 'boom' }] }) });
    const r = await realFetch(`${srv.base}/internal/cron`, { headers: { authorization: 'Bearer cron-pages' } });
    assert.equal(r.status, 200);
    assert.equal(pings.at(-1).url, '/ping/fail');
    assert.match(pings.at(-1).body, /did not run their jobs: broken/);
    master.remove('broken');
    await realFetch(`${srv.base}/internal/cron`, { headers: { authorization: 'Bearer cron-pages' } });
    assert.equal(pings.at(-1).url, '/ping');
    assert.match(pings.at(-1).body, /1 sites ran their jobs/);
  } finally {
    delete process.env.CRON_SECRET;
    delete process.env.HEALTHCHECK_URL;
    hc.close();
  }
});

test('the scheduled run asks the sites before the console\'s own jobs are done, not after them', async (t) => {
  process.env.CRON_SECRET = 'cron-order';
  t.mock.method(console, 'log', () => {});
  const lastRun = () => db.prepare("SELECT value FROM job_state WHERE key = 'last_run'").get()?.value;
  db.prepare("INSERT INTO job_state (key, value) VALUES ('last_run', 'before') ON CONFLICT(key) DO UPDATE SET value = 'before'").run();
  let seen = null;
  try {
    master.add({ slug: 'order', name: 'order', url: site('order.example.com', status(), {
      'POST /api/manage/run-jobs': () => { seen = lastRun(); return [200, { ok: true, reminders: 0 }]; },
    }) });
    const r = await realFetch(`${srv.base}/internal/cron`, { headers: { authorization: 'Bearer cron-order' } });
    assert.equal(r.status, 200);
    assert.equal(seen, 'before', 'the site was asked while the console\'s own jobs were still running');
    assert.notEqual(lastRun(), 'before', 'and the console\'s own jobs ran too');
  } finally {
    master.remove('order');
    delete process.env.CRON_SECRET;
  }
});
