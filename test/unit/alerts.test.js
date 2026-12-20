'use strict';
// The console's e-mail alerts (src/alerts.js): which problems a monitoring snapshot raises and how each is worded,
// marking errors as handled, and two runs at the same moment.
process.env.APP_MODE = 'master';
const { db } = require('../helpers');
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const time = require('../../src/time');
const alerts = require('../../src/alerts');

const ago = (min) => time.stamp(new Date(Date.now() - min * 60000));
const keyIn = (d) => new Date(Date.now() + d * 86400000).toISOString();
const ok = (level = 'ok') => ({ used: 1, limit: 10, pct: 10, level });
const quietAcc = { turso: { ok: false, error: 'not_configured' }, vercel: { ok: false, error: 'not_configured' } };
const byKey = (list) => Object.fromEntries(list.map((p) => [p.key, p]));

afterEach(() => {
  db.exec('DELETE FROM error_handled; DELETE FROM alerts');
  db.prepare("DELETE FROM job_state WHERE key = 'alerts_at'").run();
});

test('a site: not answering, slow, jobs, its database key, failed mail', () => {
  const site = (metrics, storage, ms = 100) => ({ online: true, ms, data: { metrics, storage } });
  const p = byKey(alerts.problems({
    clients: [{ slug: 'a' }, { slug: 'b', name: 'ב' }, { slug: 'c', name: 'ג' }, { slug: 'd', name: 'ד' }, { slug: 'e', name: 'ה' }, { slug: 'f', name: 'ו' }],
    statuses: [
      { online: false },
      { online: false, error: 'Timeout.' },
      site({ jobs: { lastRun: null }, mail: { failed: 2, today: { failed: 0, recipients: 1 } } }, { kind: 'hosted' }, 4000),
      site({ jobs: { lastRun: ago(60) } }, { kind: 'hosted', keyExpiresAt: keyIn(-3) }),
      site({}, { kind: 'hosted', keyExpiresAt: keyIn(10) }, 2000),
      site({ mail: { failed: 0, today: { failed: 0, recipients: 499 } } }),
    ],
    acc: quietAcc,
  }));
  assert.equal(p['site:a:online'].text, 'a: האתר לא עונה.', 'without a name: its slug');
  assert.equal(p['site:b:online'].text, 'ב: האתר לא עונה – Timeout.');
  assert.match(p['site:c:jobs'].text, /לא רצו אף פעם/);
  assert.match(p['site:d:jobs'].text, /לא רצו כבר \d+ דק׳/);
  assert.match(p['site:c:key'].text, /ללא תאריך תפוגה/);
  assert.match(p['site:d:key'].text, /מפתח מסד הנתונים פג/);
  assert.match(p['site:e:key'].text, /יפוג בעוד (9|10) ימים/);
  assert.equal(p['site:c:slow'].level, 'warn');
  assert.equal(p['site:e:slow'], undefined, 'slow but not very slow: no e-mail');
  assert.match(p['site:c:mail'].text, /2 מיילים נכשלו סופית/);
  assert.equal(p['mail:daily'].level, 'bad', '500 of 500 recipients today, across the sites');
});

test('server errors: new, repeated, back after being handled, at most three per site', () => {
  const e = (fp, over) => ({ fp, name: 'TypeError', message: 'boom', count: 1, first_at: ago(10), last_at: ago(5), ...over });
  db.prepare('INSERT INTO error_handled (site, fp, handled_at) VALUES (?, ?, ?)').run('a', 'back', ago(30));
  db.prepare('INSERT INTO error_handled (site, fp, handled_at) VALUES (?, ?, ?)').run('a', 'done', ago(1));
  const list = alerts.problems({
    clients: [{ slug: 'a', name: 'א' }],
    statuses: [{ online: true, ms: 1, data: { metrics: { errors: { recent: [
      e('done'), e('old', { first_at: ago(60 * 48) }), e('back'), e('new1', { route: 'GET /me', frame: 'src/x.js:1', count: 4 }), e('new2'), e('new3'),
    ] } } } }],
    acc: quietAcc,
    own: { errors: { recent: [e('c1')] }, mail: { today: { recipients: 2 } } },
  });
  const p = byKey(list);
  assert.equal(Object.keys(p).filter((k) => k.startsWith('error:a:')).length, 3, 'at most three per site in one e-mail');
  assert.ok(Object.keys(p).some((k) => k.startsWith('error:a:back:again:')));
  assert.match(list.find((x) => x.key.startsWith('error:a:back')).text, /חזרה אחרי שסומנה כטופלה/);
  assert.match(p['error:a:new1'].text, /שגיאת שרת חדשה \(4 פעמים\): .*TypeError: boom · GET \/me · src\/x\.js:1/);
  assert.equal(p['error:a:done'], undefined, 'handled and not seen since');
  assert.equal(p['error:a:old'], undefined, 'an old kind is not news');
  assert.match(p['error:console:c1'].text, /^מרכז הניהול: שגיאת שרת חדשה: /);
});

test('the accounts: blocked, unpaid, near their limits, or unreadable', () => {
  const turso = { ok: true, data: { plan: 'free', blocked: { reads: true, writes: false }, paymentFailing: true, unpaidInvoices: 1,
    meters: { rowsRead: ok('warn'), rowsWritten: ok(), storage: ok('bad'), databases: ok() } } };
  const vercel = { ok: true, data: { plan: 'hobby', blocked: true, blockReason: null, errorRate: 10, errors: 50,
    meters: { requests: ok('warn'), invocations: ok(), bandwidth: ok(), gbHours: ok() } } };
  const p = byKey(alerts.problems({ clients: [], statuses: [], acc: { turso, vercel } }));
  assert.match(p['turso:blocked'].text, /חסם קריאה/);
  assert.equal(p['turso:payment'].level, 'bad');
  assert.match(p['turso:invoices'].text, /1 חשבוניות/);
  assert.match(p['turso:rowsRead'].text, /10% מהמגבלה של תוכנית free/);
  assert.equal(p['turso:storage'].level, 'bad');
  assert.equal(p['turso:rowsWritten'], undefined);
  assert.equal(p['vercel:blocked'].text, 'Vercel חסם את החשבון: האתרים לא זמינים.');
  assert.equal(p['vercel:requests'].level, 'warn');
  assert.match(p['vercel:errors'].text, /10% מהפעלות השרת/);

  const writes = byKey(alerts.problems({ clients: [], statuses: [], acc: {
    turso: { ok: true, data: { ...turso.data, blocked: { reads: false, writes: true }, paymentFailing: false, unpaidInvoices: 0 } },
    vercel: { ok: true, data: { ...vercel.data, blocked: true, blockReason: 'fair use', errorRate: 10, errors: 5 } },
  } }));
  assert.match(writes['turso:blocked'].text, /חסם כתיבה/);
  assert.match(writes['vercel:blocked'].text, /\(fair use\)/);
  assert.equal(writes['vercel:errors'], undefined, 'a high rate of only a few errors is not worth an e-mail');

  const down = byKey(alerts.problems({ clients: [], statuses: [], acc: { turso: { ok: false, error: '401: bad token' }, vercel: { ok: false, error: 'timeout' } } }));
  assert.match(down['turso:api'].text, /401: bad token/);
  assert.match(down['vercel:api'].text, /timeout/);
  assert.deepEqual(alerts.problems({ clients: [], statuses: [], acc: quietAcc }), [], 'no keys configured: nothing to say');
});

test('marking errors as handled drops their open alerts, by anyone or by the system', () => {
  db.prepare("INSERT INTO alerts (key, level, text, since, sent_at) VALUES ('error:a:f', 'warn', 'x', ?, 0), ('error:a:f:again:1', 'warn', 'x', ?, 0)").run(ago(1), ago(1));
  assert.equal(alerts.markHandled([{ site: 'a', fp: 'f' }]), 1);
  assert.equal(db.prepare('SELECT handled_by FROM error_handled WHERE site = ? AND fp = ?').get('a', 'f').handled_by, null);
  assert.equal(alerts.open().length, 0);
});

test('two runs at the same moment: only the one that claimed it checks', async (t) => {
  const snap = { clients: [], statuses: [], acc: quietAcc };
  db.prepare("INSERT INTO job_state (key, value) VALUES ('alerts_at', ?)").run(String(Date.now() - 10 * 60000));
  // Another run claims it between this run's read and its own claim.
  const prepare = db.prepare;
  t.mock.method(db, 'prepare', function racing(sql) {
    if (/UPDATE job_state SET value = \? WHERE key = 'alerts_at'/.test(sql)) return { run: () => ({ changes: 0 }) };
    return prepare.call(this, sql);
  });
  assert.deepEqual(await alerts.run({ snap, send: async () => true }), { skipped: 'running' });
});

test('the snapshot goes on without the console\'s own numbers when they can\'t be read', async (t) => {
  const master = require('../../src/master');
  const monitoring = require('../../src/monitoring');
  t.mock.method(master, 'list', () => []);
  t.mock.method(master, 'statusAll', async () => []);
  t.mock.method(monitoring, 'accounts', async () => quietAcc);
  t.mock.method(require('../../src/routes/manage'), 'metrics', () => { throw new Error('no metrics'); });
  const s = await alerts.snapshot();
  assert.equal(s.own, null);
  assert.deepEqual(s.acc, quietAcc);
});

test('the accounts are asked alongside the sites, for the databases known before; again only when a site names another', async (t) => {
  const master = require('../../src/master');
  const monitoring = require('../../src/monitoring');
  process.env.TURSO_ORG = 'org';
  t.after(() => { delete process.env.TURSO_ORG; });
  const host = (name) => ({ storage: { host: `${name}-org.turso.io` } });
  const clients = [
    { slug: 'a', last_status: JSON.stringify(host('db-a')) },
    { slug: 'b', last_status: 'not json' }, // unreadable: no database known for it yet
    { slug: 'c' },
  ];
  t.mock.method(master, 'list', () => clients);
  const asked = [];
  let sitesDone = false;
  t.mock.method(monitoring, 'accounts', async ({ databases }) => {
    asked.push({ databases: databases.filter(Boolean), whileSites: !sitesDone });
    return quietAcc;
  });
  // Same databases live as known before: asked once, while the sites were still being asked.
  t.mock.method(master, 'statusAll', async () => { await new Promise((r) => setImmediate(r)); sitesDone = true;
    return [{ online: true, data: host('db-a') }, { online: false, kind: 'timeout' }, { online: false, last: null }]; });
  await alerts.snapshot({ live: true });
  assert.deepEqual(asked, [{ databases: ['db-a'], whileSites: true }]);

  // A site's live status names a database not known before: asked again, for the right ones.
  asked.length = 0; sitesDone = false;
  master.statusAll.mock.mockImplementation(async () => { sitesDone = true;
    return [{ online: true, data: host('db-a') }, { online: true, data: host('db-b') }, { online: false, last: host('db-c') }]; });
  const s = await alerts.snapshot({ live: true });
  assert.deepEqual(asked.map((a) => a.databases), [['db-a'], ['db-a', 'db-b', 'db-c']]);
  assert.equal(s.acc, quietAcc);
});
