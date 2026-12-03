'use strict';
// The console's page pieces (src/routes/master/views.js): every state a client, a site's numbers or an account can be
// in, as the console shows it.
process.env.APP_MODE = 'master';
const { db } = require('../helpers');
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const time = require('../../src/time');
const master = require('../../src/master');
const v = require('../../src/routes/master/views');

const req = { session: { csrf: 'token' } };
const s = (x) => String(x);
const ago = (min) => time.stamp(new Date(Date.now() - min * 60000));
const inDays = (d) => new Date(Date.now() + d * 86400000).toISOString();

afterEach(() => {
  delete process.env.ADMIN_EMAIL;
  delete process.env.VERCEL_GIT_COMMIT_SHA;
  delete process.env.VERCEL_PROJECT_ID;
  db.exec('DELETE FROM error_handled');
});

test('names, roles and who counts as the main admin', () => {
  assert.equal(v.fullName({ first_name: 'דנה' }), 'דנה');
  assert.equal(v.fullName({ last_name: 'לוי' }), 'לוי');
  assert.equal(v.fullName({}), '');
  assert.match(s(v.ROLE_LABEL({ role: 'admin' })), /מנהל\/ת/);
  assert.match(s(v.ROLE_LABEL({ role: 'user' })), /משתמש\/ת/);
  assert.equal(v.isMainAdmin(null), false);
  assert.equal(v.isMainAdmin({ email: 'any@x.test' }), true, 'without ADMIN_EMAIL every console admin');
  process.env.ADMIN_EMAIL = 'boss@x.test';
  assert.equal(v.isMainAdmin({ email: 'boss@x.test' }), true);
  assert.equal(v.isMainAdmin({ email: 'other@x.test' }), false);
});

test('a client\'s state: online, suspended, being built, without an address, or not answering', () => {
  const fresh = { provisioned: 1, created_at: ago(5), url: 'https://a.example' };
  const old = { provisioned: 1, created_at: ago(60), url: 'https://a.example' };
  assert.equal(v.isNew(fresh), true);
  assert.equal(v.isNew(old), false);
  assert.equal(v.isNew({ created_at: ago(1) }), false, 'imported, not made here');
  assert.match(s(v.stateBadge(old, { online: true, data: {} })), /פעיל/);
  assert.match(s(v.stateBadge(old, { online: true, data: { suspended: true } })), /מושהה/);
  assert.match(s(v.stateBadge({ ...fresh, url: null }, { online: false })), /בבנייה/);
  assert.match(s(v.stateBadge({ ...old, url: null }, { online: false })), /ללא כתובת/);
  assert.match(s(v.stateBadge(fresh, { online: false, kind: 'timeout' })), /בבנייה/);
  assert.match(s(v.stateBadge(fresh, { online: false, kind: 'unauthorized' })), /לא זמין/, 'a refusal is not "still building"');
  assert.match(s(v.stateBadge(old, { online: false, kind: 'down' })), /לא זמין/);
  assert.equal(v.statusData({ online: true, data: 1, last: 2 }), 1);
  assert.equal(v.statusData({ online: false, data: 1, last: 2 }), 2);
  assert.match(s(v.dot('#123abc')), /#123abc/);
  assert.doesNotMatch(s(v.dot('red;}')), /red/, 'only a colour code reaches the style');
  assert.doesNotMatch(s(v.dot()), /undefined/);
});

test('sign-in buttons and the waiting counts across sites', () => {
  const c = { slug: 'a b', name: 'אתר' };
  const plain = s(v.loginButton(req, c, null, 'כניסה', 'btn'));
  assert.match(plain, /\/master\/clients\/a%20b\/login/);
  assert.doesNotMatch(plain, /name="next"|title=/);
  const full = s(v.loginButton(req, c, '/admin/users', 'כניסה', 'btn', 'רמז'));
  assert.match(full, /name="next" value="\/admin\/users"/);
  assert.match(full, /title="רמז"/);
  assert.equal(v.waitingCount(req, c, { online: true }, 0, '/admin'), '0');
  assert.equal(v.waitingCount(req, c, { online: false }, 3, '/admin'), '3', 'a site that does not answer: just the number');
  assert.equal(v.waitingCount(req, c, { online: false }, undefined, '/admin'), '0');
  assert.match(s(v.waitingCount(req, c, { online: true }, 3, '/admin')), /waiting-link/);
  const clients = [{ slug: 'a', name: 'א' }, { slug: 'b', name: 'ב' }, { slug: 'c', name: 'ג' }];
  const statuses = [{ online: true, data: { counts: { users: 2 } } }, { online: true, data: {} }, { online: false }];
  const box = s(v.waitingBox(req, clients, statuses, 'users', 'users', 'ממתינים', '/admin/users'));
  assert.match(box, /stat hot/);
  assert.match(box, /א: 2/);
  assert.doesNotMatch(box, /ב:|ג:/);
  const none = s(v.waitingBox(req, clients.slice(1), statuses.slice(1), 'users', 'users', 'ממתינים', '/admin/users'));
  assert.match(none, /אין כרגע באף אתר/);
  assert.doesNotMatch(none, /stat hot/);
});

test('numbers, sizes and usage bars', () => {
  assert.equal(v.num(null), '—');
  assert.equal(v.num(1234), (1234).toLocaleString('he-IL'));
  assert.equal(v.bytes(null), '—');
  assert.equal(v.bytes(512), '512 B');
  assert.equal(v.bytes(1500), '1.5 KB');
  assert.equal(v.bytes(25000000), '25 MB');
  assert.equal(v.bytes(5e15), '5000 TB', 'stops at the largest unit');
  const noLimit = s(v.meterRow('x', { used: 5, limit: null }));
  assert.doesNotMatch(noLimit, /mon-bar| \/ /);
  assert.match(s(v.meterRow('x', { used: 1, limit: 100, pct: 1, level: 'ok' })), /mon-bar mon-ok/);
  assert.match(s(v.meterRow('x', { used: 85, limit: 100, pct: 85, level: 'warn' })), /מתקרב למגבלה/);
  assert.match(s(v.meterRow('x', { used: 99, limit: 100, pct: 99, level: 'bad' }, v.bytes)), /כמעט במגבלה!/);
  assert.match(s(v.meterRow('x', { used: 0, limit: 100, pct: 0, level: 'ok' })), /width:1%/, 'an empty bar still shows a sliver');
  assert.match(s(v.meterRow('x', { used: 300, limit: 100, pct: 300, level: 'bad' })), /width:100%/, 'never wider than the bar');
});

test('an account card: its data, no key, or an error from the service', () => {
  assert.match(s(v.accountCard('T', 'file', { ok: true, data: { n: 7 } }, (d) => `n=${d.n}`)), /n=7/);
  assert.match(s(v.accountCard('T', 'file', { ok: false, error: 'not_configured' }, () => '')), /אין מפתח API/);
  assert.match(s(v.accountCard('T', 'file', { ok: false, error: 'HTTP 500' }, () => '')), /לא ניתן לקרוא[\s\S]*HTTP 500/);
});

test('server errors: open, new, back after being handled, and handled ones hidden', () => {
  const recent = (over) => ({ fp: 'f1', name: 'TypeError', message: 'x is undefined', count: 2, first_at: ago(60 * 48), last_at: ago(10), ...over });
  assert.equal(v.errorsCell('a', null), '—');
  assert.match(s(v.errorsCell('a', { recent: [] })), /אין/);
  assert.match(s(v.errorsCell('a', { recent: [recent()] })), /mon-ok[\s\S]*1 פתוחות/, 'old and open: listed, not amber');
  assert.match(s(v.errorsCell('a', { recent: [recent({ first_at: ago(30) })] })), /mon-warn/, 'new in the last day: amber');
  assert.deepEqual(v.siteErrors(new Map(), 'a', undefined), []);

  const empty = s(v.errorsCard(req, [{ slug: 'a', site: 'א', errors: { recent: [] } }]));
  assert.match(empty, /לא היו שגיאות שרת/);
  assert.doesNotMatch(empty, /סמן הכל כטופל/);
  const one = s(v.errorsCard(req, [{ slug: 'a', site: 'א', errors: { recent: [recent({ first_at: ago(30), route: 'GET /me', frame: 'src/x.js:1', stack: 'at x' })] } }]));
  assert.match(one, /חדשה/);
  assert.match(one, /GET \/me[\s\S]*src\/x\.js:1/);
  assert.match(one, /<summary class="small">מקום בקוד/);
  assert.doesNotMatch(one, /סמן הכל כטופל/, 'one error: its own button is enough');
  const two = s(v.errorsCard(req, [{ slug: 'a', site: 'א', errors: { recent: [recent(), recent({ fp: 'f2', last_at: ago(20) })] } }]));
  assert.match(two, /סמן הכל כטופל/);
  assert.doesNotMatch(two, /badge-pending">חדשה|חזרה<|<summary/);

  db.prepare('INSERT INTO error_handled (site, fp, handled_at) VALUES (?, ?, ?)').run('a', 'f1', ago(5));
  db.prepare('INSERT INTO error_handled (site, fp, handled_at) VALUES (?, ?, ?)').run('a', 'f2', ago(5));
  const hidden = s(v.errorsCard(req, [{ slug: 'a', site: 'א', errors: { recent: [recent(), recent({ fp: 'f2', last_at: ago(20) })] } }]));
  assert.match(hidden, /אין שגיאות פתוחות/);
  assert.match(hidden, /2 שגיאות סומנו כטופלו/);
  const oneHidden = s(v.errorsCard(req, [{ slug: 'a', site: 'א', errors: { recent: [recent({ fp: 'f2', last_at: ago(20) })] } }]));
  assert.match(oneHidden, /שגיאה אחת סומנה כטופלה/);
  const back = s(v.errorsCard(req, [{ slug: 'a', site: 'א', errors: { recent: [recent({ last_at: ago(1) })] } }]));
  assert.match(back, /חזרה/, 'seen again after it was marked');
  assert.match(s(v.errorsCell('a', { recent: [recent({ last_at: ago(1) })] })), /mon-warn/);
  assert.match(s(v.errorsCell('a', { recent: [recent()] })), /אין/, 'handled and not seen since');
});

test('the alerts card, the key\'s expiry, request times and versions', () => {
  assert.match(s(v.alertsCard([], [])), /אין התראות פתוחות[\s\S]*כבויות/);
  const open = s(v.alertsCard([{ level: 'bad', text: 'האתר לא עונה', since: ago(30) }], ['a@x.test']));
  assert.match(open, /האתר לא עונה/);
  assert.match(open, /נשלחות אל a@x\.test/);

  assert.match(s(v.keyExpiry(null)), /ללא תפוגה/);
  assert.match(s(v.keyExpiry(inDays(-2))), /פג תוקף/);
  assert.match(s(v.keyExpiry(inDays(10))), /פג בעוד (9|10) ימים/);
  assert.match(s(v.keyExpiry(inDays(200))), /תקף עד/);

  assert.equal(v.msBound(null), 'מעל 5 ש׳');
  assert.equal(v.msBound(250), 'עד 250 ms');
  assert.equal(v.requestsCell(null), '—');
  assert.match(s(v.requestsCell({ p95: 500, p50: 100, dbShare: 12, requests: 40 })), /95%: עד 500 ms[\s\S]*12%/);

  assert.equal(v.versionLabel(null), '');
  assert.equal(v.versionLabel({ version: {} }), '');
  assert.doesNotMatch(s(v.versionLabel({ version: { commit: 'abc1234' } })), /גרסה שונה/, 'the console\'s own commit unknown');
  process.env.VERCEL_GIT_COMMIT_SHA = 'abc1234ffff';
  assert.doesNotMatch(s(v.versionLabel({ version: { commit: 'abc1234' } })), /גרסה שונה/);
  assert.match(s(v.versionLabel({ version: { commit: 'def5678' } })), /גרסה שונה/);
});

test('the setup notice shows until Turso, Vercel and the code repository are all connected', (t) => {
  t.mock.method(master, 'providers', () => ({ turso: true, vercel: true }));
  t.mock.method(master, 'clientRepo', () => 'owner/repo');
  assert.equal(v.setupNotice(), '');
  master.clientRepo.mock.mockImplementation(() => null);
  assert.match(s(v.setupNotice()), /חסרים חיבורים/);
  master.providers.mock.mockImplementation(() => ({ turso: false, vercel: true }));
  master.clientRepo.mock.mockImplementation(() => 'owner/repo');
  assert.match(s(v.setupNotice()), /חסרים חיבורים/);
});

// ---------- The monitoring section ----------
const meters = (level = 'ok') => ({ a: { used: 1, limit: 10, pct: 10, level } });
const turso = (over = {}) => ({
  ok: true,
  data: {
    plan: 'scaler', overages: true, balance: '4.20', period: { start: '2026-12-01T00:00:00Z', end: '2026-12-31T00:00:00Z' },
    unpaidInvoices: 0, blocked: { reads: false, writes: false }, paymentFailing: false,
    meters: { rowsRead: meters().a, rowsWritten: meters().a, storage: meters().a, databases: meters().a },
    perDb: { 'db-a': { rows_read: 10, rows_written: 2, storage_bytes: 2048 }, 'db-own': { rows_read: 5 } }, ...over,
  },
});
const vercel = (over = {}) => ({
  ok: true,
  data: {
    plan: 'hobby', status: 'active', blocked: false, errors: 3, errorRate: 0.5, since: '2026-12-01',
    meters: { requests: meters().a, invocations: meters().a, bandwidth: meters().a, gbHours: { used: 1.234, limit: 100, pct: 1, level: 'ok' } },
    perProject: { 'proj-a': 77, 'car-rental-master': 9 }, ...over,
  },
});
const site = (over = {}) => ({
  online: true, ms: 200,
  data: {
    version: { commit: 'abc1234' }, storage: { kind: 'hosted', host: 'db-a-org.turso.io', keyExpiresAt: inDays(200) },
    metrics: {
      requests: { p95: 300, p50: 80, dbShare: 20, requests: 100 },
      db: { queryMs: 4, sizeBytes: 4096, rows: { users: 3, bookings: 4, audit: 5, sessions: 6 } }, files: { count: 2, bytes: 1500 },
      mail: { today: { recipients: 4, failed: 0 }, failed: 0, waiting: 0 }, jobs: { lastRun: ago(5) }, errors: { recent: [], kinds24h: 0, new24h: 0 },
    },
  },
  ...over,
});
const own = { requests: null, db: { sizeBytes: 1000, rows: { users: 2 } }, files: { count: 0 }, mail: { today: { recipients: 1 } }, errors: { recent: [] } };
const client = (over = {}) => ({ slug: 'a', name: 'אתר א', vercel_project: 'proj-a', turso_db: 'db-a', ...over });

test('monitoring: all fine', (t) => {
  t.mock.method(master, 'databaseName', () => 'db-a');
  process.env.VERCEL_PROJECT_ID = 'prj_console';
  const out = s(v.monitoringSection(req, [client()], [site()], { turso: turso(), vercel: vercel() }, own, 'db-own'));
  assert.match(out, /הכול תקין/);
  assert.match(out, /scaler \(חריגות מותרות\)/);
  assert.match(out, /\$4\.20/);
  assert.match(out, /חינם, לשימוש לא מסחרי/);
  assert.match(out, /רצות כל 10 דקות/);
  assert.match(out, /לפני 5 דק׳/);
  assert.match(out, /10 נקראו/, 'the site\'s own Turso usage');
  assert.match(out, />77</, 'the site\'s requests this month');
  assert.match(out, /5 נקראו/, 'the console\'s own database');
  assert.match(out, />9</, 'the console\'s own requests');
  assert.match(out, /1\.23/, 'GB-hours to two decimals');
  assert.doesNotMatch(out, /דברים לבדוק|יש בעיה/);
});

test('monitoring: things to check, problems, and sites that do not answer', (t) => {
  t.mock.method(master, 'databaseName', () => 'db-x');
  const late = site({ ms: 2000 });
  late.data.metrics.jobs.lastRun = ago(60);
  late.data.metrics.mail.failed = 2;
  late.data.metrics.mail.today.failed = 1;
  late.data.metrics.errors = { recent: [{ fp: 'e', name: 'E', message: 'm', count: 1, first_at: ago(10), last_at: ago(5) }], kinds24h: 1, new24h: 1 };
  late.data.storage = { kind: 'hosted', host: 'db-x', keyExpiresAt: null };
  const warn = s(v.monitoringSection(req, [client({ vercel_project: null })], [late], { turso: turso({ meters: { ...turso().data.meters, storage: meters('warn').a } }), vercel: vercel() }, null, null));
  assert.match(warn, /דברים לבדוק/);
  assert.match(warn, /לא רצו לאחרונה בכל האתרים/);
  assert.match(warn, /2 נכשלו/);
  assert.match(warn, /ללא תפוגה/);
  assert.doesNotMatch(warn, /מרכז הניהול<\/b><\/td><td data-label="זמן תגובה">/, 'no console row without its own numbers');

  const never = site();
  never.data.metrics.jobs.lastRun = null;
  delete never.data.metrics.mail;
  delete never.data.version;
  never.data.storage = { kind: 'file' };
  const bad = s(v.monitoringSection(req, [client(), client({ slug: 'b', name: 'אתר ב' }), client({ slug: 'c', name: 'אתר ג' })],
    [never, { online: false, error: 'timeout' }, { online: false }],
    {
      turso: turso({ blocked: { reads: true, writes: false }, unpaidInvoices: 2, paymentFailing: true, plan: null, balance: null, period: {} }),
      vercel: vercel({ blocked: true, blockReason: 'fair use', plan: 'pro', errorRate: 7, perProject: {} }),
    }, own, 'db-none'));
  assert.match(bad, /יש בעיה/);
  assert.match(bad, /2 לא שולמו/);
  assert.match(bad, /קריאה חסומה/);
  assert.match(bad, /התשלום נכשל/);
  assert.match(bad, /חסום \(fair use\)/);
  assert.match(bad, /\$0\.00/);
  assert.match(bad, /אף פעם/);
  assert.match(bad, /timeout/);
  assert.match(bad, /לא עונה/);
  assert.match(bad, /mon-bad[^<]*<\/span><span class="sr-only">בעיה: <\/span>7 \(7%\)|7%\)/);

  const writes = s(v.monitoringSection(req, [], [], { turso: turso({ blocked: { reads: false, writes: true } }), vercel: vercel({ blocked: true, status: undefined }) }, null, null));
  assert.match(writes, /כתיבה חסומה/);
  assert.match(writes, /חסום</);
  const off = s(v.monitoringSection(req, [], [], { turso: { ok: false, error: 'not_configured' }, vercel: { ok: false, error: 'boom' } }, null, null));
  assert.match(off, /אין מפתח API/);
  assert.match(off, /boom/);
  const vWarn = s(v.monitoringSection(req, [], [], { turso: { ok: false, error: 'x' }, vercel: vercel({ errorRate: 2, status: 'grace' }) }, null, null));
  assert.match(vWarn, /grace/);
  assert.match(vWarn, /mon-warn/);
});

test('monitoring: a site whose jobs are a little late, an errors kind still open, and the mail meter near its limit', (t) => {
  t.mock.method(master, 'databaseName', () => 'db-a');
  const a = site();
  a.data.metrics.jobs.lastRun = ago(300);
  a.data.metrics.errors = { recent: [{ fp: 'e', name: 'E', message: 'm', count: 1, first_at: ago(60 * 30), last_at: ago(5) }], kinds24h: 1, new24h: 0 };
  a.data.metrics.mail.today.recipients = 450;
  const out = s(v.monitoringSection(req, [client()], [a], { turso: turso(), vercel: vercel() }, null, null));
  assert.match(out, /יש בעיה/, 'jobs not run for hours');
  assert.match(out, /לפני 300 דק׳/);
});

test('monitoring: a site too old to send its numbers, mail waiting to be resent, and errors newest first', (t) => {
  t.mock.method(master, 'databaseName', () => 'db-a');
  const older = { online: true, ms: 100, data: { storage: { kind: 'file' } } };
  const waiting = site();
  waiting.data.metrics.mail.waiting = 3;
  const out = s(v.monitoringSection(req, [client({ slug: 'old', name: 'ישן' }), client()], [older, waiting],
    { turso: turso(), vercel: vercel({ plan: null }) }, null, null));
  assert.match(out, /<td data-label="מסד נתונים">—<\/td>/, 'no numbers from a site that does not send them');
  assert.match(out, /ממתינים לשליחה חוזרת<\/dt><dd><span class="mon-dot mon-warn/);
  assert.match(out, /<dt>תוכנית<\/dt><dd>—/);
  const e = (fp, min) => ({ fp, name: 'E', message: fp, count: 1, first_at: ago(60 * 48), last_at: ago(min) });
  const card = s(v.errorsCard(req, [{ slug: 'a', site: 'א', errors: { recent: [e('older', 30), e('newest', 1), e('middle', 10)] } }]));
  assert.ok(card.indexOf('newest') < card.indexOf('middle') && card.indexOf('middle') < card.indexOf('older'));
});
