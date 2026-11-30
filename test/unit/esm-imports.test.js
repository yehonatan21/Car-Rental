'use strict';
// Every library the app loads with require() must be CommonJS. An ES-module-only package (web-push 4) loads with
// require() on some Node versions and not others: here and in CI it worked, on Vercel every site failed to start
// ("require() of ES Module ... not supported"). Such a package is loaded with import() instead (src/push.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { builtinModules } = require('node:module');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');

/** Every .js file the deployed app can run: src/ and api/. */
function appFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js')) out.push(p);
    }
  };
  walk(path.join(root, 'src'));
  walk(path.join(root, 'api'));
  return out;
}

const isBuiltin = (name) => name.startsWith('node:') || builtinModules.includes(name.split('/')[0]);

/** 'module' or 'commonjs', for the file a package name resolves to from the app. */
function formatOf(file) {
  if (file.endsWith('.mjs')) return 'module';
  if (file.endsWith('.cjs')) return 'commonjs';
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const pj = path.join(dir, 'package.json');
    if (fs.existsSync(pj)) return JSON.parse(fs.readFileSync(pj, 'utf8')).type === 'module' ? 'module' : 'commonjs';
  }
  return 'commonjs';
}

test('every package the app require()s is CommonJS; ES-module-only ones are import()ed', () => {
  const required = new Map(); // package name -> files that require it
  for (const file of appFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    for (const [, name] of src.matchAll(/\brequire\(\s*'([^'./][^']*)'\s*\)/g)) {
      if (isBuiltin(name)) continue;
      if (!required.has(name)) required.set(name, []);
      required.get(name).push(path.relative(root, file));
    }
  }
  assert.ok(required.has('express') && required.has('@simplewebauthn/server'), 'the scan finds the app\'s packages, lazy ones too');
  assert.ok(!required.has('web-push'), 'web-push is import()ed, not require()d');

  const esm = [];
  for (const [name, files] of required) {
    let resolved;
    try {
      resolved = require.resolve(name, { paths: [root] });
    } catch {
      continue; // optional and not installed here (e.g. a platform-specific database binding)
    }
    if (formatOf(resolved) === 'module') esm.push(`${name} (in ${files.join(', ')})`);
  }
  assert.deepEqual(esm, [], `ES-module-only packages loaded with require(); load them with import():\n${esm.join('\n')}`);
});

test('with require() of ES modules turned off, as on Vercel: the app starts and a push notification is sent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-esm-'));
  try {
    const out = execFileSync(process.execPath, ['--no-warnings', '--no-experimental-require-module', '-e', `
      const http = require('node:http');
      const crypto = require('node:crypto');
      require('./api/index.js');
      const push = require('./src/push');
      const { db } = require('./src/db');
      const received = [];
      const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { received.push(req.headers); res.writeHead(201); res.end(); }); });
      srv.listen(0, '127.0.0.1', async () => {
        const id = Number(db.prepare("INSERT INTO users (first_name, last_name, id_number, phone, email, status) VALUES ('a', 'b', 'esm-1', '', 'a@esm.test', 'active')").run().lastInsertRowid);
        const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
        push.subscribe(id, { endpoint: 'http://127.0.0.1:' + srv.address().port + '/p', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } });
        console.log('key ' + push.publicKey().length);
        console.log('sent ' + await push.notify(id, { title: 't', body: 'b' }));
        console.log('encrypted ' + (received[0] && received[0]['content-encoding']));
        srv.close();
      });`], { cwd: root, env: { PATH: process.env.PATH, TZ: 'Asia/Jerusalem', DATA_DIR: dir, HTTPS: 'false', ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}) }, encoding: 'utf8' });
    assert.match(out, /key 87\n/, 'a 65-byte public key, base64url');
    assert.match(out, /sent 1\n/);
    assert.match(out, /encrypted aes128gcm/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a VAPID key pair made with node:crypto is the size web-push expects, padded when a key comes out short', (t) => {
  const crypto = require('node:crypto');
  // The real thing: a P-256 public point and private scalar, base64url.
  const { db } = require('../helpers');
  const { publicKey } = require('../../src/push');
  db.exec("DELETE FROM app_meta WHERE key IN ('vapid_public', 'vapid_private')");
  delete require.cache[require.resolve('../../src/push')];
  const fresh = require('../../src/push');
  t.after(() => { delete require.cache[require.resolve('../../src/push')]; });
  assert.equal(Buffer.from(fresh.publicKey(), 'base64url').length, 65);
  const priv = db.prepare("SELECT value FROM app_meta WHERE key = 'vapid_private'").get().value;
  assert.equal(Buffer.from(priv, 'base64url').length, 32);
  assert.equal(typeof publicKey, 'function');

  // A private key with leading zero bytes comes back shorter from getPrivateKey(): padded to 32.
  const real = crypto.createECDH;
  t.mock.method(crypto, 'createECDH', (curve) => {
    const e = real(curve);
    return { generateKeys: () => e.generateKeys(), getPublicKey: () => e.getPublicKey().subarray(1), getPrivateKey: () => e.getPrivateKey().subarray(2) };
  });
  db.exec("DELETE FROM app_meta WHERE key IN ('vapid_public', 'vapid_private')");
  delete require.cache[require.resolve('../../src/push')];
  const padded = require('../../src/push');
  assert.equal(Buffer.from(padded.publicKey(), 'base64url').length, 65);
  assert.equal(Buffer.from(db.prepare("SELECT value FROM app_meta WHERE key = 'vapid_private'").get().value, 'base64url').length, 32);
});
