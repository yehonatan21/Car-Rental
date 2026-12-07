# Development

## Running

```bash
npm install
cp .env.development.example .env
npm run seed       # demo data
npm run dev        # https://localhost:3000, reloads on every save
```

Or with a double-click: `start.cmd` (Windows) / `./start.sh` (Mac/Linux).

- Without SMTP, e-mails are not sent but saved as `.eml` files in `data/outbox`, and sign-in codes and reset links are
  printed in the server window.
- **Demo users** (password `Password1`): `admin@example.org` (manager), `noa@example.org` and `yossi@example.org`
  (active), `roni@example.org` (waiting for approval), `michal@example.org` (expired license).
- **HTTPS in development:** the server serves HTTPS itself, with a self-signed certificate created in `data/certs`. To
  avoid the browser's warning: [mkcert](https://github.com/FiloSottile/mkcert)
  (`mkcert -install && mkcert localhost 127.0.0.1`), then `HTTPS_CERT_FILE` and `HTTPS_KEY_FILE` in `.env`.

## Devices on the same Wi-Fi

1. At startup the network address is shown, e.g. `Network: https://192.168.1.23:3000`.
2. **Windows, once:** double-click `allow-wifi.cmd`. It opens port 3000 in the firewall for private networks only.
   The Wi-Fi network must be set as "Private".
3. On the phone, open the address and accept the certificate warning. The certificate includes the computer's IP
   addresses.

## A temporary link from the internet (Cloudflare Tunnel)

```bash
winget install --id Cloudflare.cloudflared     # once (macOS: brew install cloudflared)
npm run tunnel                                 # in another window, while the app runs
```

An address `https://<random>.trycloudflare.com` is shown, which works as long as both windows are open. The command
refuses to publish the site while a user still has the demo password `Password1`. For links in e-mails to point to
that address: `BASE_URL=<the address>` in `.env`.

## Commands

| Command | Description |
|---|---|
| `npm run dev` | Development server with reloading |
| `npm run seed` | Demo data (only on an empty database; `-- --force` to add it anyway; blocked in production) |
| `npm run lint` | ESLint |
| `npm test` | All the tests (unit and end-to-end) |
| `SQLD_BIN=/path/to/sqld npm run test:libsql` | All the tests against a libSQL server (what Turso runs) instead of a local file |
| `npm run test:race` | Two server processes on the same database: two managers approving at the same moment (runs separately, see below) |
| `npm run test:coverage` | The tests with a coverage report (fails below 100% of lines or branches) |
| `npm run create-admin -- --email … --password …` | Create a manager, or make an existing user a manager |
| `npm run new-client -- …` | Open a new client on Turso and Vercel ([new-client.md](new-client.md)) |

`test:race` runs two servers at once. Run together with everything else, it loads the computer and makes other tests
fail on timing, so it runs on its own, in CI too.

## Branches and CI

| Branch | Role |
|---|---|
| `dev` | Day-to-day work. Vercel does not build it ([vercel.md](vercel.md)) |
| `main` | The version every client runs. Every push is built in every client's Vercel project |

`.github/workflows/ci-cd.yml` runs on pushes to `main`/`dev` and on pull requests: ESLint, all the tests on Node 22 and
24 (with the coverage threshold), all the tests against libSQL, and the concurrency test. Deploying is Vercel's job and
does not happen here. The reminders are scheduled by a cron-job.org job that calls the console every 10 minutes
(GitHub Actions runs schedules only when it has room, in practice every few hours, so it is not used for this). See
[master.md](master.md#the-scheduled-run-every-10-minutes).

## How the code is laid out

```
src/
  server.js        Express: security (CSP, CSRF, file checks), sessions, scheduled jobs
  config.js        Environment variables
  db.js            The database, settings, rules; runs new migrations at startup
  migrations/      The database schema: 001_initial, 002_booking_handover, … (the rules are in migrations/index.js)
  driver.js        Local node:sqlite, or libsql against Turso, behind the same interface
  bookings.js      Booking rules: overlaps, buffer time, car in service, approval (and auto-approval)
  handover.js      Pickup and return: mileage, fuel, photos, damage, late returns
  auth.js          Passwords, sessions, one-time codes, rate limiting
  mail.js          The e-mail templates and the retry queue (mail_outbox)
  jobs.js          Reminders, alerts, license expiry, clean-up, retries
  master.js        The console: the list of clients and the connection to each site
  provision.js     Creating a client's database and Vercel project
  timing.js        Server-Timing and logging slow requests
  routes/          public, user, handover, documents, manage (the API of a client site);
                   admin/ and master/ (the console): a file per area, and index.js that registers them
  views/           HTML templates (automatic escaping), calendar, the names of actions in the log
public/            CSS and JS (enhancements only: everything works without JavaScript)
scripts/           seed, create-admin, new-client, tunnel, vercel-ignore-build
test/              unit, e2e, race (concurrency), fixtures
docs/              The documents; archive/ for old analyses
```
