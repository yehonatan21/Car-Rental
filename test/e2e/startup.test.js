'use strict';
// Starting the server the way `npm start` does (node src/server.js), in a process of its own: what it prints, the
// background jobs, surviving a stray error, failing clearly when the port is taken; and the schema upgrade running at
// the same moment as another instance's.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const fixture = (f) => path.join(__dirname, '..', 'fixtures', f);

function baseEnv(dataDir, extra = {}) {
  const env = { PATH: process.env.PATH, TZ: 'Asia/Jerusalem', DATA_DIR: dataDir, HTTPS: 'false', ...extra };
  for (const k of ['NODE_V8_COVERAGE']) if (process.env[k]) env[k] = process.env[k]; // the test runner's coverage
  return env;
}

/** Runs `node src/server.js` until `until` matches its output (or it exits). Returns { out, code }. */
function runServer(env, until) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', '-r', fixture('graceful.js'), 'src/server.js'], { cwd: root, env });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`timed out:\n${out}`)); }, 20000);
    const onData = (d) => {
      out += d;
      if (until && until.test(out)) child.kill('SIGTERM');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ out, code }); });
  });
}

test('node src/server.js: prints where it runs, starts the jobs, survives an unhandled rejection, stops on SIGTERM', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-start-'));
  try {
    const { out, code } = await runServer(baseEnv(dir, { PORT: '0', FAULTS: 'rejection' }), /STILL RUNNING/);
    assert.equal(code, 0);
    assert.match(out, /is running\n {2}Local: {6}http:\/\/localhost:\d+/);
    assert.match(out, /Public URL: /);
    assert.match(out, /\[mail\] No SMTP_HOST set/);
    assert.match(out, /\[error\] Unhandled rejection; the server keeps running: Error: stray rejection/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('node src/server.js: an exception nobody catches is logged and recorded, and the server exits to start again clean', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-crash-'));
  try {
    const { out, code } = await runServer(baseEnv(dir, { PORT: '0', FAULTS: 'error' }), null);
    assert.equal(code, 1, 'exits with an error, so a supervisor restarts it');
    assert.match(out, /\[error\] Unexpected error; stopping so the server starts again clean: Error: stray error/);
    const { DatabaseSync } = require('node:sqlite');
    const file = new DatabaseSync(path.join(dir, 'app.db'));
    const row = file.prepare("SELECT message, where_ FROM error_log WHERE message LIKE '%stray error%'").get();
    file.close();
    assert.ok(row, 'recorded for the error list');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('node src/server.js on a port already in use: the reason is printed and it exits with an error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-busy-'));
  const busy = net.createServer();
  await new Promise((r) => busy.listen(0, '0.0.0.0', r));
  try {
    const { out, code } = await runServer(baseEnv(dir, { PORT: String(busy.address().port) }), null);
    assert.equal(code, 1);
    assert.match(out, /EADDRINUSE/);
  } finally {
    busy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('schema upgrade while another instance upgrades the same database: its column changes are not errors', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-race-'));
  try {
    const load = (preload = []) => execFileSync(process.execPath, ['--no-warnings', ...preload, '-e', "require('./src/db'); console.log('READY')"],
      { cwd: root, env: baseEnv(dir), encoding: 'utf8' });
    assert.match(load(), /READY/); // a new database
    // An older version set it up: the setup runs again on the next start.
    const { DatabaseSync } = require('node:sqlite');
    const file = new DatabaseSync(path.join(dir, 'app.db'));
    file.exec('DELETE FROM schema_migrations');
    file.close();
    assert.match(load(['-r', fixture('racing-schema.js')]), /READY/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dropping an old column fails for another reason than "already gone": the start fails with that error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-drop-'));
  try {
    const r = require('node:child_process').spawnSync(process.execPath, ['--no-warnings', '-r', fixture('racing-schema.js'),
      '-r', fixture('interrupted-schema.js'), '-e', "require('./src/db'); console.log('READY')"],
    { cwd: root, env: baseEnv(dir, { INTERRUPT: 'drop' }), encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /READY/);
    assert.match(r.stderr, /disk I\/O error/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a setup statement the database interrupts is tried again; the start goes on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-interrupt-'));
  const load = (how, extra = '') => execFileSync(process.execPath, ['--no-warnings', '-r', fixture('interrupted-schema.js'), '-e',
    `const { db } = require('./src/db'); console.log('READY'); ${extra}`],
  { cwd: root, env: baseEnv(dir, { INTERRUPT: how }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    // A new database: every table, index and app_meta row is interrupted once.
    const out = load('once', "console.log(JSON.stringify(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name)));"
      + "console.log('version ' + db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v);");
    assert.match(out, /READY/);
    assert.match(out, /"admin_level"/);
    assert.match(out, new RegExp(`version ${require('../../src/migrations').at(-1).version}\\b`));
    // An older version set it up: the column changes are interrupted once each, and are made.
    const { DatabaseSync } = require('node:sqlite');
    const file = new DatabaseSync(path.join(dir, 'app.db'));
    file.exec('ALTER TABLE users DROP COLUMN admin_level; DELETE FROM schema_migrations');
    file.close();
    assert.match(load('once', "console.log(db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'admin_level'));"),
      /READY\ntrue/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a setup statement interrupted every time, or failing for another reason: the start fails with that error', () => {
  for (const [how, message, tries] of [['always', /SQLite error: interrupted/, 2], ['other', /no such table: nowhere/, 0]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-interrupt-'));
    try {
      const r = require('node:child_process').spawnSync(process.execPath, ['--no-warnings', '-r', fixture('interrupted-schema.js'), '-e',
        "require('./src/db'); console.log('READY')"], { cwd: root, env: baseEnv(dir, { INTERRUPT: how }), encoding: 'utf8' });
      assert.notEqual(r.status, 0, how);
      assert.doesNotMatch(r.stdout, /READY/);
      assert.match(r.stderr, message);
      assert.equal((r.stderr.match(/setup step interrupted, trying again/g) || []).length, tries, how); // gives up after 3 attempts
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('starting the app does not load the passkey library (≈40% of a cold start); the first passkey use does', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-lazy-'));
  try {
    const out = execFileSync(process.execPath, ['--no-warnings', '-e', `
      require('./src/server');
      const loaded = () => Object.keys(require.cache).some((k) => k.includes('@simplewebauthn'));
      console.log('after start: ' + loaded());
      const { db } = require('./src/db');
      const id = Number(db.prepare("INSERT INTO users (first_name, last_name, id_number, phone, email, role, status) VALUES ('a', 'b', 'lazy-1', '', 'a@lazy.test', 'admin', 'active')").run().lastInsertRowid);
      require('./src/passkeys').registrationOptions({ hostname: 'localhost', protocol: 'http', get: () => 'localhost' },
        { id, email: 'a@lazy.test', first_name: 'a', last_name: 'b' }).then(() => console.log('after use: ' + loaded()));`],
    { cwd: root, env: baseEnv(dir), encoding: 'utf8' });
    assert.match(out, /after start: false/);
    assert.match(out, /after use: true/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
