'use strict';
// The manager's pages, one file per area (release plan R5.3). Registered in this order, as when they were one file.
const areas = ['dashboard', 'users', 'bookings', 'vehicle', 'settings'].map((name) => require(`./${name}`));

module.exports = (ctx) => {
  for (const register of areas) register(ctx);
};

// Shared with the master console's settings (routes/master.js).
module.exports.emailStatusCard = require('./settings').emailStatusCard;
module.exports.googleStatusCard = require('./settings').googleStatusCard;
