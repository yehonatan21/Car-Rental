# Changelog

What changed in each release of the car rental app (every client site and the master console run the same code).
Releases follow the numbers in [docs/RELEASE_PLAN.md](docs/RELEASE_PLAN.md); each one is tagged `vX.Y.Z` on `main`,
which deploys every site at once.

## 2.4.2 (20/12/2026)

A short database interruption no longer fails a page, a safer folder for uploads on Vercel, and a faster scheduled run;
no new features. These changes reached the sites one by one between 07/12 and 20/12/2026.

### Security
- On Vercel, uploads (license photos) pass through a private temporary folder with a random name, made anew by each
  instance, instead of the fixed `/tmp/car-rental`, which someone else on the machine could have created first (CodeQL,
  "Insecure temporary file"). Each Vercel instance has its own `/tmp`, so the practical risk was low. Installations
  with a `data/` folder or `DATA_DIR` are unchanged.

### Fixed
- **A brief error from Turso's gateway** (502, 503 or 504) no longer fails the page: the step is tried once more after
  300 ms, on a new connection. A write is repeated only when the gateway says it never reached the database, and nothing
  is repeated inside a transaction. Such an error at start-up no longer stops the server; it connects on first use.

### Changed (faster)
- **The console's scheduled run** (`/internal/cron`): the sites are asked first and the console's own jobs run while
  they work; the alerts check the Turso and Vercel accounts at the same time as the sites, not after them. In a local
  measurement: 0.97 seconds instead of 1.48, and 1.60 instead of 2.82 when the alerts run too.
- The alerts read the Turso organization with a call that takes about 60 ms instead of 1.5 seconds, and on Vercel the
  check-in at `HEALTHCHECK_URL` is sent after the run's answer.
- Every site's scheduled jobs record their run in one database call instead of three.

### Changed (no visible change)
- **Node.js 22.13 to 26** (`engines` is now `>=22.13 <27`): Vercel no longer moves the sites to a new major version on
  its own, and CI also tests Node 26, the version the sites run on.
- **All the documentation is in English.** The default policy text (`src/default-policy.md`) stays in Hebrew, because
  the app shows it to its users.
- The test of the scheduled jobs on a normal server waits for the run to finish instead of a fixed 50 ms, which
  sometimes failed in CI. 622 tests.
- Dependencies: `@vercel/functions` 4.0.3 (a major version; it needs Node 22, already the minimum), `nodemailer` 10.6.7,
  `@simplewebauthn/server` 14.2.0, `eslint` 10.17.0 and `globals` 17.15.0 (both development only).

## 2.4.1 (06/12/2026)

A small fix, dependency updates and tests; no new features.

### Fixed
- A license upload with two files, or a file in the wrong field, said "up to 4 photos at a time" (the pickup and
  return form's message); it now says the upload failed.

### Changed (no visible change)
- **Tests cover 100% of branches** as well as lines (was 87%), and CI fails below either. Checks that could
  never fail were removed instead of tested (listed in the commit messages). 611 tests.
- The process-level error handlers of `npm start` are a function (`onProcessErrors` in `src/server.js`), so they are
  tested.
- Seven branches were covered only by chance (the day of the week, whether the next booking could be picked up
  yet, a short list of new registrations, how old the last scheduled run was, the Node version's branch
  counting), so CI could fail on an unrelated change; each now has a test of its own.
- Dependencies: `nodemailer` 10.6.2, `@vercel/functions` 3.12.0, `minimatch` 11.0.10 (Dependabot security update),
  `eslint` 10.16.0 (development only).

## 2.4.0 (02/12/2026)

Release plan R4 (pickup and return) and R5.1–R5.3 (structure).

### Added
- **Pickup and return of the car.** From an hour before a booking starts, the driver records the pickup (odometer,
  fuel, up to 4 photos, damage already there) and, at the end, the return (the same, and any damage to report), from
  "my bookings" or the personal area, phone first. A car picked up stays out until its return is recorded and can't be
  cancelled. 30 minutes late: an e-mail and a phone notification to the driver and to the managers, once. Damage
  reported at the return goes to the managers. The booking's page shows everything, with the photos; a manager can
  record a return there. The dashboard lists the cars out and late; the reports add distance driven and late returns.
- **Setting "every booking must be returned"** (Settings → Bookings and reminders, off by default): bookings never
  picked up also stay open until a return is recorded, and are reported late like the others.
- Photos of the car are kept a year after the return, and deleted at once with the driver's account (docs/privacy.md).
- Pickup and return forms: at most 20 submissions per person in 15 minutes, refused before any photo is received.
- Uploads: file types are looked up only among the accepted ones, and only files inside the uploads folder are opened
  or deleted (CodeQL).
- **Code scanning** (CodeQL) on every push, pull request and weekly.

### Changed (no visible change)
- **Numbered migrations** (`src/migrations`, recorded in `schema_migrations`) replace the fingerprint of `src/db.js`.
  An existing database runs 001 (the previous setup, idempotent) once and is marked as being at it; a current one
  still makes a single query at start. A new setting needs no migration (missing settings read as their default).
- **The manager's and the console's routes are split by area**: `src/routes/admin/` and `src/routes/master/`, one
  file per area, code moved unchanged.

## 2.3.2 (01/12/2026)

### Security
- The site's own admin pages: when no e-mail can be sent, the password link (adding a user with an invitation, "send
  reset link" on a user's card) is shown on a page of its own, with the way back to the user's card, instead of in the
  message carried to the next page in a cookie; the page isn't cached. The same as the console's (2.3.1).
- `cross-spawn` 7.1.2 (was 7.0.6: GHSA-ghv9-86vm-4v8m, critical, command injection on Windows only). It comes with
  `@vercel/functions` 3 and ESLint; the sites run on Linux, so they were not exposed. `npm audit`: 0 vulnerabilities.

### Changed
- The GitHub Actions backup schedule (`.github/workflows/jobs.yml`) is removed: the scheduled run is triggered every
  10 minutes by cron-job.org, with Vercel Cron once a day as the backup (docs/master.md, "The scheduled run"). The
  `CONSOLE_URL` variable and `CONSOLE_CRON_SECRET` secret in the repository's Actions settings are no longer used.

## 2.3.1 (01/12/2026)

### Security
- The page shown when a site can't start no longer shows the reason (it could name the database host or the site's
  variables); the reason and how to fix it are in the deployment's logs.
- The console connects to a client site only at the addresses it checked are public, so a host name that answers
  differently the second time can't send the management token to an internal address.
- A new console admin's password link, when no e-mail can be sent, is shown on the page only, not carried in a cookie.

### Changed
- `npm start` deployments: an exception nobody catches is logged and recorded, then the server exits so its
  supervisor starts a clean one, instead of running on in an unknown state. Vercel is not affected.
- The scheduled run is triggered every 10 minutes by a cron-job.org job; GitHub Actions' schedule, which GitHub ran
  only every few hours, stays as the backup (docs/master.md, "The scheduled run").

## 2.3.0 (30/11/2026)

Everything since 2.2: the pre-release review (100% test coverage, the bottlenecks it found), security and
accessibility rounds, passkeys, phone notifications, error reporting, monitoring in the console, and Google sign-in
for client sites with no manual setup.

### Added
- **Passkeys** (fingerprint, face, security key) for signing in, and confirming identity again before sensitive actions.
  Off unless `PASSKEYS=on`.
- **Manager levels**: owner, manager and view-only.
- **Phone notifications** (Web Push) next to the e-mails: approvals, rejections, cancellations, reminders, and new
  requests and registrations for managers.
- **Installable app** (PWA) on phones.
- **Requests nobody answers** cancel themselves at pickup time; booking times are picked from a time panel.
- **Error reporting**: each site records its server errors; the console lists them, alerts on new kinds, and marks them
  handled.
- **Console monitoring** (`/master/metrics`): accounts, usage, e-mail volume, scheduled jobs, per-site numbers, and
  visitors' request times per site (95th percentile, median, the database's share, over 24 hours).
- **Console alerts by e-mail** when a site or an account needs attention, and a check-in at `HEALTHCHECK_URL` after
  each scheduled run.
- **Google sign-in for client sites, automatic**: creating a site with shared Google sign-in (now ticked by default),
  or **Copy Google settings** on a client's page, sets the site's variables, lets the main site pass sign-ins on to it
  (`GOOGLE_RELAY_ALLOWED`) and rebuilds both. The console itself signs in through the main site's address.
- **Accessibility**: WCAG 2.1 AA / SI 5568 fixes, an accessibility statement, and form errors linked to their fields.
- `MAIL_CONCURRENCY` (default 4): how many e-mails the scheduled jobs send at once.

### Changed (faster)
- **My bookings**: the settings are read once per page instead of once per booking (5 queries instead of 43 for
  40 bookings), and the history comes 50 to a page.
- **Scheduled jobs** send their e-mails 4 at a time instead of one after another; each reminder is still claimed just
  before its own e-mail.
- **A visit no longer waits** for an overdue job run on Vercel (`waitUntil`).
- **Passwords are hashed off the main thread** in every request handler.
- **An index for every scheduled clean-up**: no job reads a whole table any more.
- **Site status** (asked by the console on every page): one statement for all its numbers instead of 26.
- **Stored files are streamed** (license photos, vehicle documents, logo): at most one 1 MB chunk in memory.
- **Console client list** reuses a site's status for 30 seconds.
- **Sign-in** makes 8 queries instead of 10; the policy check is one query.
- **Error storms**: one write per kind of error, repeats counted in memory and written together.
- **Cold start** about 40% faster: the passkey library loads on first use.
- **Deleting a user** clears their details from the action log in one pass instead of four.
- Performance round: indexes, faster reports, paging, a lighter calendar, CDN caching.

### Fixed
- `npm start` on a port already in use crashed with an unrelated `TypeError`; it now prints the real error.
- A database setup statement the hosted database interrupts is tried again (up to 3 times) instead of failing the
  start.
- The hosted database: a stale connection no longer fails the scheduled jobs.
- Stored files: downloads from the hosted database work again (libsql returns `ArrayBuffer`s).
- Shared Google sign-in for a new client pointed it at the console's own, unregistered address.
- **Outage, 30/11/2026, about 7 minutes:** every site answered 503 after `web-push` 4 was deployed: it is an ES module
  only, and Node on Vercel refused to `require()` it. Reverted at once (#36), then brought back loaded with `import()`
  (#37), with a test that the app never `require()`s an ES module, run the way Vercel runs it.

### Security
- Fixes S-01 to S-11 from the security report, and the gaps from the external review: deleted users are forgotten,
  the console signs in by form post, database keys expire and can be replaced from the console.

### Dependencies
- `@simplewebauthn/server` 14, `web-push` 4, `@vercel/functions` 3, `nodemailer` 10.6.1.

### Development
- Tests cover 100% of lines, and CI fails below that (was 80%).
- CI runs every test against a hosted-style database (sqld) as well, plus the concurrency test.

## 2.2.0 (19/11/2026): Simplify and report (release plan R6)
- Vercel only: the Docker image, SSH deployment and their files are gone; shorter README, details in `docs/`.
- Reports for managers: utilization, booked hours, idle days, busiest times, approval turnaround, cancellations.
- The old two-step verification columns are dropped.

## 1.3.0 (19/11/2026): Booking rules that match reality (release plan R3)
- A car in service can't be booked or approved; its booked trips are listed so the manager can call those people.
- No placeholder car on a first start: booking stays closed until a manager enters the car.
- Escalation e-mails for requests nobody handles.

## 1.2.0 (19/11/2026): Security hardening, round 2 (release plan R2)
- CSRF checks on file uploads, limits on where the console sends its tokens, the Google relay only to known sites,
  throttled and type-checked registration uploads, and the low findings (SEC-004 to SEC-014).

## 1.1.0 (19/11/2026): Reminders that always go out (release plan R1)
- A scheduled run every 10 minutes, independent of visits, for every site through the console.
- An e-mail outbox with retries: a failed e-mail is sent again later, never lost, never twice.

## 1.0.0
- The booking system (Hebrew, RTL): registration with a driver's license, booking requests and approvals, a calendar,
  e-mail reminders, Google sign-in, vehicle documents.
- One app per client, managed from the master console; hosted on Vercel with a Turso database.
