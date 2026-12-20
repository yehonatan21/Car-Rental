'use strict';
// Opens the database and gives both drivers the same small synchronous interface the app uses:
//   db.exec(sql), db.prepare(sql).get/all/run(...params) → run returns { changes, lastInsertRowid }
//
// - Local file (default): Node's built-in node:sqlite.
// - Hosted libSQL / Turso (TURSO_DATABASE_URL or LIBSQL_URL): the `libsql` package in remote mode, so data
//   lives outside the app and survives redeploys (needed on Vercel, whose functions have no lasting disk).
//
// The `libsql` package needs some care, verified against libsql-server (sqld) 0.24:
//   - a single null parameter fails ("failed to downcast any to object") unless parameters are passed as an array;
//   - a boolean parameter aborts the whole process (native panic), so booleans are converted to 1/0;
//   - rows carry an extra `_metadata` property (removed) and keyword column names come back upper-case (lowered);
//   - numbers are sent as REAL; SQLite compares 1.0 = 1, so lookups still match;
//   - PRAGMAs for local files (journal_mode, busy_timeout) are rejected by the server.
const config = require('./config');
const { track } = require('./timing'); // per-request database time (Server-Timing)

/** SQLite has no booleans and the drivers disagree on undefined; normalize before binding. */
function normalize(params) {
  return params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));
}

/**
 * libsql rows: drop the extra `_metadata` property and lowercase column names. sqld returns columns that are SQL
 * keywords in upper case (`key` → KEY, `action` → ACTION); the app only uses lowercase snake_case names.
 */
function cleanRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) if (k !== '_metadata') out[k.toLowerCase()] = v;
  return out;
}

// A connection that went stale: the server (Turso) or a proxy closed it while the function sat idle between requests
// (a warm Vercel instance keeps it for minutes), or the server dropped the stream. Nothing reached the database, so
// the step can be tried again on a new connection.
const STALE = /connection closed before message completed|STREAM_EXPIRED|stream not found|stream has expired|connection reset|ECONNRESET|broken pipe|error sending request/i;
// Statements that change data. Preparing one can be retried; running it can't (it may have reached the database).
const WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE|UPSERT)\b/i;
// Idle longer than this: start a new connection instead of reusing one the other side has likely closed.
const IDLE_MS = 60 * 1000;
// Turso's gateway answering 502/503/504: for a moment it could not reach the server that holds the database (seen in
// production as `status=502 Bad Gateway, body={"error":"connect to upstream failed"}`, and "upstream forward failed").
// "connect to upstream failed": the request never left the gateway, so it is sent again even when it is a write.
const NOT_SENT = /connect to upstream failed/i;
// Any other gateway error may have reached the database: tried again only when nothing is changed (reads, prepare).
const GATEWAY = /status=50[234]\b|upstream forward failed/i;
// Before trying again after a gateway error: long enough for a blip to pass, short enough not to be noticed.
const GATEWAY_WAIT_MS = 300;
// How many prepared statements are kept for reuse (see prepareOn). The app has a few hundred distinct statements.
const STATEMENT_CACHE = 500;

/** Blocks for ms (the libsql driver is synchronous, so the step around it already blocks while it waits on the network). */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Whether a failed step may be tried again on a new connection: 'gateway' (wait first), 'stale' (at once) or false.
 * write: the step may change data, so only an error that proves nothing was sent counts.
 */
function retryable(err, write) {
  const msg = String(err?.message || err);
  if (NOT_SENT.test(msg)) return 'gateway';
  if (write) return false;
  if (GATEWAY.test(msg)) return 'gateway';
  return STALE.test(msg) ? 'stale' : false;
}

/**
 * open() makes a connection. Steps that are safe to repeat (preparing a statement, reading) are tried once more on a
 * new connection when the old one turns out to be stale, or when Turso's gateway briefly fails (after a short wait). A
 * write (run, exec) is repeated only when the gateway says it never reached the database ("connect to upstream
 * failed"): otherwise it may have been done already, so it fails as before rather than risk doing it twice.
 * wait: how a retry after a gateway error waits (the tests pass their own).
 */
function wrapLibsql(open, { wait = pause } = {}) {
  let conn = null;
  let lastUsed = Date.now();
  // Inside BEGIN … COMMIT the connection is never changed: the transaction lives on it, and a statement moved to a
  // new connection would be saved outside the transaction. A stale connection there fails the transaction instead.
  let inTransaction = false;
  // At start-up a gateway error does not stop the server: the first step opens the connection again.
  try {
    conn = open();
  } catch (err) {
    if (!retryable(err, false)) throw err;
    console.warn('[db] could not connect at start-up, connecting on first use:', String(err.message).slice(0, 160));
  }
  const fresh = () => {
    if (!conn || (!inTransaction && Date.now() - lastUsed > IDLE_MS)) conn = open();
    lastUsed = Date.now();
    return conn;
  };
  /** After a failed step: a new connection to try it again on, or the error thrown when it may not be repeated. */
  const again = (err, write) => {
    const kind = inTransaction ? false : retryable(err, write);
    if (!kind) throw err;
    console.warn(`[db] ${kind === 'gateway' ? 'database gateway error' : 'stale connection'}, trying again on a new connection:`,
      String(err?.message || err).slice(0, 160));
    if (kind === 'gateway') wait(GATEWAY_WAIT_MS);
    conn = open();
    lastUsed = Date.now();
    return conn;
  };
  const retry = (fn, write = false) => {
    try {
      return fn(fresh());
    } catch (err) {
      return fn(again(err, write));
    }
  };
  // Prepared statements, kept per connection and reused. Preparing is a round trip of its own to a hosted database
  // (as long as running the statement), and the app prepares its statements anew on every call: without this, each
  // query costs two round trips. A new connection starts an empty cache (a statement belongs to its connection).
  // Inside BEGIN … COMMIT nothing comes from the cache or goes into it: with libsql, running a statement prepared
  // before BEGIN inside the transaction breaks it (sqld 0.24: the transaction is gone, ROLLBACK fails, the write lost).
  const cache = new Map();
  let cacheFor = null;
  const prepareOn = (c, sql) => {
    if (inTransaction) return c.prepare(sql);
    if (c !== cacheFor) { cache.clear(); cacheFor = c; }
    let stmt = cache.get(sql);
    if (!stmt) {
      stmt = c.prepare(sql);
      // A few statements are built with a varying number of placeholders: bounded, the oldest go first.
      if (cache.size >= STATEMENT_CACHE) cache.delete(cache.keys().next().value);
      cache.set(sql, stmt);
    }
    return stmt;
  };
  return {
    remote: true,
    exec: (sql) => {
      const ends = /^\s*(COMMIT|END|ROLLBACK)\b/i.test(sql);
      try {
        // A statement run with exec may change data: repeated only when it never reached the database.
        const r = track(() => retry((c) => c.exec(sql), true));
        if (/^\s*BEGIN\b/i.test(sql)) inTransaction = true;
        return r;
      } finally {
        if (ends) inTransaction = false; // over either way, even when COMMIT itself failed
      }
    },
    prepare(sql) {
      const stmt = retry((c) => prepareOn(c, sql));
      // A write read back through get()/all() (INSERT … RETURNING) is still a write: repeated only like run().
      const writes = WRITE.test(sql);
      const step = (method, p, write = writes) => {
        try {
          return stmt[method](normalize(p));
        } catch (err) {
          if (!inTransaction && retryable(err, write) === 'stale') {
            // Prepared again, on a new connection only if preparing fails too (as before gateway errors were handled).
            console.warn('[db] stale connection on a read, trying again on a new one');
            cache.delete(sql); // prepared anew, not taken from the cache: that is what finds the connection dead
            return retry((c) => prepareOn(c, sql))[method](normalize(p));
          }
          return prepareOn(again(err, write), sql)[method](normalize(p));
        }
      };
      return {
        get: (...p) => track(() => cleanRow(step('get', p))),
        all: (...p) => track(() => step('all', p).map(cleanRow)),
        run: (...p) => {
          const r = track(() => step('run', p, true)); // run() always counts as a write
          return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
        },
      };
    },
  };
}

function wrapNodeSqlite(conn) {
  return {
    remote: false,
    exec: (sql) => track(() => conn.exec(sql)),
    prepare(sql) {
      const stmt = conn.prepare(sql);
      return {
        get: (...p) => track(() => stmt.get(...normalize(p))),
        all: (...p) => track(() => stmt.all(...normalize(p))),
        run: (...p) => {
          const r = track(() => stmt.run(...normalize(p)));
          return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
        },
      };
    },
  };
}

function openDatabase() {
  const { url, authToken } = config.database;
  if (config.missingDatabase) {
    throw new Error(`No database is connected to this ${process.env.VERCEL_ENV || 'Vercel'} deployment: TURSO_DATABASE_URL is not set, `
      + 'so every new version (and every server instance) would start with empty data.');
  }
  if (url) {
    const Database = require('libsql');
    // libsql:// is Turso's name for HTTPS; spell it out so the transport is unambiguous.
    const open = () => {
      const conn = new Database(url.replace(/^libsql:\/\//, 'https://'), authToken ? { authToken } : {});
      conn.exec('PRAGMA foreign_keys = ON');
      return conn;
    };
    return wrapLibsql(open);
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = wrapNodeSqlite(new DatabaseSync(config.dbFile));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  return db;
}

module.exports = { openDatabase, normalize, cleanRow, wrapLibsql, retryable, STALE };
