'use strict';
// The real server process (npm start): a promise rejected with no handler is logged and survived; an exception nobody
// catches is logged and the process exits for its supervisor to restart it (test/e2e/startup.test.js).
require('../helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

test('a lost promise is logged and the server keeps answering; a late exception stops it with an error', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crash-'));
  const boom = path.join(tmp, 'boom.js');
  // Thrown outside any request, after the server is up, like a late socket error from a library. The test says when
  // (on stdin), so a slow machine can't make the exception arrive before the server has answered.
  fs.writeFileSync(boom, "process.stdin.on('data', (d) => {\n"
    + "  if (String(d).includes('reject')) Promise.reject(new Error('lost promise'));\n"
    + "  if (String(d).includes('throw')) setImmediate(() => { throw new Error('late socket error'); });\n"
    + '});\n');
  const child = spawn(process.execPath, ['--no-warnings', '-r', boom, 'src/server.js'], {
    cwd: path.join(__dirname, '..', '..'),
    env: { PATH: process.env.PATH, PORT: '0', HTTPS: 'false', DATA_DIR: path.join(tmp, 'data') },
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const logged = async (re) => {
    for (let i = 0; i < 100 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, re);
  };
  try {
    const port = await new Promise((resolve, reject) => {
      child.stdout.on('data', () => { const m = /Local:\s+http:\/\/localhost:(\d+)/.exec(out); if (m) resolve(Number(m[1])); });
      child.on('exit', (code) => reject(new Error(`server exited ${code}\n${out}`)));
    });
    child.stdin.write('reject\n');
    await logged(/\[error\] Unhandled rejection; the server keeps running:[\s\S]*lost promise/);
    assert.equal(child.exitCode, null, 'still running');
    const status = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/healthz`, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(status, 200);
    // Then a late exception from a library: it is logged and the process stops with an error, to start again clean.
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.stdin.write('throw\n');
    assert.equal(await exited, 1);
    assert.match(out, /\[error\] Unexpected error; stopping so the server starts again clean:[\s\S]*late socket error/);
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
