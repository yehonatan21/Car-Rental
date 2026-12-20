'use strict';
// Periodic housekeeping: closing finished bookings, reminders and license-expiry checks.
const { db, getSettings, audit } = require('./db');
const bookings = require('./bookings');
const mail = require('./mail');
const time = require('./time');
const storage = require('./storage');
const handover = require('./handover');
const { mapLimit, mailConcurrency } = require('./pool');

const withUser = `SELECT b.*, u.first_name, u.last_name, u.email, v.plate, v.make, v.model
  FROM bookings b JOIN users u ON u.id = b.user_id JOIN vehicles v ON v.id = b.vehicle_id`;

/**
 * Marks a row as handled and says whether this run got it. On Vercel several instances can run the jobs at the
 * same moment; only the one whose UPDATE changed the row sends the e-mail, so nobody gets a reminder twice.
 */
const claim = (sql, id) => db.prepare(sql).run(id).changes === 1;

/**
 * Lets the event loop run for a moment. The database calls are synchronous: without a pause the whole run holds the
 * process, and requests started alongside it (the console asking its sites to run their jobs, /internal/cron) are not
 * even sent before it ends. A pause at each step lets them go out and be answered while the run goes on.
 */
const breathe = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Sends an e-mail for each item, a few at a time (src/pool.js), not one after another. With `claimSql`, each item is
 * claimed just before its own e-mail (see claim() above), not all of them first: a run cut off midway (Vercel's
 * time limit) then leaves the ones it didn't get to for the next run. Resolves to how many were sent by this run.
 */
async function sendEach(items, fn, claimSql) {
  await breathe();
  const done = await mapLimit(items, mailConcurrency(), async (x) => {
    if (claimSql && !claim(claimSql, x.id)) return false;
    await fn(x);
    return true;
  });
  return done.filter(Boolean).length;
}

/** When the jobs last ran and from where ('cron', 'visit', 'timer'): for the settings page and the visit fallback. */
function lastRun() {
  const rows = Object.fromEntries(db.prepare("SELECT key, value FROM job_state WHERE key IN ('last_run', 'last_run_by', 'last_run_ms')").all().map((r) => [r.key, r.value]));
  return rows.last_run ? { at: rows.last_run, by: rows.last_run_by, ms: Number(rows.last_run_ms) || null } : null;
}

/** Runs everything that is due. `by` says what started it. Returns what it did, for the cron's answer and the logs. */
async function runJobs({ by = 'timer' } = {}) {
  const started = Date.now();
  await breathe();
  const summary = { reminders: 0, alerts: 0 };
  const s = getSettings();
  const now = time.now();
  // First what failed before, so a waiting reminder isn't overtaken by newer ones.
  const before = await mail.drainOutbox();
  bookings.completeFinished();
  // Requests still waiting when their pickup time came: cancelled, and the member told (src/bookings.js).
  const unanswered = bookings.expireUnanswered();
  await sendEach(unanswered, mail.bookingExpired);
  summary.expired = unanswered.length;
  try { require('./auth').purgeThrottle(); } catch (err) { console.error('[jobs] purging old attempt counters failed:', err.message); }

  const pickups = db.prepare(`${withUser} WHERE b.status = 'approved' AND b.kind = 'booking' AND b.pickup_reminded = 0
    AND b.start_at > ? AND b.start_at <= ?`).all(now, time.addMinutes(now, s.pickup_reminder_hours * 60));
  summary.reminders += await sendEach(pickups, mail.pickupReminder, 'UPDATE bookings SET pickup_reminded = 1 WHERE id = ? AND pickup_reminded = 0');

  const returns = db.prepare(`${withUser} WHERE b.status = 'approved' AND b.kind = 'booking' AND b.return_reminded = 0
    AND b.start_at <= ? AND b.end_at > ? AND b.end_at <= ?`).all(now, now, time.addMinutes(now, s.return_reminder_hours * 60));
  summary.reminders += await sendEach(returns, mail.returnReminder, 'UPDATE bookings SET return_reminded = 1 WHERE id = ? AND return_reminded = 0');

  // Cars not back 30 minutes after their booking ended (src/handover.js): the driver and the managers, once each.
  const late = handover.dueLateAlerts(now);
  summary.late = await sendEach(late, mail.lateReturn, 'UPDATE bookings SET late_alerted = 1 WHERE id = ? AND late_alerted = 0');

  const staleBefore = time.addMinutes(now, -s.pending_alert_hours * 60).replace('T', ' ');
  const stale = db.prepare(`${withUser} WHERE b.status = 'pending' AND b.pending_alerted = 0 AND b.created_at <= ?`).all(staleBefore)
    .filter((b) => claim('UPDATE bookings SET pending_alerted = 1 WHERE id = ? AND pending_alerted = 0', b.id));
  if (stale.length) { await mail.pendingTooLong(stale); summary.alerts += 1; }
  // Still waiting at twice that time: a second, firmer reminder to every manager (pending_alerted 1 → 2).
  const staleTwice = time.addMinutes(now, -2 * s.pending_alert_hours * 60).replace('T', ' ');
  const ignored = db.prepare(`${withUser} WHERE b.status = 'pending' AND b.pending_alerted = 1 AND b.created_at <= ?`).all(staleTwice)
    .filter((b) => claim('UPDATE bookings SET pending_alerted = 2 WHERE id = ? AND pending_alerted = 1', b.id));
  if (ignored.length) { await mail.pendingTooLong(ignored, { again: true }); summary.alerts += 1; }

  const today = time.today();
  const expired = db.prepare("SELECT * FROM users WHERE status = 'active' AND license_expiry < ?").all(today)
    .filter((u) => claim("UPDATE users SET status = 'license_update' WHERE id = ? AND status = 'active'", u.id));
  for (const u of expired) audit(null, 'user.license_expired', 'user', u.id, u.license_expiry);
  if (expired.length) await mail.licensesExpiredAdmin(expired);

  const expiring = db.prepare(`SELECT * FROM users WHERE status = 'active' AND license_expiry >= ? AND license_expiry <= ?
    AND (license_warned_for IS NULL OR license_warned_for != license_expiry)`).all(today, time.addDays(today, s.license_warn_days));
  await sendEach(expiring, mail.licenseExpiring, `UPDATE users SET license_warned_for = license_expiry WHERE id = ?
    AND (license_warned_for IS NULL OR license_warned_for != license_expiry)`);

  // Rejected registrations: their license photos are deleted 30 days after the rejection (docs/privacy.md).
  const cutoff = time.stamp(new Date(Date.now() - 30 * 86400000));
  for (const u of db.prepare(`SELECT id, license_file, pending_license_file FROM users WHERE status = 'rejected' AND rejected_at < ?
    AND (license_file IS NOT NULL OR pending_license_file IS NOT NULL)`).all(cutoff)) {
    if (!claim("UPDATE users SET license_file = NULL, pending_license_file = NULL WHERE id = ? AND status = 'rejected'", u.id)) continue;
    for (const f of [u.license_file, u.pending_license_file]) if (f) storage.remove(f);
    audit(null, 'user.license_deleted', 'user', u.id, '30 ימים אחרי דחיית ההרשמה');
  }

  // Registrations nobody approved or rejected for 90 days: the account and its license photo are deleted (S-09,
  // docs/privacy.md). The dashboard lists them all along. Never an account with bookings, or a manager.
  const unhandledSince = time.stamp(new Date(Date.now() - 90 * 86400000));
  for (const u of db.prepare(`SELECT id, email, first_name, last_name, id_number, phone, license_file, pending_license_file FROM users WHERE status = 'pending' AND role = 'user'
    AND created_at < ? AND NOT EXISTS (SELECT 1 FROM bookings WHERE user_id = users.id)`).all(unhandledSince)) {
    if (!claim("DELETE FROM users WHERE id = ? AND status = 'pending'", u.id)) continue;
    for (const f of [u.license_file, u.pending_license_file]) if (f) storage.remove(f);
    require('./db').forgetIdentifiers(u);
    audit(null, 'user.pending_expired', 'user', u.id, '90 ימים בלי אישור או דחייה');
  }
  handover.purgeOldPhotos(); // pickup and return photos: a year after the return (docs/privacy.md)
  // The action log keeps two years.
  db.prepare('DELETE FROM audit_log WHERE at < ?').run(time.stamp(new Date(Date.now() - 730 * 86400000)));

  // Abandoned registration attempts: delete the kept license image too.
  for (const d of db.prepare('SELECT * FROM registration_drafts WHERE expires_at < ?').all(Date.now())) {
    storage.remove(d.license_file);
    db.prepare('DELETE FROM registration_drafts WHERE token_hash = ?').run(d.token_hash);
  }
  db.prepare('DELETE FROM password_resets WHERE expires_at < ?').run(Date.now());
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  db.prepare('DELETE FROM login_codes WHERE expires_at < ?').run(Date.now());
  db.prepare('DELETE FROM mail_daily WHERE day < ?').run(time.addDays(time.today(), -90));
  db.prepare('DELETE FROM error_log WHERE last_at < ?').run(`${time.addDays(time.today(), -30)} 00:00:00`);
  db.prepare('DELETE FROM error_handled WHERE handled_at < ?').run(`${time.addDays(time.today(), -30)} 00:00:00`);
  db.prepare('DELETE FROM request_stats WHERE hour < ?').run(`${time.addDays(time.today(), -30)} 00`); // a month of request times

  require('./errors').flush(); // repeats of an error held back in this process (errors.js), so the counts catch up
  const after = await mail.drainOutbox(); // anything that failed just now and is already due (none, normally)
  const ms = Date.now() - started;
  // One statement, one round trip to a hosted database.
  db.prepare(`INSERT INTO job_state (key, value) VALUES ('last_run', ?), ('last_run_by', ?), ('last_run_ms', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(time.stamp(), by, String(ms));
  return { ...summary, mail_sent: before.sent + after.sent, mail_failed: before.failed + after.failed, mail_waiting: after.waiting, ms };
}

function startJobs(intervalMs = 5 * 60000) {
  const tick = () => runJobs({ by: 'timer' }).catch((err) => { console.error('[jobs]', err); require('./errors').record(err, { where: 'jobs' }); });
  tick();
  return setInterval(tick, intervalMs);
}

module.exports = { runJobs, startJobs, lastRun };
