'use strict';
// Migration 002: pickup and return (release plan R4). A booking is picked up (picked_up_at, with the odometer and fuel
// at that moment) and returned (returned_at, the same, plus a damage note); photos taken at either moment are kept in
// booking_photos, the file itself in the existing storage (src/storage.js). "Picked up and not yet returned" is
// derived from the two times, so the bookings table's status check needs no rebuild.
module.exports = function up(setup, { addColumn }) {
  addColumn('bookings', 'picked_up_at', 'TEXT');
  addColumn('bookings', 'odometer_start', 'INTEGER');
  addColumn('bookings', 'fuel_start', 'INTEGER');
  addColumn('bookings', 'returned_at', 'TEXT');
  addColumn('bookings', 'odometer_end', 'INTEGER');
  addColumn('bookings', 'fuel_end', 'INTEGER');
  addColumn('bookings', 'damage_note', 'TEXT');
  addColumn('bookings', 'late_alerted', 'INTEGER NOT NULL DEFAULT 0');
  setup.exec(`
  CREATE TABLE IF NOT EXISTS booking_photos (
    id INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('pickup','return')),
    file TEXT NOT NULL,
    mime TEXT NOT NULL,
    uploaded_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS booking_photos_booking ON booking_photos(booking_id, stage);
  -- Bookings picked up and not yet returned: the late-return check and the dashboard's list (src/jobs.js).
  CREATE INDEX IF NOT EXISTS bookings_out ON bookings(returned_at, picked_up_at);
  `);
};
