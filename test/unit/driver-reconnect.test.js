'use strict';
// The hosted database's connection going stale (src/driver.js): a warm server instance keeps its connection while it
// sits idle, and Turso closes it. Safe steps are tried again on a new connection; writes and transactions are not.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wrapLibsql, retryable } = require('../../src/driver');

const STALE = 'Hrana(Http("connection closed before message completed"))';
// Turso's gateway, as production logged it (errors e-mail, December 2026).
const NOT_SENT = 'Hrana(Api("status=502 Bad Gateway, body={\\"error\\":\\"connect to upstream failed\\"}"))';
const FORWARD = 'Hrana(Api("status=502 Bad Gateway, body={\\"error\\":\\"upstream forward failed\\"}"))';

/** A fake libsql connection: `broken` makes its next network step fail like a closed connection. */
function fakeConnections() {
  const made = [];
  const open = () => {
    const c = {
      id: made.length + 1, broken: false, log: [],
      fail() { if (c.broken) throw new Error(c.broken === true ? STALE : c.broken); },
      exec(sql) { c.fail(); c.log.push(sql); },
      prepare(sql) {
        c.fail();
        return {
          get: () => { c.fail(); c.log.push(`get ${sql}`); return { n: c.id }; },
          all: () => { c.fail(); c.log.push(`all ${sql}`); return [{ n: c.id }]; },
          run: () => { c.fail(); c.log.push(`run ${sql}`); return { changes: 1, lastInsertRowid: 1 }; },
        };
      },
    };
    made.push(c);
    if (nextOpenFails.length) throw new Error(nextOpenFails.shift()); // the PRAGMA sent when a connection opens
    return c;
  };
  const nextOpenFails = [];
  return { made, open, nextOpenFails };
}

/** wait() stand-in: records each pause instead of sleeping. */
function waits() {
  const calls = [];
  return { calls, wait: (ms) => calls.push(ms) };
}

test('a read on a stale connection is tried again on a new one, once', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open);
  made[0].broken = true;
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 }, 'answered by the new connection');
  assert.equal(made.length, 2);
  assert.deepEqual(db.prepare('SELECT 2').all(), [{ n: 2 }], 'and the new one is kept');
  // A different error is not hidden.
  made[1].prepare = () => { throw new Error('SQLITE_ERROR: no such table: nope'); };
  assert.throws(() => db.prepare('SELECT * FROM nope'), /no such table/);
});

test('a write that fails on a stale connection is not repeated (it may have reached the database)', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open);
  const stmt = db.prepare("INSERT INTO t VALUES ('x')");
  made[0].broken = true;
  assert.throws(() => stmt.run(), /connection closed/);
  assert.equal(made.length, 1, 'no second connection, no second insert');
});

test('after a minute idle a new connection is opened before anything is sent', (t) => {
  const { made, open } = fakeConnections();
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const db = wrapLibsql(open);
  db.prepare('SELECT 1').get();
  now += 30_000;
  db.prepare('SELECT 1').get();
  assert.equal(made.length, 1, '30 seconds: the same connection');
  now += 61_000;
  made[0].broken = true; // the server closed it meanwhile
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 });
  assert.equal(made.length, 2);
  assert.deepEqual(made[0].log.filter((l) => l.startsWith('get')).length, 2, 'the stale one was not even tried');
});

test('inside a transaction the connection never changes: a stale one fails the transaction', (t) => {
  const { made, open } = fakeConnections();
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const db = wrapLibsql(open);
  db.exec('BEGIN IMMEDIATE');
  now += 120_000; // even "idle" for long
  db.prepare('SELECT 1').get();
  assert.equal(made.length, 1, 'no new connection in the middle of the transaction');
  made[0].broken = true;
  assert.throws(() => db.prepare('SELECT 2').get(), /connection closed/, 'not moved to a new connection');
  assert.throws(() => db.exec('ROLLBACK'), /connection closed/);
  // Over (even though ROLLBACK itself failed): the next step may use a new connection again.
  assert.deepEqual(db.prepare('SELECT 3').get(), { n: 2 });
});

test('a write read back through get() (INSERT … RETURNING) is never repeated on a stale connection', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open);
  const stmt = db.prepare("INSERT INTO throttle (key, count) VALUES ('k', 1) RETURNING count");
  made[0].broken = true;
  assert.throws(() => stmt.get(), /connection closed/);
  assert.equal(made.length, 1, 'no second connection, so the counter is not bumped twice');
  // An ordinary read on the same broken connection is still tried again.
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 });
});

test('gateway error "connect to upstream failed": a read is tried again after a short wait, on a new connection', () => {
  const { made, open } = fakeConnections();
  const w = waits();
  const db = wrapLibsql(open, w);
  made[0].broken = NOT_SENT;
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 }, 'preparing failed, answered by the new connection');
  assert.deepEqual(w.calls, [300], 'waited once, 300 ms');
  const stmt = db.prepare('SELECT 2');
  made[1].broken = NOT_SENT;
  assert.deepEqual(stmt.all(), [{ n: 3 }], 'a read that fails after preparing too');
  assert.equal(w.calls.length, 2);
});

test('gateway error "connect to upstream failed" never reached the database: a write is sent again, once', () => {
  const { made, open } = fakeConnections();
  const w = waits();
  const db = wrapLibsql(open, w);
  const insert = db.prepare("INSERT INTO t VALUES ('x')");
  made[0].broken = NOT_SENT;
  assert.deepEqual(insert.run(), { changes: 1, lastInsertRowid: 1 });
  assert.deepEqual(made[1].log, ["run INSERT INTO t VALUES ('x')"], 'done once, on the new connection');
  assert.equal(made[0].log.length, 0, 'nothing done on the failed one');
  made[1].broken = NOT_SENT;
  db.exec("UPDATE t SET v = 'y'");
  assert.deepEqual(made[2].log, ["UPDATE t SET v = 'y'"], 'exec too');
  const returning = db.prepare("INSERT INTO t VALUES ('z') RETURNING id");
  made[2].broken = NOT_SENT;
  assert.deepEqual(returning.get(), { n: 4 }, 'and INSERT … RETURNING');
  assert.equal(w.calls.length, 3);
});

test('gateway error "upstream forward failed" may have reached the database: reads are tried again, writes are not', () => {
  const { made, open } = fakeConnections();
  const w = waits();
  const db = wrapLibsql(open, w);
  const insert = db.prepare("INSERT INTO t VALUES ('x')");
  const returning = db.prepare("INSERT INTO t VALUES ('x') RETURNING id");
  const create = db.prepare('CREATE TABLE IF NOT EXISTS t (v)');
  made[0].broken = FORWARD;
  assert.throws(() => insert.run(), /upstream forward failed/);
  assert.throws(() => returning.get(), /upstream forward failed/);
  assert.throws(() => create.run(), /upstream forward failed/, 'run() is a write whatever the statement');
  assert.throws(() => db.exec('DELETE FROM t'), /upstream forward failed/);
  assert.equal(made.length, 1, 'no new connection: nothing done twice');
  assert.deepEqual(w.calls, []);
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 }, 'a read is tried again');
  assert.deepEqual(w.calls, [300]);
});

test('gateway error while opening a connection (after a minute idle): opened again after a short wait', (t) => {
  const { made, open, nextOpenFails } = fakeConnections();
  const w = waits();
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const db = wrapLibsql(open, w);
  now += 61_000;
  nextOpenFails.push(NOT_SENT);
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 3 });
  assert.equal(made.length, 3, 'the one that failed to open, then a new one');
  assert.deepEqual(w.calls, [300]);
});

test('gateway error at start-up: the server still starts, and the first step connects', () => {
  const { made, open, nextOpenFails } = fakeConnections();
  nextOpenFails.push(FORWARD);
  const db = wrapLibsql(open, waits());
  assert.equal(made.length, 1);
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 });
  // Any other error at start-up is not hidden.
  const other = fakeConnections();
  other.nextOpenFails.push('SQLITE_AUTH: not authorized');
  assert.throws(() => wrapLibsql(other.open, waits()), /not authorized/);
});

test('a gateway error twice in a row, or inside a transaction, is shown as it is', () => {
  const { made, open, nextOpenFails } = fakeConnections();
  const w = waits();
  const db = wrapLibsql(open, w);
  made[0].broken = NOT_SENT;
  nextOpenFails.push(NOT_SENT);
  assert.throws(() => db.prepare('SELECT 1').get(), /connect to upstream failed/, 'one retry only');
  assert.deepEqual(w.calls, [300]);
  const tx = fakeConnections();
  const t2 = waits();
  const db2 = wrapLibsql(tx.open, t2);
  db2.exec('BEGIN IMMEDIATE');
  tx.made[0].broken = NOT_SENT;
  assert.throws(() => db2.exec("INSERT INTO t VALUES ('x')"), /connect to upstream failed/, 'the transaction lives on its connection');
  assert.deepEqual(t2.calls, []);
  assert.equal(tx.made.length, 1);
});

test('retryable(): which errors may be tried again', () => {
  assert.equal(retryable(new Error(NOT_SENT), true), 'gateway');
  assert.equal(retryable(new Error(FORWARD), false), 'gateway');
  assert.equal(retryable(new Error(FORWARD), true), false);
  assert.equal(retryable(new Error('Hrana(Api("status=503 Service Unavailable"))'), false), 'gateway');
  assert.equal(retryable(new Error('Hrana(Api("status=504 Gateway Timeout"))'), false), 'gateway');
  assert.equal(retryable(new Error('Hrana(Api("status=500 Internal Server Error"))'), false), false);
  assert.equal(retryable(new Error(STALE), false), 'stale');
  assert.equal(retryable(new Error(STALE), true), false);
  assert.equal(retryable('connect to upstream failed', true), 'gateway', 'not an Error object');
  assert.equal(retryable(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed'), false), false);
});

test('the real wait pauses for about the time asked', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open);
  made[0].broken = NOT_SENT;
  const start = Date.now();
  db.prepare('SELECT 1').get();
  assert.ok(Date.now() - start >= 290, 'waited before trying again');
});

test('a gateway error thrown as plain text (not an Error object) is recognised and logged too', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open, waits());
  made[0].prepare = () => { throw 'connect to upstream failed'; };
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 });
});

test('a statement is prepared once per connection and reused (preparing is a round trip of its own)', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open);
  let prepared = 0;
  const counting = (c) => { const p = c.prepare; c.prepare = (sql) => { prepared += 1; return p(sql); }; };
  counting(made[0]);
  db.prepare('SELECT 1').get();
  db.prepare('SELECT 1').get();
  db.prepare('SELECT 1').all();
  assert.equal(prepared, 1, 'the same SQL again: the prepared statement is reused');
  db.prepare('SELECT 2').get();
  assert.equal(prepared, 2);
  // A new connection (the old one went stale): its statements are prepared on it, not taken from the old one.
  made[0].broken = true;
  assert.deepEqual(db.prepare('SELECT 1').get(), { n: 2 }, 'the cached statement failed: prepared anew, which found the connection dead');
  assert.equal(prepared, 3, 'the one attempt to prepare it again on the dead connection');
  counting(made[1]);
  db.prepare('SELECT 1').get();
  assert.equal(prepared, 3, 'prepared on the new connection once, then reused there');
  assert.deepEqual(made[1].log, ['get SELECT 1', 'get SELECT 1']);
});

test('the prepared statements kept are bounded: the oldest are prepared again', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open);
  const prepared = [];
  const p = made[0].prepare;
  made[0].prepare = (sql) => { prepared.push(sql); return p(sql); };
  for (let i = 0; i <= 500; i++) db.prepare(`SELECT ${i}`).get();
  assert.equal(prepared.length, 501);
  db.prepare('SELECT 500').get();
  assert.equal(prepared.length, 501, 'a recent one is still kept');
  db.prepare('SELECT 0').get();
  assert.equal(prepared.length, 502, 'the oldest made room and is prepared again');
});

test('inside a transaction statements are prepared anew and not kept (a cached one would run outside it)', () => {
  const { made, open } = fakeConnections();
  const db = wrapLibsql(open);
  let prepared = 0;
  const p = made[0].prepare;
  made[0].prepare = (sql) => { prepared += 1; return p(sql); };
  db.prepare('SELECT 1').get(); // cached, before the transaction
  db.exec('BEGIN');
  db.prepare('SELECT 1').get();
  db.prepare('SELECT 2').get();
  db.prepare('SELECT 2').get();
  db.exec('COMMIT');
  assert.equal(prepared, 4, 'each statement in the transaction prepared on its own');
  db.prepare('SELECT 1').get();
  assert.equal(prepared, 4, 'after it, the one cached before is used again');
  db.prepare('SELECT 2').get();
  assert.equal(prepared, 5, 'one prepared inside was not kept');
});
