'use strict';
// Data layer. Times are stored as local (Asia/Jerusalem) strings
// "YYYY-MM-DDTHH:MM" so they compare lexically and match what users type.
const fs = require('node:fs');
const config = require('./config');
const time = require('./time');
const { openDatabase } = require('./driver');

// Uploads are always received into this folder first (and stay there unless files are kept in the database).
fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadsDir, { recursive: true });

// Local SQLite file by default; a hosted libSQL/Turso database when TURSO_DATABASE_URL is set (see driver.js).
// Timestamps are always written by the app (time.stamp()); the DEFAULTs below are only a fallback.
const db = openDatabase();

const DEFAULT_SETTINGS = {
  buffer_minutes: '0',            // זמן התארגנות בין הזמנות
  cancel_hours_before: '24',      // עד כמה שעות לפני ההתחלה משתמש יכול לבטל הזמנה מאושרת
  max_booking_hours: '168',       // משך הזמנה מקסימלי (0 = ללא הגבלה)
  max_open_bookings: '3',         // מספר הזמנות עתידיות פתוחות למשתמש (0 = ללא הגבלה)
  pickup_reminder_hours: '24',
  return_reminder_hours: '2',
  pending_alert_hours: '24',      // התראה על בקשה שממתינה זמן רב
  license_warn_days: '30',
  auto_approve: '0',              // 1 = a request nothing stands in the way of is approved at once (no admin needed)
  handover_required: '0',         // 1 = every booking must be returned through pickup/return (src/handover.js)
};

// The schema is set up by numbered migrations (src/migrations): each one runs once per database and is recorded in
// schema_migrations. A start whose database is already at the latest version makes one query here (app_meta and the
// highest version together), not the dozens of setup statements: each is a round trip to a hosted database, which a
// cold start would otherwise wait for before the first page.
const MIGRATIONS = require('./migrations');
const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;
let meta = null; // app_meta (database id, creation time): written once, never changed afterwards
let applied = 0; // the highest migration this database has run
function readState() {
  try {
    const rows = db.prepare(`SELECT key, value FROM app_meta
      UNION ALL SELECT 'schema_migration', MAX(version) FROM schema_migrations`).all();
    meta = Object.fromEntries(rows.filter((r) => r.key !== 'schema_migration').map((r) => [r.key, r.value]));
    applied = Number(rows.find((r) => r.key === 'schema_migration')?.value) || 0;
  } catch { // a new database, or one set up before numbered migrations: no tables yet, or no schema_migrations
    meta = null;
    applied = 0;
  }
}
function readMeta() {
  try { return Object.fromEntries(db.prepare('SELECT key, value FROM app_meta').all().map((r) => [r.key, r.value])); } catch { return null; } // no table yet
}
readState();

// A setup step the database interrupted or found locked (seen on the hosted database while other instances start on
// it: "SQLite error: interrupted") is tried again after a short wait, instead of failing the whole start (a visitor's
// 503 page on Vercel). Safe here only: an interrupted statement is rolled back, and every setup step can be repeated
// (IF NOT EXISTS, a column checked before it is added, updates and inserts that skip what is already done). Writes
// elsewhere are never repeated (driver.js).
const TRANSIENT = /\binterrupted\b|SQLITE_BUSY|database is locked/i;
const SETUP_RETRY_MS = [100, 400];
function again(step) {
  for (let attempt = 0; ; attempt++) {
    try {
      return step();
    } catch (err) {
      if (attempt >= SETUP_RETRY_MS.length || !TRANSIENT.test(String(err?.message || err))) throw err;
      console.warn('[db] setup step interrupted, trying again:', String(err.message).slice(0, 120));
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SETUP_RETRY_MS[attempt]); // startup is synchronous
    }
  }
}
const setup = {
  exec: (sql) => again(() => db.exec(sql)),
  prepare: (sql) => ({
    run: (...p) => again(() => db.prepare(sql).run(...p)),
    all: (...p) => again(() => db.prepare(sql).all(...p)),
  }),
};

// Columns are added only when missing; another instance starting at the same moment may have just added it.
function addColumn(table, column, type) {
  if (setup.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)) return;
  try {
    setup.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  } catch (err) {
    if (!/duplicate column/i.test(err.message)) throw err;
  }
}

const pending = MIGRATIONS.filter((m) => m.version > applied);
if (pending.length) {
  setup.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  for (const m of pending) {
    m.up(setup, { addColumn, DEFAULT_SETTINGS });
    setup.prepare('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, time.stamp());
    console.log(`[db] migration ${String(m.version).padStart(3, '0')}_${m.name} applied`);
  }
}

function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  // A setting added after this database was set up reads as its default until a manager changes it.
  const out = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([k, v]) => [k, Number(v)]));
  for (const r of rows) out[r.key] = Number(r.value);
  return out;
}

function setSetting(key, value) {
  if (!(key in DEFAULT_SETTINGS)) throw new Error('unknown setting ' + key);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

/** Runs fn inside BEGIN IMMEDIATE so concurrent approvals can't both pass the overlap check. */
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function audit(actorId, action, targetType, targetId, details) {
  db.prepare('INSERT INTO audit_log (actor_id, action, target_type, target_id, details, at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(actorId ?? null, action, targetType ?? null, targetId ?? null, details ? String(details) : null, time.stamp());
}

/**
 * A deleted account's name and e-mail are removed from what stays behind (the action log keeps what happened, as
 * "#id", and mail waiting or failed to that address is dropped), so deleting a user really forgets who they were.
 */
function forgetIdentifiers(u) {
  const name = `${u.first_name || ''} ${u.last_name || ''}`.trim();
  const values = [u.email, name, u.id_number, u.phone].filter((x) => x && String(x).length >= 3).map(String);
  if (values.length) {
    // One pass over the action log, not one per value: a search inside text can't use an index, so each pass reads the
    // whole log (two years of it). The replacements nest in the same order as before, and "contains any of them" picks
    // the same rows the separate updates did (the marker put in can't create a match for another value).
    const replaced = values.reduce((sql) => `replace(${sql}, ?, '[נמחק]')`, 'details');
    db.prepare(`UPDATE audit_log SET details = ${replaced} WHERE ${values.map(() => 'instr(details, ?) > 0').join(' OR ')}`)
      .run(...values, ...values);
  }
  if (u.email) db.prepare('DELETE FROM mail_outbox WHERE instr(recipients, ?) > 0').run(u.email);
}

function currentPolicy() {
  return db.prepare('SELECT * FROM policies ORDER BY version DESC LIMIT 1').get();
}

/** Has the user accepted the policy version they must have accepted? One query (it runs on most booking pages). */
function userAcceptedPolicy(userId) {
  return Boolean(db.prepare(`SELECT COALESCE((SELECT MAX(policy_version) FROM policy_acceptances WHERE user_id = ?), 0)
    >= COALESCE((SELECT MAX(version) FROM policies WHERE requires_reaccept = 1 OR version = 1), 0) AS ok`).get(userId).ok);
}

function defaultVehicle() {
  return db.prepare('SELECT * FROM vehicles ORDER BY id LIMIT 1').get();
}

if (pending.length) {
  setup.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)').run('db_id', require('node:crypto').randomBytes(4).toString('hex'));
  setup.prepare('INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)').run('created_at', time.stamp());
  meta = readMeta();
  applied = LATEST;
}

/** The highest migration this database has run, and the latest this code knows (for /healthz and the tests). */
const schemaVersion = () => ({ applied, latest: LATEST });

/**
 * The Vercel Turso integration can create a database per deployment, named "dpl-<deployment id>-vercel-icfg-…":
 * each new version then starts empty. A permanent database (LIBSQL_URL) is needed instead.
 */
const isPerDeploymentHost = (host) => Boolean(host && /^dpl-[a-z0-9]+-vercel-icfg-/i.test(host));

/** Where the data lives, for /healthz, the settings page and the startup log. No secrets. */
function storageInfo() {
  if (!meta?.db_id) meta = readMeta() || {};
  // Any file on Vercel is temporary (wiped with each new version, and separate for every server instance).
  const kind = db.remote ? 'hosted' : config.onVercel ? 'temporary' : 'file';
  const host = db.remote ? new URL(config.database.url).host : null;
  return {
    kind, id: meta.db_id, createdAt: meta.created_at, host, from: config.database.from, file: db.remote ? null : config.dbFile,
    keyExpiresAt: db.remote ? config.databaseKeyExpiresAt : null,
    perDeployment: isPerDeploymentHost(host),
  };
}
{
  const s = storageInfo();
  console.log(`[db] ${s.kind === 'hosted' ? `hosted database ${s.host} (from ${s.from})` : `${s.kind} database file ${s.file}`}, `
    + `database id ${s.id}, created ${s.createdAt}`);
  if (s.perDeployment) {
    console.warn('[db] WARNING: this is a separate database created for this one deployment by the Vercel Turso integration. '
      + 'Data will not carry over to the next deployment. Set LIBSQL_URL and LIBSQL_AUTH_TOKEN to one permanent database.');
  }
}

module.exports = {
  forgetIdentifiers,
  db, transaction, audit, getSettings, setSetting, DEFAULT_SETTINGS, storageInfo, isPerDeploymentHost,
  currentPolicy, userAcceptedPolicy, defaultVehicle, schemaVersion, MIGRATIONS,
};
