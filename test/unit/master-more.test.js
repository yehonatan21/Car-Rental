'use strict';
// The console's connection to client sites (src/master.js), the remaining paths: every way a site can answer, the
// settings it falls back on, and the checks before creating, rebuilding, re-keying or deleting a client.
process.env.APP_MODE = 'master';
const { db } = require('../helpers');
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../../src/config');
const provision = require('../../src/provision');
const master = require('../../src/master');

const json = (status, data) => new Response(data === undefined ? 'not json' : JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const ENV = ['CLIENT_REPO', 'VERCEL_GIT_REPO_OWNER', 'VERCEL_GIT_REPO_SLUG', 'TURSO_API_TOKEN', 'TURSO_ORG', 'VERCEL_TOKEN', 'MASTER_SECRET',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_SECURE', 'TURSO_KEY_WAIT_MS'];
const keys = (over = {}) => Object.assign(process.env, { TURSO_API_TOKEN: 't', TURSO_ORG: 'org', VERCEL_TOKEN: 'v', CLIENT_REPO: 'owner/repo', ...over });

afterEach(() => {
  for (const k of ENV) delete process.env[k];
  config.smtp = null;
  for (const c of master.list()) master.remove(c.slug);
});

test('a fresh console process: MASTER_SECRET first, and a column another instance has just added', (t) => {
  const file = require.resolve('../../src/master');
  const fresh = () => { delete require.cache[file]; return require(file); };
  try {
    process.env.MASTER_SECRET = 'from-env';
    assert.equal(fresh().masterSecret(), 'from-env');
    // The table check says mail_shared_at is missing; meanwhile another instance added it.
    const prepare = db.prepare;
    t.mock.method(db, 'prepare', function lying(sql) {
      const stmt = prepare.call(this, sql);
      if (sql !== 'PRAGMA table_info(master_clients)') return stmt;
      return { ...stmt, all: () => stmt.all().filter((c) => c.name !== 'mail_shared_at') };
    });
    assert.doesNotThrow(fresh);
    // Any other failure stops the start.
    const exec = db.exec;
    t.mock.method(db, 'exec', function failing(sql) {
      if (/ALTER TABLE master_clients/.test(sql)) throw new Error('disk I/O error');
      return exec.call(this, sql);
    });
    assert.throws(fresh, /disk I\/O error/);
  } finally {
    delete require.cache[file]; // the next require gets a clean module; this file keeps using the one it loaded first
  }
});

test('the repository the sites are built from: CLIENT_REPO, else the console\'s own', () => {
  assert.equal(master.clientRepo(), null);
  process.env.VERCEL_GIT_REPO_OWNER = 'me';
  assert.equal(master.clientRepo(), null, 'the owner alone is not enough');
  process.env.VERCEL_GIT_REPO_SLUG = 'car';
  assert.equal(master.clientRepo(), 'me/car');
  process.env.CLIENT_REPO = 'other/repo';
  assert.equal(master.clientRepo(), 'other/repo');
});

test('the client list: unknown slugs and fields', () => {
  assert.equal(master.get(undefined), undefined);
  master.add({ slug: 'kept', name: 'א' });
  assert.equal(master.update('kept', { nonsense: 1 }).name, 'א', 'nothing to change: the client as it is');
  assert.equal(master.normalizeUrl(''), null);
  assert.equal(master.normalizeUrl('   '), null);
});

test('every way a site can answer the management API', async (t) => {
  const client = { slug: 'a', url: 'https://site.example.com' };
  assert.equal((await master.call({ slug: 'a', url: 'http://site.example.com' }, 'GET', '/x').catch((e) => e)).kind, 'unsafe_url');
  const answer = (res) => t.mock.method(globalThis, 'fetch', async () => res());
  const kind = async () => (await master.call(client, 'GET', '/api/manage/status').catch((e) => e));
  answer(() => json(200, undefined));
  assert.equal((await kind()).kind, 'not_app', 'not JSON');
  answer(() => json(502, undefined));
  assert.equal((await kind()).kind, 'down');
  answer(() => json(302, { app: 'car-rental' }));
  assert.equal((await kind()).kind, 'not_app', 'a redirect is never followed');
  answer(() => json(500, { message: 'database locked' }));
  assert.equal((await kind()).message, 'database locked');
  answer(() => json(400, {}));
  assert.equal((await kind()).message, 'האתר החזיר שגיאה 400');
  answer(() => json(200, { app: 'something-else' }));
  const st = await master.statusOf(client);
  assert.equal(st.online, false);
  assert.equal(st.kind, 'not_app');
});

test('the connection pinned to the checked addresses also works over https', async () => {
  const { selfSignedCertificate } = require('../../src/tls');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-pin-'));
  try {
    const pems = await selfSignedCertificate(dir);
    const https = require('node:https');
    const server = https.createServer({ key: pems.key, cert: pems.cert }, (req, res) => res.end(JSON.stringify({ via: req.headers.host })));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const send = master.pinnedFetch([{ address: '127.0.0.1' }], { rejectUnauthorized: false });
      const res = await send(`https://pinned.example:${server.address().port}/x`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /pinned\.example/, 'the name is kept; only the address is fixed');
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('finding a new site\'s address among its project\'s domains: a local one is plain http', async (t) => {
  keys();
  t.mock.method(provision, 'projectDomains', async () => ['localhost:4123', 'site-x.example.com']);
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url) => { seen.push(String(url)); return json(200, { app: 'car-rental' }); });
  master.add({ slug: 'x', name: 'x', vercel_project: 'car-rental-x' });
  assert.equal(await master.discoverUrl(master.get('x')), 'http://localhost:4123');
  assert.match(seen[0], /^http:\/\/localhost:4123\//);
});

test('the console\'s mailbox for new sites, with SMTP_SECURE when set', () => {
  assert.equal(master.sharedMailVars(), null, 'no mailbox here');
  config.smtp = { host: 'smtp.x' };
  Object.assign(process.env, { SMTP_HOST: 'smtp.x', SMTP_USER: 'u', SMTP_PASS: 'p' });
  assert.equal(master.sharedMailVars().SMTP_SECURE, undefined);
  assert.equal(master.sharedMailVars().SMTP_PORT, '587');
  process.env.SMTP_SECURE = 'true';
  assert.equal(master.sharedMailVars().SMTP_SECURE, 'true');
});

test('creating a client: refused without the API keys or a repository, and without shared mail or Google', async (t) => {
  await assert.rejects(master.createClient({ slug: 'n', name: 'n' }), /חסרים מפתחות API/);
  keys({ CLIENT_REPO: undefined });
  delete process.env.CLIENT_REPO;
  await assert.rejects(master.createClient({ slug: 'n', name: 'n' }), /CLIENT_REPO/);
  keys();
  t.mock.method(provision, 'createDatabase', async () => ({ name: 'car-rental-n', url: 'libsql://n', token: 'tok' }));
  const deployment = t.mock.method(provision, 'createDeployment', async (o, env, vars) => ({ project: 'car-rental-n', projectId: 'prj_n', vars }));
  const r = await master.createClient({ slug: 'n', name: 'חדש', managerEmail: 'm@x.test' }, null);
  assert.equal(r.client.slug, 'n');
  assert.equal(r.googleRelay, null);
  const vars = deployment.mock.calls[0].arguments[2];
  assert.equal(vars.SMTP_HOST, undefined, 'no shared mailbox asked for');
  assert.equal(vars.GOOGLE_CLIENT_ID, undefined);
});

test('a client\'s Vercel project: none set, no key, or not found', async (t) => {
  master.add({ slug: 'p', name: 'p' });
  await assert.rejects(master.redeploy(master.get('p')), /לא הוגדר פרויקט Vercel/);
  master.update('p', { vercel_project: 'car-rental-p' });
  await assert.rejects(master.redeploy(master.get('p')), /חסר מפתח API של Vercel/);
  keys();
  t.mock.method(provision, 'getProject', async () => null);
  await assert.rejects(master.redeploy(master.get('p')), /הפרויקט car-rental-p לא נמצא/);
});

test('a new database key: the database\'s name, the keys, and the name saved once known', async (t) => {
  master.add({ slug: 'k', name: 'k', vercel_project: 'car-rental-k' });
  await assert.rejects(master.rotateDatabaseKey(master.get('k'), 'unknown-host'), /מה שם מסד הנתונים/);
  process.env.TURSO_ORG = 'org'; // the name can now be read from the address, but there is no API token
  await assert.rejects(master.rotateDatabaseKey(master.get('k'), 'car-rental-k-org.aws.turso.io'), /חסרים מפתחות API/);
  keys({ TURSO_KEY_WAIT_MS: '1' });
  t.mock.method(provision, 'getProject', async () => ({ id: 'prj_k', name: 'car-rental-k' }));
  const rotate = t.mock.method(provision, 'rotateDatabaseKey', async () => 'new-key');
  t.mock.method(provision, 'setEnv', async () => {});
  t.mock.method(provision, 'deploy', async () => ({ id: 'dpl' }));
  await master.rotateDatabaseKey(master.get('k'), 'car-rental-k-org.aws.turso.io');
  assert.equal(rotate.mock.calls[0].arguments[0], 'car-rental-k');
  assert.equal(rotate.mock.calls[0].arguments[3].waitMs, 1);
  assert.equal(master.get('k').turso_db, 'car-rental-k', 'remembered for next time');
  await master.rotateDatabaseKey(master.get('k'), null);
  assert.equal(rotate.mock.calls[1].arguments[3].waitMs, 1);
});

test('deleting a client with its resources: refused without the key each one needs', async (t) => {
  master.add({ slug: 'd1', name: 'd1', vercel_project_id: 'prj_d1' });
  await assert.rejects(master.deleteClient(master.get('d1'), { resources: true }), /מפתח API של Vercel למחיקת/);
  master.add({ slug: 'd2', name: 'd2', turso_db: 'db-d2' });
  await assert.rejects(master.deleteClient(master.get('d2'), { resources: true }), /מפתח API של Turso למחיקת/);
  keys();
  const delProject = t.mock.method(provision, 'deleteProject', async () => {});
  await master.deleteClient(master.get('d1'), { resources: true });
  assert.equal(delProject.mock.calls[0].arguments[0], 'prj_d1', 'by id when there is one');
  assert.equal(master.get('d1'), undefined);
  master.add({ slug: 'd3', name: 'd3' });
  await master.deleteClient(master.get('d3'), { resources: true });
  assert.equal(master.get('d3'), undefined, 'nothing at the services: just removed from the list');
});

test('checking the connections without any key', async () => {
  assert.deepEqual(await master.checkConnections(), { turso: { ok: false, detail: 'לא הוגדר' }, vercel: { ok: false, detail: 'לא הוגדר' } });
});

test('the remaining paths: plain http pinning, the mailbox shared on its own, a full new client, deleting by project name', async (t) => {
  const http = require('node:http');
  const server = http.createServer((req, res) => res.end('ok'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await master.pinnedFetch([{ address: '127.0.0.1', family: 4 }])(`http://pinned.local:${server.address().port}/`);
    assert.equal(await res.text(), 'ok');
  } finally {
    server.close();
  }

  // A site without mail: the console's mailbox is shared only with a key, a project, and not again within the hour.
  const quiet = () => json(200, { app: 'car-rental', mail: { configured: false } });
  t.mock.method(globalThis, 'fetch', async () => quiet());
  config.smtp = { host: 'smtp.x' };
  master.add({ slug: 'm1', name: 'm1', url: 'https://m1.example.com', vercel_project_id: 'prj_m1' });
  assert.equal((await master.statusOf(master.get('m1'))).mailShared, false, 'no Vercel key');
  keys();
  master.update('m1', { mail_shared_at: require('../../src/time').stamp() });
  assert.equal((await master.statusOf(master.get('m1'))).mailShared, false, 'tried in the last hour');

  // A new client with the shared mailbox and Google sign-in through the console itself.
  config.google.clientId = 'gid';
  config.google.clientSecret = 'gsecret';
  try {
    t.mock.method(provision, 'createDatabase', async () => ({ name: 'car-rental-g', url: 'libsql://g', token: 'tok' }));
    const dep = t.mock.method(provision, 'createDeployment', async () => ({ project: 'car-rental-g', projectId: 'prj_g' }));
    t.mock.method(provision, 'projectDomains', async () => []);
    Object.assign(process.env, { SMTP_HOST: 'smtp.x', SMTP_USER: 'u', SMTP_PASS: 'p' });
    const r = await master.createClient({ slug: 'g', name: 'ג', sharedMail: true, sharedGoogle: true }, null);
    const vars = dep.mock.calls[0].arguments[2];
    assert.equal(vars.SMTP_HOST, 'smtp.x');
    assert.equal(vars.GOOGLE_CLIENT_ID, 'gid');
    assert.equal(r.googleRelay, null, 'the console is the Google site itself: nothing else to allow');
  } finally {
    config.google.clientId = null;
    config.google.clientSecret = null;
  }

  const del = t.mock.method(provision, 'deleteProject', async () => {});
  master.add({ slug: 'byname', name: 'n', vercel_project: 'car-rental-byname' });
  await master.deleteClient(master.get('byname'), { resources: true });
  assert.equal(del.mock.calls[0].arguments[0], 'car-rental-byname');

  // A key rotation with the default wait between tries.
  master.add({ slug: 'w', name: 'w', vercel_project: 'car-rental-w', turso_db: 'db-w' });
  t.mock.method(provision, 'getProject', async () => ({ id: 'prj_w', name: 'car-rental-w' }));
  const rotate = t.mock.method(provision, 'rotateDatabaseKey', async () => 'k');
  t.mock.method(provision, 'setEnv', async () => {});
  t.mock.method(provision, 'deploy', async () => ({}));
  await master.rotateDatabaseKey(master.get('w'));
  assert.equal(rotate.mock.calls[0].arguments[3].waitMs, 15000);
});
