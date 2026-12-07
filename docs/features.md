# What the system does

## For users
- **Sign-up:** all the fields, a check digit test for the ID number, a photo of the license (an image or a PDF, checked
  to really be one), its expiry, accepting the rules and the privacy policy. A password, a one-time code by e-mail, or
  Google. After an error in the form the photo and password are kept, so there is no need to enter them again.
- **Personal area:** details, updating the phone, a new license (waiting for approval; the old one stays in use),
  status, bookings and cancelling them, the rules, and the car's documents marked "visible to drivers".
- **Calendar:** day, week and month. Users see "taken" without the booker's details. Clicking a free slot opens a
  request.
- **Booking:** pickup, return (DD/MM/YYYY, 24 hours), purpose, notes; live availability while choosing.
- **Picking up and returning the car:** from the hour before the booking starts a "Pick up the car" button appears (in
  My bookings and in the personal area). The driver records the mileage, fuel (empty to full), up to 4 photos from the
  camera and any existing damage. At the end: "Return the car" with the same details and a damage report (the managers
  are notified). A booking whose car was picked up cannot be cancelled, and it stays open until the return is
  recorded.
- **An app on the phone (PWA):** every site can be installed on the home screen, with the site's name and an icon in
  its color, and opens full screen. The personal area offers to install it (a button on Android, instructions for "Add
  to Home Screen" on iPhone). Shortcuts: New booking, My bookings. Without a connection, a "No internet connection" page
  is shown. Only the style files, the icons and the "no connection" page are kept on the phone; the pages themselves
  (with the personal information) always come from the server. The icons are made from `public/favicon.svg`
  (`node scripts/make-icon-templates.js` after changing it).
- **Phone notifications (Web Push):** each person turns them on in the personal area, for each device separately (on
  iPhone only from the installed app). They are sent together with the e-mails, not instead of them: to the user —
  approval, rejection and cancellation by a manager, reminders to pick up and return; to managers — a new booking
  request, a new user, and requests waiting a long time. The message is encrypted for the device (Google's/Apple's
  notification service cannot read it) and has no ID number or personal details beyond the title. Signing out on the
  phone turns its notifications off; "Sign out of all devices" (a password reset, blocking) turns them off on every
  device. The encryption keys (VAPID) are created by each site on its own and kept in the database.

## For managers
- **Dashboard:** what is waiting to be handled, with approve and reject right in the row; upcoming bookings; licenses;
  car alerts; **the car is out** and **late returns** (with the driver's phone).
- **Pickup and return:** on the booking's page — the mileage, fuel, photos and damage from the pickup and the return,
  and recording a return by a manager. A car not returned 30 minutes after the time: an e-mail and a notification to
  the driver and the managers, once. Under Settings → Bookings and reminders: **"Every booking's return must be
  recorded"** — then a booking without a recorded pickup also stays open until the return is recorded, and is reported
  as late.
- **Booking requests:** approve or reject from the dashboard, from the bookings list, or from the window that opens from
  a booking in the calendar. Every approval is checked again in a transaction, so two overlapping bookings are not both
  approved even when two managers approve at the same moment.
- **Auto-approval** (Settings → Bookings and reminders): a request with nothing in its way is approved at once. A request
  competing with someone else's request is left to a manager.
- **Users:** search, a user card, viewing the license (recorded in the log), approve, reject, block, ask for a new
  license, make a manager, a password reset link or setting a new password, **adding a user** without self sign-up, and
  **deleting a user** (with a double confirmation).
- **Car:** details, insurance, inspection and service dates (an alert 30 days before), instructions for the driver in the
  approval e-mail, the car's documents. The status **In service** or **Out of use** blocks new bookings, and shows the
  approved bookings worth updating. A new site opens for bookings only after the license plate number is entered.
- **Rules:** editing with versions, recording consent (time, version, IP), asking to accept again after a substantial
  change.
- **Reports** (Settings → Reports): the car's utilization, days without use, hours of use by day and by hour, response
  time to requests, rejected or cancelled requests, blocked time, the most active users, kilometers driven and late
  returns (from the recorded returns), for a chosen period.
- **Activity log:** who did what and when, in Hebrew and by name. Kept for two years.
- **Securing managers' sign-in:** after the password a code is sent by e-mail (when SMTP is set); signing in with Google
  is enough by itself. A manager's session ends after 8 hours without activity, a user's after 14 days. Common
  passwords (like `Password1`) or ones containing the name or e-mail are refused.
- **Passkeys – off for now** (turn them on with `PASSKEYS=on`): a manager adds one under Personal area → Password and
  security (fingerprint / face recognition / security key). Once there is a passkey, every sign-in to the account (by
  password, code or Google) requires it too. **Required on the console.** A lost device: the site's owners (or the head
  manager on the console) remove the passkeys from the manager's card.
- **Manager levels:** *owners* (only they appoint and remove managers, change permissions, delete users, set another
  manager's password and remove passkeys), *manager* (everything else), *view only* (sees everything and changes
  nothing). As long as no owners are set, every manager acts as an owner.
- **Confirming identity before a sensitive action:** deleting a user or a client, a password for someone else, changing
  managers and removing passkeys ask to confirm again (passkey, password or e-mailed code) if the last confirmation was
  more than 10 minutes ago.
- **Accessibility** (WCAG 2.1 AA / Israeli Standard 5568): an accessibility statement at `/accessibility`, linked from
  every page. The accessibility coordinator's details are filled in under Settings → Organization and branding; until
  then the statement shows "to be completed".
- **System health** (Settings): when the reminders ran, e-mails waiting or failed (with a retry), the version and the
  database.

## E-mails and reminders
- Approval, rejection and cancellation of bookings, to the user and to all the managers, with a calendar invitation
  (`.ics`).
- Reminders before pickup and before return, an alert to managers about a request waiting a long time, and a second
  reminder after twice that time.
- Pickup and return: a late return (to the driver and the managers), a damage report (to the managers).
- License expiry: a reminder to the user, and on expiry a move to "Waiting for a license update" and a message to the
  managers.
- An e-mail that failed is retried automatically, and is sent only once.

## Default decisions
1. **One car.** The data model supports several cars (`vehicle_id`); there is no interface for choosing.
2. **Open sign-up**, and every new user needs a manager's approval.
3. **Every booking needs approval**, unless auto-approval is on. A manager's manual booking is approved at once.
4. **Self-cancellation:** a waiting request at any time, an approved booking up to 24 hours before (in the settings).
5. **Limits:** up to 168 hours per booking and up to 3 open bookings per user (in the settings; 0 = no limit).
6. **No payments**, no check of age or driving experience.

## Not included (yet)
Choosing among several cars, SMS/WhatsApp.
