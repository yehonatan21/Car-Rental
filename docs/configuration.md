# Configuration

## Environment variables

On Vercel: Settings → Environment Variables. On your computer: a `.env` file (see `.env.example`), loaded automatically.

| Variable | Description |
|---|---|
| `BASE_URL` | The public address, for links in e-mails, e.g. `https://car.example.org`. Set automatically on Vercel |
| `TURSO_DATABASE_URL` / `LIBSQL_URL`, `TURSO_AUTH_TOKEN` / `LIBSQL_AUTH_TOKEN` | The hosted database. **Required on Vercel**, otherwise nothing is saved |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first manager, created at startup if missing (the password is optional) |
| `CRON_SECRET` | The key for `/internal/cron` (the reminders). On the console: the same value as in the `Authorization: Bearer …` header of the cron-job.org job |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_FROM_NAME` | Sending e-mail ([email-setup.md](email-setup.md)). The console copies its own to sites that have none |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Signing in with Google (below) |
| `GOOGLE_RELAY_URL` / `GOOGLE_RELAY_ALLOWED` | Signing in with Google through another site's callback address / the sites it may pass the answer to |
| `MANAGE_TOKEN` | A client site's management key (the console sets it). Without it the site has no central management |
| `APP_MODE=master` | This deployment is the console ([master.md](master.md)) |
| `MASTER_CONSOLE=true` | The console inside a regular site, for the head manager only |
| `APP_NAME`, `BRAND_COLOR`, `CONTACT_EMAIL`, `CONTACT_PHONE`, `WELCOME_TEXT` | The initial branding. The site's manager changes it under Settings → Organization and branding |
| `MAIL_DAILY_LIMIT` | Console: how many recipients a day the shared mailbox allows (default 500, like Gmail). Monitoring warns from 80% |
| `MAIL_CONCURRENCY` | How many e-mails the scheduled jobs (reminders and retries) send at once (default 4, between 1 and 10). Too many connections at once are blocked by providers such as Gmail |
| `HEALTHCHECK_URL` | Console: a check URL on healthchecks.io (or similar). After every scheduled run the console reports to it; if the reports stop, the service alerts. A run in which a site did not answer reports `/fail` |
| `ALERT_EMAIL` | Console: where to e-mail alerts (comma-separated addresses). Default: the console's active managers. `off` turns it off |
| `VERCEL_LIMITS` | Console: Vercel's monthly limits for monitoring, as JSON (e.g. after moving to Pro). Default: the Hobby limits |
| `PASSKEYS=on` | Turns on passkeys. **Off by default for now**: no one is asked for a passkey, and their screens are hidden |
| `CONSOLE_PASSKEY` | Only with `PASSKEYS=on`: `required` (the default in production) or `optional`, whether the console requires a passkey from its managers |
| `PASSKEY_RESET=<e-mail>` | One-off: removes this account's passkeys at the next startup (e.g. the head manager lost their device). Delete it after use |
| `ADMIN_SECOND_STEP=false` | Turns off the e-mailed code managers get after their password (works only when SMTP is set). Not recommended |
| `VERCEL_ANALYTICS=true` | Vercel's page-view statistics, after Analytics → Enable in the project ([vercel.md](vercel.md)). Off by default |
| `APP_TIMEZONE` | The time zone (default `Asia/Jerusalem`, also when the server runs in UTC) |
| `PORT`, `DATA_DIR` | Running locally: the port (3000) and the data folder (`./data`) |
| `HTTPS`, `HTTPS_CERT_FILE`, `HTTPS_KEY_FILE` | Running locally: HTTPS from the server itself (the default in development). On Vercel, HTTPS is in front of the app |

**HTTPS in production:** Vercel serves HTTPS. The app redirects to HTTPS any request that did not arrive that way
(except `/healthz`), sends HSTS and marks the session cookie `Secure`.

## Signing in with Google

When `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set, a "Sign in with Google" button appears.

- **An existing user** signs in with a Google account whose address matches their record. The account is linked automatically.
- **A new user** reaches the sign-up form with their name and e-mail from Google, and adds their ID number, phone and license.

**Setup (once):**
1. [Google Cloud Console](https://console.cloud.google.com/): create a project.
2. **OAuth consent screen**: choose **External**. In **Testing** mode only **Test users** can sign in. To open it to everyone: **Publish app**.
3. **Credentials → OAuth client ID → Web application**. Under **Authorized redirect URIs** add
   `https://<site address>/auth/google/callback` (and in development `https://localhost:3000/auth/google/callback`).
4. Copy the Client ID and secret into the environment variables.

A client site does not need its own registration with Google: with `GOOGLE_RELAY_URL` it signs in through the main
site's callback address, which passes the answer on only to sites in `GOOGLE_RELAY_ALLOWED` (or in the console's list
of clients).

**Checking:** under Settings → E-mail and sign-in there is a "Sign in with Google" panel: what is set, the exact
addresses for Google Cloud and the last error.

| What you see | Cause and fix |
|---|---|
| No Google button | `GOOGLE_CLIENT_ID` or `GOOGLE_CLIENT_SECRET` is missing, or there was no Redeploy / restart |
| "Available at…" instead of a button | The site was opened at an address other than `BASE_URL`. Open the address in the message |
| `redirect_uri_mismatch` | Authorized redirect URIs must contain exactly the address shown in the settings panel |
| "Access blocked" | The consent screen is in Testing: add the account to **Test users**, or **Publish app** |
