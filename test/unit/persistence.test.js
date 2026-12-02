'use strict';
// Data survives restarts/redeploys, in both storage modes (local file, or hosted libSQL when run with SQLD_BIN).
const { db, createUser, dataDir, startServer, putStoredFile, storedFile } = require('../helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { normalize, cleanRow } = require('../../src/driver');
const storage = require('../../src/storage');
const time = require('../../src/time');

const root = path.join(__dirname, '..', '..');

/** Runs code in a brand-new Node process using the same storage (what a redeploy/restart does); its last output line. */
function inNewProcess(code) {
  return execFileSync(process.execPath, ['--no-warnings', '-e', code], {
    cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, TZ: 'Asia/Jerusalem', DATA_DIR: dataDir, TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL || '' },
  }).trim().split('\n').pop(); // earlier lines are startup logs such as "[db] hosted database …"
}

test('users, bookings and license files written now are there after a restart', () => {
  const u = createUser({ email: 'persist@test.org', first_name: 'קבועה', license_file: 'persist.png' });
  putStoredFile('persist.png', 'LICENSE-BYTES');
  db.prepare(`INSERT INTO bookings (vehicle_id, user_id, start_at, end_at, status, created_at) VALUES (1, ?, '2027-01-01T10:00', '2027-01-01T12:00', 'approved', ?)`)
    .run(u.id, time.stamp());

  const out = JSON.parse(inNewProcess(`
    const { db } = require('./src/db');
    const storage = require('./src/storage');
    const u = db.prepare("SELECT * FROM users WHERE email = 'persist@test.org'").get();
    const b = db.prepare('SELECT * FROM bookings WHERE user_id = ?').get(u.id);
    db.prepare("UPDATE users SET admin_note = 'written after restart' WHERE id = ?").run(u.id);
    console.log(JSON.stringify({ name: u.first_name, booking: b && b.status, file: String(storage.read(u.license_file)) }));`));
  assert.deepEqual(out, { name: 'קבועה', booking: 'approved', file: 'LICENSE-BYTES' });
  assert.equal(db.prepare('SELECT admin_note FROM users WHERE id = ?').get(u.id).admin_note, 'written after restart');
});

test('license files: stored where the database is (database when hosted), large files in chunks', () => {
  const big = Buffer.alloc(Math.round(2.5 * storage.CHUNK), 7);
  big[0] = 1; big[big.length - 1] = 9;
  const tmp = path.join(require('../../src/config').uploadsDir, 'big.png');
  fs.writeFileSync(tmp, big);
  storage.keep({ path: tmp, filename: 'big.png' });
  assert.ok(storedFile('big.png').equals(big));
  if (db.remote) {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM files WHERE name = 'big.png'").get().n, 3, '3 chunks of 1 MB');
    assert.ok(!fs.existsSync(tmp), 'temporary upload removed');
  }
  storage.remove('big.png');
  assert.equal(storedFile('big.png'), null);
});

test('driver: booleans and undefined are normalized; libsql row quirks are cleaned', () => {
  assert.deepEqual(normalize([true, false, undefined, null, 0, 'x']), [1, 0, null, null, 0, 'x']);
  assert.deepEqual(cleanRow({ KEY: 'a', value: 1, _metadata: { duration: 1 } }), { key: 'a', value: 1 });
  assert.equal(cleanRow(undefined), undefined);
  // through the real driver (either mode)
  assert.equal(db.prepare('SELECT ? AS t').get(true).t, 1);
  const row = db.prepare("SELECT key, value FROM settings WHERE key = 'buffer_minutes'").get();
  assert.deepEqual(Object.keys(row), ['key', 'value']);
});

test('timestamps come from the app clock (not the database server, which is UTC when hosted)', () => {
  assert.match(time.stamp(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(time.stamp(new Date(2026, 9, 25, 9, 5, 7)), '2026-10-25 09:05:07');
  const u = createUser();
  const before = time.stamp(new Date(Date.now() - 2000));
  require('../../src/db').audit(u.id, 'test.stamp', 'user', u.id);
  const at = db.prepare("SELECT at FROM audit_log WHERE action = 'test.stamp'").get().at;
  assert.ok(at >= before && at <= time.stamp(), `${at} is local time`);
});

test('no code relies on SQLite\'s datetime(\'now\',\'localtime\') except schema fallbacks', () => {
  const files = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.js') && files.push(path.join(dir, e.name)));
  walk(path.join(root, 'src'));
  walk(path.join(root, 'scripts'));
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (/datetime\('now'/.test(line) && !/DEFAULT \(datetime|^\s*(\/\/|\*)/.test(line)) assert.fail(`${path.relative(root, f)}: ${line.trim()}`);
    }
  }
});

test('scheduled jobs endpoint for Vercel Cron requires the secret', async () => {
  const srv = await startServer();
  try {
    const call = (auth) => fetch(srv.base + '/internal/cron', { headers: auth ? { authorization: auth } : {} });
    delete process.env.CRON_SECRET;
    assert.equal((await call('Bearer anything')).status, 401, 'disabled without CRON_SECRET');
    process.env.CRON_SECRET = 's3cret-value';
    assert.equal((await call()).status, 401);
    assert.equal((await call('Bearer wrong')).status, 401);
    const ok = await call('Bearer s3cret-value');
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).status, 'ok');
  } finally {
    delete process.env.CRON_SECRET;
    await srv.close();
  }
});

test('the database id stays the same in a new process (a new version) on the same storage', () => {
  const { storageInfo } = require('../../src/db');
  const here = storageInfo();
  assert.match(here.id, /^[0-9a-f]{8}$/);
  assert.equal(here.kind, process.env.TURSO_DATABASE_URL ? 'hosted' : 'file');
  const there = JSON.parse(inNewProcess('console.log(JSON.stringify(require("./src/db").storageInfo()))'));
  assert.equal(there.id, here.id);
  assert.equal(there.createdAt, here.createdAt);
});

test('the columns of the removed two-step verification are dropped from an existing database at the next start', () => {
  const has = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has('users', 'totp_secret')) db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT');
  if (!has('users', 'totp_enabled')) db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0');
  if (!has('sessions', 'needs_2fa')) db.exec('ALTER TABLE sessions ADD COLUMN needs_2fa INTEGER NOT NULL DEFAULT 0');
  db.prepare('DELETE FROM schema_migrations').run(); // as a database set up before numbered migrations
  const out = JSON.parse(inNewProcess(`
    const { db } = require('./src/db');
    const has = (t, c) => db.prepare('PRAGMA table_info(' + t + ')').all().some((x) => x.name === c);
    console.log(JSON.stringify([has('users', 'totp_secret'), has('users', 'totp_enabled'), has('sessions', 'needs_2fa')]));`));
  assert.deepEqual(out, [false, false, false]);
});

test('deleting a user forgets their details in the action log in one pass, with the same result as one pass per value', (t) => {
  const { db, forgetIdentifiers } = require('../../src/db');
  const u = { first_name: 'דנה', last_name: 'לוי', email: 'dana.levi@forget.test', id_number: '039876543', phone: '0541234567' };
  const rows = [
    'user.create: דנה לוי (dana.levi@forget.test)',
    'ת.ז. 039876543, טלפון 0541234567',
    'dana.levi@forget.test → דנה לוי → 039876543 → 0541234567, twice: dana.levi@forget.test',
    'נוגע לדנה לויט, לא לה', // the name inside a longer word is replaced too, as before
    'מישהו אחר לגמרי: other@forget.test, 0521111111',
    null,
  ];
  const seed = () => {
    db.exec("DELETE FROM audit_log WHERE action = 'forget.test'");
    for (const d of rows) db.prepare("INSERT INTO audit_log (action, details, at) VALUES ('forget.test', ?, '2026-11-25 10:00:00')").run(d);
  };
  const read = () => db.prepare("SELECT details FROM audit_log WHERE action = 'forget.test' ORDER BY id").all().map((r) => r.details);

  // The old way, one UPDATE per value, for comparison.
  seed();
  for (const s of [u.email, `${u.first_name} ${u.last_name}`, u.id_number, u.phone]) {
    db.prepare("UPDATE audit_log SET details = replace(details, ?, '[נמחק]') WHERE instr(details, ?) > 0").run(s, s);
  }
  const expected = read();

  seed();
  const touching = [];
  const prepare = db.prepare;
  t.mock.method(db, 'prepare', function recording(sql) { if (/audit_log/.test(sql)) touching.push(sql); return prepare.call(this, sql); });
  forgetIdentifiers(u);
  db.prepare.mock.restore();
  assert.equal(touching.length, 1, 'one statement over the action log');
  assert.deepEqual(read(), expected);
  assert.ok(read().every((d) => d == null || !/dana\.levi|039876543|0541234567|דנה לוי/.test(d)));
  assert.match(read()[4], /other@forget\.test, 0521111111/, 'someone else is untouched');

  // Short or missing values are skipped, as before; with nothing to forget the log isn't touched at all.
  touching.length = 0;
  t.mock.method(db, 'prepare', function recording(sql) { if (/audit_log/.test(sql)) touching.push(sql); return prepare.call(this, sql); });
  forgetIdentifiers({ first_name: '', last_name: '', email: '', id_number: '12', phone: null });
  assert.equal(touching.length, 0);
});

test('a setting missing from the database reads as its default, and saving it adds it back (no migration needed)', () => {
  const { db, getSettings, setSetting, DEFAULT_SETTINGS } = require('../../src/db');
  const before = db.prepare("SELECT value FROM settings WHERE key = 'buffer_minutes'").get()?.value;
  db.prepare("DELETE FROM settings WHERE key = 'buffer_minutes'").run();
  assert.equal(getSettings().buffer_minutes, Number(DEFAULT_SETTINGS.buffer_minutes));
  setSetting('buffer_minutes', 15);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'buffer_minutes'").get().value, '15');
  setSetting('buffer_minutes', before ?? DEFAULT_SETTINGS.buffer_minutes);
});
