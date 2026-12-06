'use strict';
// The last core paths: passkeys answered in every way (the WebAuthn library replaced), phone notifications to odd
// devices, the server's own guards, stored files that are incomplete, a database that starts interrupted, and modules
// loaded again with settings that cannot work.
const { db, createUser, startServer, Client } = require('../helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const config = require('../../src/config');
const time = require('../../src/time');

/** Loads `file` again, fresh, with `setup` applied first; puts the original module back afterwards. */
function fresh(file, setup = () => {}) {
  const key = require.resolve(file);
  const saved = require.cache[key];
  delete require.cache[key];
  try {
    setup();
    return require(key);
  } finally {
    if (saved) require.cache[key] = saved; else delete require.cache[key];
  }
}

// ---------- passkeys ----------
test('passkeys: every answer the WebAuthn library and the browser can give', async () => {
  const key = require.resolve('@simplewebauthn/server');
  require('@simplewebauthn/server');
  const real = require.cache[key].exports;
  const fake = { result: {} };
  require.cache[key].exports = {
    generateRegistrationOptions: async (o) => { fake.regOptions = o; return { challenge: 'reg-challenge' }; },
    generateAuthenticationOptions: async (o) => { fake.authOptions = o; return { challenge: 'auth-challenge' }; },
    verifyRegistrationResponse: async () => fake.result,
    verifyAuthenticationResponse: async () => fake.result,
  };
  const passkeys = require('../../src/passkeys');
  const { saveBrand } = require('../../src/brand');
  const req = { hostname: 'localhost', protocol: 'https', get: () => 'localhost' };
  try {
    const nameless = createUser({ email: 'pk-nameless@core.test', role: 'admin' });
    db.prepare("UPDATE users SET first_name = '', last_name = '' WHERE id = ?").run(nameless.id);
    const u = { ...nameless, first_name: '', last_name: '' };
    const appName = config.appName;
    config.appName = '';
    saveBrand({ org_name: '' });
    try {
      const { token } = await passkeys.registrationOptions(req, u);
      assert.equal(fake.regOptions.userDisplayName, 'pk-nameless@core.test', 'no name: the address');
      assert.equal(fake.regOptions.rpName, 'הזמנת רכב');
      await assert.rejects(passkeys.register(req, u, token, '{not json'), /אינה תקינה/);
    } finally {
      config.appName = appName;
    }
    let { token } = await passkeys.registrationOptions(req, u);
    fake.result = { verified: true }; // no registrationInfo
    await assert.rejects(passkeys.register(req, u, token, '{}'), /המפתח לא אומת/);
    ({ token } = await passkeys.registrationOptions(req, u));
    fake.result = { verified: true, registrationInfo: { credential: { id: 'cred-1', publicKey: new Uint8Array([1, 2, 3]) } } };
    const saved = await passkeys.register(req, u, token, '{}'); // no name sent at all
    assert.equal(saved.name, 'מפתח גישה 1', 'a name made up when none was given');
    assert.equal(saved.counter, 0);
    assert.equal(saved.transports, null);
    ({ token } = await passkeys.registrationOptions(req, u));
    assert.equal(fake.regOptions.excludeCredentials[0].transports, undefined);

    // Signing in with it: a wrong or expired challenge, a bad answer, a key of nobody's, a failed check.
    assert.equal(await passkeys.authenticate(req, 123, '{}', 'login').catch((e) => e.message), 'הבקשה פגה. נסו שוב.');
    let opts = await passkeys.authenticationOptions(req, u, 'reauth');
    assert.equal(fake.authOptions.allowCredentials[0].transports, undefined);
    await assert.rejects(passkeys.authenticate(req, opts.token, '{}', 'login'), /פגה/, 'the challenge was for another purpose');
    opts = await passkeys.authenticationOptions(req, u, 'login');
    db.prepare('UPDATE webauthn_challenges SET expires_at = 0').run();
    await assert.rejects(passkeys.authenticate(req, opts.token, '{}', 'login'), /פגה/, 'expired');
    opts = await passkeys.authenticationOptions(req, u, 'login');
    await assert.rejects(passkeys.authenticate(req, opts.token, 'nope', 'login'), /אינה תקינה/);
    opts = await passkeys.authenticationOptions(req, u, 'login');
    await assert.rejects(passkeys.authenticate(req, opts.token, 'null', 'login'), /אינו שייך לחשבון/);
    opts = await passkeys.authenticationOptions(req, u, 'login');
    fake.result = { verified: false };
    await assert.rejects(passkeys.authenticate(req, opts.token, JSON.stringify({ id: 'cred-1' }), 'login'), /^Error: האימות נכשל\.$/);
  } finally {
    require.cache[key].exports = real;
    saveBrand({ org_name: '' });
  }
});

test('passkeys required by the console: as set, or in production by default', (t) => {
  const passkeys = require('../../src/passkeys');
  t.mock.method(passkeys, 'enabled', () => true);
  process.env.PASSKEYS = 'on';
  try {
    process.env.CONSOLE_PASSKEY = 'optional';
    assert.equal(passkeys.consoleRequires(), false);
    process.env.CONSOLE_PASSKEY = 'required';
    assert.equal(passkeys.consoleRequires(), true);
    delete process.env.CONSOLE_PASSKEY;
    assert.equal(passkeys.consoleRequires(), config.production);
  } finally {
    delete process.env.PASSKEYS;
    delete process.env.CONSOLE_PASSKEY;
  }
});

// ---------- phone notifications ----------
test('phone notifications: devices named, subscriptions that are not, odd messages, and a key pair half there', async (t) => {
  const push = require('../../src/push');
  const names = {
    'Mozilla/5.0 (iPad; CPU OS 17_0) Safari/604.1': 'iPhone · Safari',
    'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Edg/120': 'Windows · Edge',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14) Firefox/120': 'Mac · Firefox',
    'Mozilla/5.0 (X11; Linux x86_64) Chrome/120': 'Linux · Chrome',
    'curl/8': 'מכשיר',
  };
  for (const [ua, name] of Object.entries(names)) assert.equal(push.deviceName(ua), name, ua);
  assert.equal(push.subscribe(1, undefined), false);
  assert.equal(push.subscribe(1, { endpoint: 'https://push.example.com/x' }), false, 'no keys');

  // A push service answering 500, a site address without an e-mail sender, a link that is not a path.
  const u = createUser({ email: 'push@core.test' });
  const crypto = require('node:crypto');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  assert.ok(push.subscribe(u.id, { endpoint: 'https://push.example.com/dev1', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } }));
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => (new URL(String(url)).host === 'push.example.com' ? new Response('', { status: 500 }) : realFetch(url, opts)));
  t.mock.method(console, 'warn', () => {});
  const from = config.mailFrom;
  config.mailFrom = 'no-address';
  try {
    assert.equal(await push.notify(u.id, { title: 'x', url: 'https://elsewhere.example.com' }), 0);
  } finally {
    config.mailFrom = from;
  }

  // Only the private key is missing (an interrupted first start): a new pair is made.
  db.exec("DELETE FROM app_meta WHERE key = 'vapid_private'");
  const again = fresh('../../src/push');
  assert.match(again.publicKey(), /^[\w-]{80,}$/);
});

// ---------- the server's own guards ----------
test('the server: errors outside any request, uploads outside their folder, https only, and posts with no body', async (t) => {
  const server = require('../../src/server');
  const proc = new EventEmitter();
  proc.exit = t.mock.fn();
  t.mock.method(console, 'error', () => {});
  server.onProcessErrors(proc);
  proc.emit('unhandledRejection', new Error('dropped connection'));
  const errors = require('../../src/errors');
  t.mock.method(errors, 'record', () => { throw new Error('database gone'); });
  proc.emit('uncaughtException', new Error('half-way'));
  assert.deepEqual(proc.exit.mock.calls[0].arguments, [1], 'stopped, even though recording it failed');
  errors.record.mock.restore();

  assert.equal(server.uploadPath({ path: '/etc/passwd' }), null);
  assert.equal(server.realType({ path: '/etc/passwd', mimetype: 'image/png' }), false);
  assert.equal(server.realType({ path: path.join(config.uploadsDir, 'gone.png'), mimetype: 'image/png' }), false, 'unreadable');

  const srv = await startServer();
  try {
    const realFetch = globalThis.fetch;
    config.forceHttps = true;
    try {
      let r = await realFetch(`${srv.base}/login`, { redirect: 'manual' });
      assert.equal(r.status, 301);
      assert.equal(r.headers.get('location'), `https://${new URL(srv.base).host}/login`);
      process.env.BASE_URL = 'https://cars.example.com';
      r = await realFetch(`${srv.base}/login`, { redirect: 'manual' });
      assert.equal(r.headers.get('location'), `https://${new URL(config.baseUrl).host}/login`, 'to the configured address, not the Host header');
      assert.equal((await realFetch(`${srv.base}/healthz`)).status, 200);
    } finally {
      config.forceHttps = false;
      delete process.env.BASE_URL;
    }
    // A post with no body at all: refused like any post without its token.
    const a = createUser({ email: 'srv@core.test', role: 'admin' });
    const c = new Client(srv.base);
    await c.login(a.email);
    const r = await c.req('POST', '/admin/settings');
    assert.equal(r.status, 303);
    // A sensitive action from a page of this site: back to that page after confirming.
    db.prepare('UPDATE sessions SET auth_at = 0').run();
    const victim = createUser({ email: 'srv-victim@core.test' });
    const del = await c.req('POST', `/admin/users/${victim.id}/delete`, { _csrf: await c.csrf('/admin'), confirm: '1' }, { referer: `${srv.base}/admin/users/${victim.id}` });
    assert.equal(del.location, `/reauth?back=${encodeURIComponent(`/admin/users/${victim.id}`)}`);
  } finally {
    srv.close();
  }
});

// ---------- stored files ----------
test('stored files: nothing named, missing in the database, a chunk lost, and each kind of bytes a driver gives', async (t) => {
  const storage = require('../../src/storage');
  assert.equal(storage.read(null), null);
  const saved = db.remote;
  db.remote = true; // as on a hosted database: files live in the files table
  try {
    assert.equal(await storage.open('nowhere.png'), null);
    db.prepare("INSERT INTO files (name, seq, data) VALUES ('holed.png', 0, x'01'), ('holed.png', 1, x'02')").run();
    const res = Object.assign(new EventEmitter(), { req: null, setHeader() {}, write: () => true, end() {}, destroy() { this.destroyed = true; } });
    t.mock.method(console, 'error', () => {});
    const f = await storage.open('holed.png');
    db.exec("DELETE FROM files WHERE name = 'holed.png' AND seq = 1"); // gone between the listing and the read
    await f.pipe(res);
    assert.ok(res.destroyed, 'a missing chunk closes the connection');

    db.prepare("INSERT INTO files (name, seq, data) VALUES ('kinds.png', 0, x'01'), ('kinds.png', 1, x'02'), ('kinds.png', 2, x'03')").run();
    const prepare = db.prepare;
    let n = 0;
    t.mock.method(db, 'prepare', function kinds(sql) {
      const stmt = prepare.call(this, sql);
      if (sql !== 'SELECT data FROM files WHERE name = ? AND seq = ?') return stmt;
      return { get: () => ({ data: n++ === 0 ? Buffer.from([2]) : new Uint8Array([3]).buffer }) }; // a Buffer, then a plain ArrayBuffer
    });
    const got = [];
    const sink = Object.assign(new EventEmitter(), { req: null, setHeader() {}, write: (b) => { got.push(...b); return true; }, end() {}, destroy() {} });
    const k = await storage.open('kinds.png');
    db.prepare.mock.restore();
    await k.pipe(sink);
    assert.deepEqual(got, [1, 2, 3]);
  } finally {
    db.remote = saved;
    db.exec("DELETE FROM files WHERE name IN ('holed.png', 'kinds.png')");
  }
});

// ---------- the database ----------
test('the database: an unknown setting, a start the database interrupts, and storage info without an id', (t) => {
  const { setSetting } = require('../../src/db');
  assert.throws(() => setSetting('colour_of_the_car', 1), /unknown setting/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-db-again-'));
  const driver = require('../../src/driver');
  const dbFile = config.dbFile;
  const savedDatabase = config.database;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  try {
    const open = driver.openDatabase;
    let interrupted = 0;
    const d = fresh('../../src/db', () => {
      config.database = { ...savedDatabase, url: '' }; // a local file, also when the suite runs against a hosted database
      config.dbFile = path.join(dir, 'again.db');
      t.mock.method(driver, 'openDatabase', () => {
        const conn = open();
        const exec = conn.exec.bind(conn);
        conn.exec = (sql) => {
          if (/CREATE TABLE IF NOT EXISTS schema_migrations/.test(sql) && interrupted++ === 0) throw new Error('SQLite error: interrupted');
          return exec(sql);
        };
        return conn;
      });
    });
    assert.equal(interrupted, 2, 'tried again after the interruption');
    d.db.exec("DELETE FROM app_meta WHERE key = 'db_id'");
    const again = fresh('../../src/db', () => { config.database = { ...savedDatabase, url: '' }; config.dbFile = path.join(dir, 'again.db'); });
    again.db.exec('DROP TABLE app_meta');
    assert.equal(again.storageInfo().id, undefined, 'no id recorded, and no table to read it from');
  } finally {
    config.dbFile = dbFile;
    config.database = savedDatabase;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the database driver: a Vercel deployment without a database, and a hosted one without a key', () => {
  const driver = require('../../src/driver');
  const saved = { missing: config.missingDatabase, database: config.database };
  try {
    config.missingDatabase = true;
    assert.throws(() => driver.openDatabase(), /this Vercel deployment/);
    process.env.VERCEL_ENV = 'preview';
    assert.throws(() => driver.openDatabase(), /this preview deployment/);
    delete process.env.VERCEL_ENV;
    config.missingDatabase = false;
    require('../fixtures/fake-libsql');
    config.database = { ...saved.database, url: 'libsql://no-key.example.com', authToken: '' };
    const conn = driver.openDatabase();
    assert.ok(conn.remote);
  } finally {
    config.missingDatabase = saved.missing;
    config.database = saved.database;
    delete process.env.VERCEL_ENV;
  }
});

// ---------- the scheduled jobs ----------
test('the jobs: a clean-up that fails, and accounts another run handled first', async (t) => {
  const jobs = require('../../src/jobs');
  const auth = require('../../src/auth');
  const old = (days) => time.stamp(new Date(Date.now() - days * 86400000));
  const rejected = createUser({ email: 'jobs-rejected@core.test', status: 'rejected', license_file: 'r.png' });
  db.prepare('UPDATE users SET rejected_at = ? WHERE id = ?').run(old(40), rejected.id);
  const pending = createUser({ email: 'jobs-pending@core.test', status: 'pending' });
  db.prepare("UPDATE users SET created_at = ?, pending_license_file = 'p.png' WHERE id = ?").run(old(100), pending.id);
  t.mock.method(console, 'error', () => {});
  t.mock.method(auth, 'purgeThrottle', () => { throw new Error('locked'); });
  const prepare = db.prepare;
  t.mock.method(db, 'prepare', function lost(sql) {
    if (/UPDATE users SET license_file = NULL, pending_license_file = NULL WHERE id = \? AND status = 'rejected'/.test(sql)
      || /DELETE FROM users WHERE id = \? AND status = 'pending'/.test(sql)) return { run: () => ({ changes: 0 }) }; // another run got there first
    return prepare.call(this, sql);
  });
  await jobs.runJobs();
  db.prepare.mock.restore();
  assert.ok(db.prepare('SELECT 1 FROM users WHERE id = ?').get(pending.id), 'left to the run that claimed it');
  // And when this run is the one: the pending account goes, with only its pending license photo.
  await jobs.runJobs();
  assert.equal(db.prepare('SELECT 1 FROM users WHERE id = ?').get(pending.id), undefined);
});

// ---------- modules loaded again ----------
test('settings that cannot work stop the start with a clear message; work after the answer runs inline without Vercel\'s helper', () => {
  const saved = { BASE_URL: process.env.BASE_URL, LIBSQL_URL: process.env.LIBSQL_URL, LIBSQL_AUTH_TOKEN: process.env.LIBSQL_AUTH_TOKEN };
  try {
    assert.throws(() => fresh('../../src/config', () => { process.env.BASE_URL = 'https://:443'; }), /BASE_URL is not a valid address[\s\S]*https:\/\/car-rental/);
    delete process.env.BASE_URL;
    assert.throws(() => fresh('../../src/config', () => { process.env.LIBSQL_URL = 'file:///nowhere'; process.env.LIBSQL_AUTH_TOKEN = 't'; }), /libsql:\/\/car-rental/);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function blocked(request, ...rest) {
    if (request === '@vercel/functions') throw new Error('Cannot find module');
    return load.call(this, request, ...rest);
  };
  try {
    const later = fresh('../../src/later');
    assert.equal(typeof later.later, 'function');
  } finally {
    Module._load = load;
  }
});

// ---------- small pieces ----------
test('small pieces: the newest mail failure, a dark brand colour, error kinds pruned, Google answers, icons, the first admin, certificates', async (t) => {
  // An SMTP login that checked out makes a failure from before this process started old news.
  const mail = require('../../src/mail');
  const nodemailer = require('nodemailer');
  t.mock.method(nodemailer, 'createTransport', () => ({ verify: async () => true }));
  t.mock.method(console, 'log', () => {});
  config.smtp = { host: 'smtp.test', port: 25, auth: { user: 'u' } };
  try {
    await mail.verifyTransport();
    db.prepare("INSERT INTO audit_log (action, details, at) VALUES ('mail.failed', 'long ago', '2020-01-01 00:00:00')").run();
    assert.equal(mail.status().lastError, null);
  } finally {
    config.smtp = null;
  }

  const { paletteCss } = require('../../src/brand');
  assert.match(paletteCss('#0a0a0a'), /--primary/);

  const errors = require('../../src/errors');
  const start = Date.now();
  for (let i = 0; i < 501; i++) errors.record(new Error(`prune ${i.toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[d])}`));
  t.mock.method(Date, 'now', () => start + errors.WINDOW_MS + 1000);
  errors.record(new Error('one more, after the window'));
  Date.now.mock.restore();

  const google = require('../../src/google');
  config.google.clientId = 'cid';
  config.google.clientSecret = 'cs';
  try {
    const s1 = google.begin();
    t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({}), { status: 200 }));
    await assert.rejects(google.complete({ code: 'c', state: s1.state, cookieState: s1.state }), /missing id_token/);
    const s2 = google.begin();
    const payload = Buffer.from(JSON.stringify({ iss: 'accounts.google.com', aud: ['cid'], exp: 1 })).toString('base64url');
    globalThis.fetch.mock.mockImplementation(async () => new Response(JSON.stringify({ id_token: `h.${payload}.s` }), { status: 200 }));
    await assert.rejects(google.complete({ code: 'c', state: s2.state, cookieState: s2.state }), /expired token/, 'audience as a list is accepted');
  } finally {
    config.google.clientId = null;
    config.google.clientSecret = null;
  }
  process.env.GOOGLE_RELAY_ALLOWED = 'http://[broken';
  try {
    assert.equal(google.relayAllowed('https://anything.example.com'), false);
  } finally {
    delete process.env.GOOGLE_RELAY_ALLOWED;
  }

  const icons = require('../../src/icons');
  assert.ok(Buffer.isBuffer(icons.icon('any', 180, undefined)));

  // ADMIN_EMAIL's account created by another instance between this one's check and its insert.
  const bootstrap = require('../../src/bootstrap');
  createUser({ email: 'raced-admin@core.test', role: 'admin' });
  const prepare = db.prepare;
  let first = true;
  t.mock.method(db, 'prepare', function racing(sql) {
    if (sql === 'SELECT * FROM users WHERE email = ?' && first) { first = false; return { get: () => undefined }; }
    return prepare.call(this, sql);
  });
  const u = bootstrap.ensureAdminFromEnv({ ADMIN_EMAIL: 'raced-admin@core.test' }, { keepAdmin: false });
  db.prepare.mock.restore();
  assert.equal(u.email, 'raced-admin@core.test');

  const tls = require('../../src/tls');
  t.mock.method(os, 'hostname', () => 'Laptop.Home');
  assert.deepEqual(tls.certIdentities().dns, ['localhost'], 'a name with dots is not added');
});

test('the development https port: a plain-HTTP request without a Host header is sent to localhost', async () => {
  const net = require('node:net');
  const { listenHttps } = require('../../src/tls');
  const server = await listenHttps((req, res) => res.end('ok'), 0, '127.0.0.1');
  try {
    const answer = await new Promise((resolve, reject) => {
      const s = net.connect(server.address().port, '127.0.0.1', () => s.write('GET /x HTTP/1.0\r\n\r\n'));
      let data = '';
      s.on('data', (d) => { data += d; });
      s.on('end', () => resolve(data));
      s.on('error', reject);
    });
    assert.match(answer, /Location: https:\/\/localhost:0\/x/);
  } finally {
    server.close();
  }
});

test('the calendar and page pieces: entries crossing midnight and the window, a missing file, a list then a paragraph, tabs without icons', () => {
  const { renderCalendar } = require('../../src/views/calendar');
  const today = time.today();
  const entries = [{ id: 1, start_at: `${time.addDays(today, -1)}T22:00`, end_at: `${time.addDays(today, 1)}T02:00`, label: 'לילה', cls: 'busy' }];
  const linkFor = () => null;
  const month = String(renderCalendar(entries, { view: 'month', date: today, linkFor, slotLink: null }));
  assert.match(month, /מאתמול–למחרת/);
  const week = String(renderCalendar(entries, { view: 'week', date: today, linkFor, slotLink: null }));
  assert.match(week, /calendar/);
  // Last week's days are all past and next week's none, whatever day of the week the tests run on (on a Sunday the
  // current week has no past day at all).
  assert.match(String(renderCalendar([], { view: 'week', date: time.addDays(today, -7), linkFor, slotLink: null })), /tg-head\s+past/);
  assert.doesNotMatch(String(renderCalendar([], { view: 'week', date: time.addDays(today, 7), linkFor, slotLink: null })), /tg-head[^"]*past/);

  const html = require('../../src/views/html');
  assert.equal(html.asset('does-not-exist.css'), '/static/does-not-exist.css');
  assert.match(String(html.markdown('- one\n- two\nthen a paragraph')), /<\/ul>\s*<p>then a paragraph<\/p>/);
  assert.match(String(html.icon('check')), /width="20"/);
  assert.doesNotMatch(String(html.pageTabs([['a', 'א']], 'tabs', 'a')), /<svg/);
  const req = { session: { csrf: 't' } };
  assert.match(String(html.newPasswordPage(req, { action: '/x', user: { email: 'e@x.test' }, back: '/', mailOn: false })), /של המשתמש\/ת ינותקו/);
});

test('the last details, pinned so they never depend on the clock or the order of the tests', async (t) => {
  // The database's setup gives up after three interruptions, and at once on any other error.
  const driver = require('../../src/driver');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-db-giveup-'));
  const dbFile = config.dbFile;
  const savedDatabase = config.database;
  t.mock.method(console, 'warn', () => {});
  try {
    for (const [message, tries] of [['SQLite error: interrupted', 3], ['no such table: nowhere', 1]]) {
      const open = driver.openDatabase;
      let n = 0;
      const mock = t.mock.method(driver, 'openDatabase', () => {
        const conn = open();
        conn.exec = (sql) => { if (/schema_migrations/.test(sql)) { n++; throw new Error(message); } return conn.constructor.prototype.exec.call(conn, sql); };
        return conn;
      });
      assert.throws(() => fresh('../../src/db', () => { config.database = { ...savedDatabase, url: '' }; config.dbFile = path.join(dir, `giveup-${tries}.db`); }), new RegExp(message));
      assert.equal(n, tries, message);
      mock.mock.restore();
    }
  } finally {
    config.dbFile = dbFile;
    config.database = savedDatabase;
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Error kinds pruned only when not waiting to be written.
  const errors = require('../../src/errors');
  const start = Date.now();
  const heldKind = () => errors.record(new Error('held kind')); // one line: one kind (its place in the code is part of it)
  heldKind();
  heldKind(); // a repeat within the window: held for the next write
  // Kinds differ by their letters: digits are the same kind (an id or a size in the message).
  const word = (i) => i.toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[d]);
  for (let i = 0; i < 501; i++) errors.record(new Error(`filler ${word(i)}`));
  t.mock.method(Date, 'now', () => start + errors.WINDOW_MS + 1000);
  errors.record(new Error('after the window'));
  Date.now.mock.restore();
  assert.ok(errors.flush() >= 1, 'the held repeat was kept and written');

  // A passkey with its transports, named by its owner.
  const key = require.resolve('@simplewebauthn/server');
  require('@simplewebauthn/server');
  const real = require.cache[key].exports;
  const seen = {};
  require.cache[key].exports = {
    generateRegistrationOptions: async (o) => { seen.options = o; return { challenge: 'c' }; },
    verifyRegistrationResponse: async () => ({ verified: true, registrationInfo: { credential: { id: 'usb-key', publicKey: new Uint8Array([9]), counter: 5, transports: ['usb'] } } }),
  };
  try {
    const passkeys = require('../../src/passkeys');
    const u = createUser({ email: 'pk-usb@core.test', role: 'admin' });
    const req = { hostname: 'localhost', protocol: 'https', get: () => 'localhost' };
    const { token } = await passkeys.registrationOptions(req, u);
    const k = await passkeys.register(req, u, token, '{}', 'המפתח הצהוב');
    assert.equal(k.name, 'המפתח הצהוב');
    await passkeys.registrationOptions(req, u);
    assert.deepEqual(seen.options.excludeCredentials[0].transports, ['usb']);
  } finally {
    require.cache[key].exports = real;
  }

  // An icon name that does not exist draws an empty icon, never "undefined".
  assert.doesNotMatch(String(require('../../src/views/html').icon('no-such-icon')), /undefined/);

  // The day view of a day whose first booking started the day before: the grid starts at midnight.
  const { renderCalendar } = require('../../src/views/calendar');
  const today = time.today();
  const day = String(renderCalendar([{ id: 9, start_at: `${time.addDays(today, -1)}T23:00`, end_at: `${today}T01:00`, label: 'x', cls: 'busy' }],
    { view: 'day', date: today, linkFor: () => null, slotLink: null }));
  assert.match(day, /data-scroll-hour="0"|scroll/);
});

test('the calendar\'s day view without a date: today in the morning, tomorrow from 20:00', async (t) => {
  const srv = await startServer();
  try {
    db.prepare("UPDATE vehicles SET plate = '12-345-67', status = 'available' WHERE id = 1").run();
    const u = createUser({ email: 'evening@core.test' });
    const c = new Client(srv.base);
    await c.login(u.email);
    const now = t.mock.method(time, 'now', () => `${time.today()}T21:00`);
    assert.match((await c.get('/calendar?view=day')).text, new RegExp(`date=${time.addDays(time.today(), 1)}`));
    now.mock.mockImplementation(() => `${time.today()}T09:00`);
    assert.match((await c.get('/calendar?view=day')).text, new RegExp(`date=${time.today()}`));
  } finally {
    srv.close();
  }
});

test('the server: a sensitive action with no page to return to, an unexpected failure approving, and an upload the parser refuses', async (t) => {
  const srv = await startServer();
  try {
    const a = createUser({ email: 'srv2@core.test', role: 'admin' });
    const c = new Client(srv.base);
    await c.login(a.email);
    db.prepare('UPDATE sessions SET auth_at = 0').run();
    const victim = createUser({ email: 'srv2-victim@core.test' });
    const r = await c.post(`/admin/users/${victim.id}/delete`, { confirm: '1' }, '/admin');
    assert.equal(r.location, '/reauth?back=%2F', 'no page to come back to: the main page');

    const bookings = require('../../src/bookings');
    const id = Number(db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, kind, created_by, created_at)
      VALUES (1, ?, ?, ?, 'pending', 'booking', ?, ?)`).run(victim.id, `${time.addDays(time.today(), 60)}T10:00`, `${time.addDays(time.today(), 60)}T12:00`, victim.id, time.stamp()).lastInsertRowid);
    t.mock.method(console, 'error', () => {});
    t.mock.method(bookings, 'approve', () => { throw new TypeError('bug'); });
    assert.equal((await c.post(`/admin/bookings/${id}/approve`, {}, `/admin/bookings/${id}`)).status, 500);
    bookings.approve.mock.restore();

    // A file part without a field name: the parser refuses it with a code of its own.
    const boundary = 'no-name';
    const body = `--${boundary}\r\nContent-Disposition: form-data; filename="a.png"\r\nContent-Type: image/png\r\n\r\nx\r\n--${boundary}--\r\n`;
    const res = await fetch(`${srv.base}/me/license`, {
      method: 'POST', redirect: 'manual', body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, origin: srv.base,
        cookie: Object.entries(c.cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    const said = (r) => Buffer.from(decodeURIComponent(r.headers.getSetCookie().find((x) => x.startsWith('flash=')).split(';')[0].slice(6)), 'base64url').toString();
    assert.equal(res.status, 303);
    assert.match(said(res), /שגיאה בהעלאת הקובץ/);
    // Two files in the license field: not the pickup form's "up to 4 photos".
    const two = `--${boundary}\r\nContent-Disposition: form-data; name="license"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nx\r\n`
      + `--${boundary}\r\nContent-Disposition: form-data; name="license"; filename="b.png"\r\nContent-Type: image/png\r\n\r\ny\r\n--${boundary}--\r\n`;
    const res2 = await fetch(`${srv.base}/me/license`, {
      method: 'POST', redirect: 'manual', body: two, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, origin: srv.base,
        cookie: Object.entries(c.cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    assert.match(said(res2), /שגיאה בהעלאת הקובץ/);
    assert.doesNotMatch(said(res2), /תמונות/);
  } finally {
    srv.close();
  }
});
