'use strict';
// Preloaded (node -r) into a server started as `node src/server.js`: SIGTERM ends it with a normal exit (so the test
// runner's coverage data is written). Once the server is up, FAULTS=rejection raises an unhandled rejection, which the
// server must log and survive; FAULTS=error throws an exception nobody catches, which it must log and exit on.
process.on('SIGTERM', () => process.exit(0));
if (process.env.FAULTS === 'rejection') {
  setTimeout(() => {
    Promise.reject(new Error('stray rejection'));
    setTimeout(() => process.stdout.write('STILL RUNNING\n'), 100);
  }, 300);
}
if (process.env.FAULTS === 'error') setTimeout(() => { throw new Error('stray error'); }, 300);
