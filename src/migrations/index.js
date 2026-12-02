'use strict';
// The database's numbered migrations (release plan R5.1), applied in order by src/db.js and recorded in
// schema_migrations. A database records the highest version it has; a start that finds it current runs none.
//
// Rules for a new migration:
// - Add a file NNN_name.js exporting up(setup, helpers) and list it below, with the next number. Never edit or
//   renumber one that has shipped: databases that already ran it will not run it again.
// - Make every step idempotent (IF NOT EXISTS, helpers.addColumn, updates and inserts that skip what is done): on
//   Vercel several instances can start on the same database at the same moment and both run it.
// - Only add (tables, columns, indexes). Dropping or renaming something the previous version still reads waits for
//   the release after, so an instance still running the old code during a deploy never meets a missing column.
// - A new setting needs no migration: getSettings() falls back to DEFAULT_SETTINGS.
module.exports = [
  { version: 1, name: 'initial', up: require('./001_initial') },
  { version: 2, name: 'booking_handover', up: require('./002_booking_handover') },
];
