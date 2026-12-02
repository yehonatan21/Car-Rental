'use strict';
// Pickup and return (release plan R4): the driver records when they took the car and when they brought it back, with
// the odometer, the fuel, photos and any damage. A booking picked up and not yet returned is "out" (derived from the
// two times; the booking stays 'approved' until it is returned, and then becomes 'completed').
//
// Only bookings that were picked up are followed up by default. With the setting handover_required, every approved
// booking must be returned through this flow: one never picked up is not closed when its time ends, and is reported
// late like the others (a manager can record the return from the booking's page).
const { db, transaction, audit, getSettings } = require('./db');
const time = require('./time');
const storage = require('./storage');
const { BookingError, getBooking } = require('./bookings');

/** A pickup can be recorded from this long before the booking starts. */
const EARLY_PICKUP_MINUTES = 60;
/** A car not back this long after its booking ended is late: the managers and the driver are told. */
const LATE_AFTER_MINUTES = 30;
/** Fuel as the gauge shows it, in quarters. */
const FUEL_LEVELS = { 0: 'ריק', 25: 'רבע', 50: 'חצי', 75: 'שלושה רבעים', 100: 'מלא' };
const ODOMETER_MAX = 2000000;

const isOut = (b) => Boolean(b.picked_up_at && !b.returned_at);

/** What this person may record for this booking now: 'pickup', 'return', or null (with the reason, for the page). */
function nextStep(b, actor, now = time.now()) {
  if (!b || b.kind !== 'booking' || b.status !== 'approved' || b.returned_at) return { step: null };
  const isAdmin = actor.role === 'admin';
  if (!isAdmin && b.user_id !== actor.id) return { step: null };
  if (isOut(b)) return { step: 'return' };
  if (now < time.addMinutes(b.start_at, -EARLY_PICKUP_MINUTES)) {
    return { step: null, reason: `אפשר לרשום את איסוף הרכב החל מ־${time.fmt(time.addMinutes(b.start_at, -EARLY_PICKUP_MINUTES))}` };
  }
  // A manager can always record a return (also one never picked up, under handover_required); a driver who forgot to
  // record the pickup and whose booking has ended goes straight to the return.
  if (now >= b.end_at) return { step: 'return' };
  return { step: 'pickup' };
}

function readOdometer(v, { required = true } = {}) {
  const s = String(v ?? '').replace(/[,\s]/g, '');
  if (!s) {
    if (required) throw new BookingError('יש להזין את קריאת מד הקילומטרים');
    return null;
  }
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0 || n > ODOMETER_MAX) throw new BookingError('קריאת מד הקילומטרים צריכה להיות מספר שלם (ק״מ)');
  return n;
}

function readFuel(v) {
  const n = Number(v);
  if (!(String(v ?? '') in FUEL_LEVELS) || !Number.isInteger(n)) throw new BookingError('יש לבחור את מצב הדלק');
  return n;
}

const noteOf = (v) => String(v ?? '').trim().slice(0, 1000);

function check(bookingId, actor, step) {
  const b = getBooking(Number(bookingId));
  if (!b) throw new BookingError('ההזמנה לא נמצאה');
  const next = nextStep(b, actor);
  if (next.step !== step) {
    throw new BookingError(next.reason || (step === 'pickup'
      ? (isOut(b) ? 'הרכב כבר נאסף בהזמנה זו' : 'אי אפשר לרשום איסוף להזמנה זו')
      : (b.returned_at ? 'הרכב כבר הוחזר בהזמנה זו' : 'אי אפשר לרשום החזרה להזמנה זו')));
  }
  return b;
}

/** Keeps the uploaded photos (multer's req.files) of one stage of a booking. */
function keepPhotos(bookingId, stage, files, actorId) {
  const insert = db.prepare('INSERT INTO booking_photos (booking_id, stage, file, mime, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  for (const f of files || []) {
    storage.keep(f);
    insert.run(bookingId, stage, f.filename, f.mimetype, actorId, time.stamp());
  }
}

/** Records the pickup. Throws BookingError (the photos are then discarded by the caller). */
function pickUp(bookingId, actor, body, files = []) {
  const odometer = readOdometer(body.odometer);
  const fuel = readFuel(body.fuel);
  const note = noteOf(body.note);
  const b = transaction(() => {
    const found = check(bookingId, actor, 'pickup');
    const r = db.prepare(`UPDATE bookings SET picked_up_at = ?, odometer_start = ?, fuel_start = ?, damage_note = ?
      WHERE id = ? AND picked_up_at IS NULL AND returned_at IS NULL AND status = 'approved'`)
      .run(time.stamp(), odometer, fuel, note ? `באיסוף: ${note}` : null, found.id);
    if (r.changes !== 1) throw new BookingError('הרכב כבר נאסף בהזמנה זו');
    db.prepare('INSERT INTO booking_history (booking_id, from_status, to_status, actor_id, note, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(found.id, 'approved', 'approved', actor.id, `הרכב נאסף · ${odometer.toLocaleString('he-IL')} ק״מ · דלק: ${FUEL_LEVELS[fuel]}`, time.stamp());
    return found;
  });
  keepPhotos(b.id, 'pickup', files, actor.id);
  audit(actor.id, 'booking.pickup', 'booking', b.id, `${odometer} ק״מ`);
  return getBooking(b.id);
}

/** Records the return and closes the booking. Throws BookingError. */
function returnCar(bookingId, actor, body, files = []) {
  const odometer = readOdometer(body.odometer, { required: actor.role !== 'admin' });
  const fuel = body.fuel === undefined || body.fuel === '' ? (actor.role === 'admin' ? null : readFuel(body.fuel)) : readFuel(body.fuel);
  const damage = noteOf(body.damage);
  const b = transaction(() => {
    const found = check(bookingId, actor, 'return');
    if (odometer != null && found.odometer_start != null && odometer < found.odometer_start) {
      throw new BookingError(`הקריאה נמוכה מזו שנרשמה באיסוף (${found.odometer_start.toLocaleString('he-IL')} ק״מ)`);
    }
    const note = [found.damage_note, damage ? `בהחזרה: ${damage}` : ''].filter(Boolean).join('\n') || null;
    const r = db.prepare(`UPDATE bookings SET returned_at = ?, odometer_end = ?, fuel_end = ?, damage_note = ?, status = 'completed'
      WHERE id = ? AND returned_at IS NULL AND status = 'approved'`).run(time.stamp(), odometer, fuel, note, found.id);
    if (r.changes !== 1) throw new BookingError('הרכב כבר הוחזר בהזמנה זו');
    const km = odometer != null && found.odometer_start != null ? odometer - found.odometer_start : null;
    const by = actor.id === found.user_id ? '' : ' (נרשם על ידי מנהל)';
    db.prepare('INSERT INTO booking_history (booking_id, from_status, to_status, actor_id, note, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(found.id, 'approved', 'completed', actor.id, ['הרכב הוחזר' + by, km != null ? `${km.toLocaleString('he-IL')} ק״מ` : '',
        fuel != null ? `דלק: ${FUEL_LEVELS[fuel]}` : '', damage ? 'דווח על נזק' : ''].filter(Boolean).join(' · '), time.stamp());
    return found;
  });
  keepPhotos(b.id, 'return', files, actor.id);
  audit(actor.id, 'booking.return', 'booking', b.id, damage ? 'עם דיווח על נזק' : null);
  return { booking: getBooking(b.id), damage, late: time.now() > b.end_at };
}

/** The photos of a booking, by stage. */
function photos(bookingId) {
  return db.prepare('SELECT * FROM booking_photos WHERE booking_id = ? ORDER BY stage DESC, id').all(bookingId);
}

/** Removes a booking's stored photo files (before the booking, or its user, is deleted). */
function removePhotos(where, ...params) {
  for (const p of db.prepare(`SELECT file FROM booking_photos WHERE booking_id IN (SELECT id FROM bookings WHERE ${where})`).all(...params)) {
    storage.remove(p.file);
  }
}

/** The SQL condition for a booking that should be back and is not (for the jobs and the dashboard). */
function lateCondition(settings = getSettings()) {
  return `b.status = 'approved' AND b.kind = 'booking' AND b.returned_at IS NULL
    AND (b.picked_up_at IS NOT NULL${settings.handover_required ? ' OR 1' : ''})`;
}

/** Bookings out now (picked up, not returned), and those late, with their driver: for the dashboard. */
function outNow() {
  const s = getSettings();
  const lateBefore = time.addMinutes(time.now(), -LATE_AFTER_MINUTES);
  return db.prepare(`SELECT b.*, u.first_name, u.last_name, u.phone, (b.end_at <= ?) AS late FROM bookings b LEFT JOIN users u ON u.id = b.user_id
    WHERE ${lateCondition(s)} AND (b.picked_up_at IS NOT NULL OR b.end_at <= ?) ORDER BY b.end_at`).all(lateBefore, lateBefore);
}

/** Bookings late enough to tell about and not told about yet (claimed one by one by the jobs). */
function dueLateAlerts(now = time.now()) {
  return db.prepare(`SELECT b.*, u.first_name, u.last_name, u.email, u.phone, v.plate, v.make, v.model
    FROM bookings b LEFT JOIN users u ON u.id = b.user_id JOIN vehicles v ON v.id = b.vehicle_id
    WHERE ${lateCondition()} AND b.late_alerted = 0 AND b.end_at <= ?`).all(time.addMinutes(now, -LATE_AFTER_MINUTES));
}

/** Handover photos are kept for a year after the return, then deleted (docs/privacy.md). Returns how many. */
function purgeOldPhotos() {
  const before = time.stamp(new Date(Date.now() - 365 * 86400000));
  const old = db.prepare(`SELECT p.id, p.file FROM booking_photos p JOIN bookings b ON b.id = p.booking_id
    WHERE b.returned_at IS NOT NULL AND b.returned_at < ?`).all(before);
  for (const p of old) {
    storage.remove(p.file);
    db.prepare('DELETE FROM booking_photos WHERE id = ?').run(p.id);
  }
  return old.length;
}

module.exports = {
  EARLY_PICKUP_MINUTES, LATE_AFTER_MINUTES, FUEL_LEVELS, isOut, nextStep, pickUp, returnCar, photos, removePhotos,
  lateCondition, outNow, dueLateAlerts, purgeOldPhotos,
};
