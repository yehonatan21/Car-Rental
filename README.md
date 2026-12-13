# Shared car booking system

A booking system for a shared car run by a gemach, a community or an organization: sign-up with approval of users and
driving licenses, an availability calendar, booking requests approved by a manager (or automatically), no double
bookings, e-mails and reminders, rules, and management of the car and its documents. The interface is in Hebrew,
right to left, and works on phones and computers.

Each client gets a site of its own, with its own database, address, branding and managers. One **console** manages all
the sites.

## Running it on your computer

Requires Node.js 22.13 or later, up to Node.js 26 (CI tests 22, 24 and 26; the sites run on 26).

- **Windows:** double-click `start.cmd`
- **Mac/Linux:** `./start.sh`

The script installs, creates demo data and opens **https://localhost:3000**. The first time, the browser warns about the
certificate: choose "Advanced" and then "Proceed". Sign in with `admin@example.org` / `Password1`.

## Where it runs

| | |
|---|---|
| **The sites** | Vercel: each client in a project of its own, with its database on Turso. Every push to `main` updates all the sites together ([docs/vercel.md](docs/vercel.md)) |
| **The console** | A separate Vercel project (`APP_MODE=master`): creating clients, signing in to any site as a manager, branding, pausing ([docs/master.md](docs/master.md)) |
| **Reminders and e-mails** | A cron-job.org job calls the console every 10 minutes, and it runs the jobs of all the sites ([docs/master.md](docs/master.md#the-scheduled-run-every-10-minutes)) |

## Documents

| Document | About |
|---|---|
| [docs/features.md](docs/features.md) | What the system does and how to manage it: users, bookings, the car, documents |
| [docs/configuration.md](docs/configuration.md) | Environment variables, signing in with Google, HTTPS |
| [docs/email-setup.md](docs/email-setup.md) | Setting up e-mail (SMTP), and what is sent when |
| [docs/development.md](docs/development.md) | Development: running, Wi-Fi and tunnels, tests, CI, how the code is laid out |
| [docs/new-client.md](docs/new-client.md) | Opening a new client from the command line (the console does the same with a form) |
| [docs/privacy.md](docs/privacy.md) | What personal data is kept, who sees it and when it is deleted |
| [docs/RELEASE_PLAN.md](docs/RELEASE_PLAN.md) | The release plan: what was done and what comes next |
| [docs/PRE_RELEASE_REVIEW.md](docs/PRE_RELEASE_REVIEW.md) | The pre-release review: what to fix, the tests added (100% line and branch coverage), bottlenecks |

> **Note:** the rules and the privacy policy are drafts. Update them to match the insurance arrangement and legal
> advice: the rules under "Rules" in the manager's interface, and the privacy policy in `src/routes/public.js`.
