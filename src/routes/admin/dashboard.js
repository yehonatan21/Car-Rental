'use strict';
// Manager's dashboard: what waits for a decision, the coming bookings, licenses and the car's alerts.
const { db, getSettings, defaultVehicle, storageInfo } = require('../../db');
const time = require('../../time');
const config = require('../../config');
const bookings = require('../../bookings');
const { html, badge, icon, pageHead, VEHICLE_STATUS } = require('../../views/html');
const documents = require('../documents');
const handover = require('../../handover');
const { fullName, DASHBOARD_ROWS, bookingsTable } = require('./shared');

module.exports = ({ app, requireAdmin }) => {
  // ---------- Dashboard ----------
  app.get('/admin', requireAdmin, (req, res) => {
    const s = getSettings();
    const now = time.now();
    const today = time.today();
    const v = defaultVehicle();
    const pendingUsers = db.prepare("SELECT * FROM users WHERE status = 'pending' ORDER BY created_at").all();
    const pendingLicenses = db.prepare('SELECT * FROM users WHERE pending_license_file IS NOT NULL').all();
    const pendingBookings = db.prepare(`SELECT b.*, u.first_name, u.last_name FROM bookings b JOIN users u ON u.id = b.user_id
      WHERE b.status = 'pending' AND b.end_at > ? ORDER BY b.start_at`).all(now);
    const upcoming = db.prepare(`SELECT b.*, u.first_name, u.last_name FROM bookings b LEFT JOIN users u ON u.id = b.user_id
      WHERE b.status = 'approved' AND b.end_at > ? AND b.start_at < ? ORDER BY b.start_at`).all(now, time.addDays(today, 14) + 'T00:00');
    const licenses = db.prepare(`SELECT * FROM users WHERE status IN ('active','license_update') AND role = 'user'
      AND license_expiry <= ? ORDER BY license_expiry`).all(time.addDays(today, s.license_warn_days));
    const out = handover.outNow(); // picked up and not back, and the late ones (src/handover.js)
    const vehicleAlerts = [];
    if (v.status !== 'available') vehicleAlerts.push(`הרכב בסטטוס "${VEHICLE_STATUS[v.status]}"`);
    for (const [key, label] of [['insurance_renewal', 'חידוש ביטוח'], ['registration_renewal', 'חידוש רישיון רכב'], ['next_service', 'טיפול']]) {
      if (v[key] && v[key] <= time.addDays(today, 30)) vehicleAlerts.push(`${label}: ${time.fmt(v[key])}${v[key] < today ? ' (עבר!)' : ''}`);
    }
    for (const d of documents.expiringOtherDocuments(v.id)) {
      vehicleAlerts.push(`מסמך "${d.title || documents.DOC_KINDS[d.kind]}": בתוקף עד ${time.fmt(d.expires_at)}${d.expires_at < today ? ' (עבר!)' : ''}`);
    }

    res.page('לוח בקרה', html`
${pageHead('לוח בקרה', {
    iconName: 'dashboard', sub: 'מה מחכה לטיפול שלך היום.',
    actions: html`<a class="btn btn-primary" href="/admin/bookings/new">${icon('plus')} הזמנה ידנית</a> <a class="btn btn-light" href="/calendar">${icon('calendar')} יומן</a>`,
  })}
${storageInfo().perDeployment || storageInfo().kind === 'temporary' ? html`<div class="flash flash-error">
  <b>הנתונים לא נשמרים בין גרסאות:</b> הפריסה הזו משתמשת במסד נתונים ${storageInfo().kind === 'temporary' ? 'זמני' : 'שנוצר רק בשבילה'}.
  <a href="/admin/settings?tab=health">פרטים ותיקון</a></div>` : ''}
${bookings.vehicleReady(v) ? '' : html`<div class="flash flash-warning"><b>עוד לא הוזנו פרטי הרכב</b>, ולכן אי אפשר להזמין אותו.
  <a href="/admin/vehicle">להזנת פרטי הרכב</a></div>`}
${!config.smtp && (config.production || config.onVercel) ? html`<div class="flash flash-error">
  <b>מיילים לא נשלחים:</b> לא הוגדר שרת דואר (SMTP), ולכן מנהלים לא מקבלים הודעה על בקשות חדשות ומשתמשים לא מקבלים אישור הזמנה.
  <a href="/admin/settings?tab=integrations">להגדרה</a></div>` : ''}
<div class="stats">
  <a class="stat ${pendingUsers.length ? 'hot' : ''}" href="/admin/users?status=pending">${icon('userplus')}<b>${pendingUsers.length}</b><span>משתמשים ממתינים</span></a>
  <a class="stat ${pendingBookings.length ? 'hot' : ''}" href="/admin/bookings?status=pending">${icon('clock')}<b>${pendingBookings.length}</b><span>בקשות ממתינות</span></a>
  <a class="stat" href="/admin/bookings?status=approved">${icon('calendar')}<b>${upcoming.length}</b><span>הזמנות ב־14 הימים הקרובים</span></a>
  <a class="stat ${licenses.length ? 'warn' : ''}" href="/admin/users?status=license_update">${icon('id')}<b>${licenses.length}</b><span>רישיונות שפגו / עומדים לפוג</span></a>
</div>

<div class="grid2">
  <section class="card">
    <h2 class="section-title">${icon('clock')} בקשות הזמנה ממתינות</h2>
    ${bookingsTable(pendingBookings.slice(0, DASHBOARD_ROWS), { req })}
    ${pendingBookings.length > DASHBOARD_ROWS ? html`<p><a href="/admin/bookings?status=pending">לכל ${pendingBookings.length} הבקשות הממתינות</a></p>` : ''}
  </section>
  <section class="card">
    <h2 class="section-title">${icon('users')} משתמשים ורישיונות לבדיקה</h2>
    ${pendingUsers.length || pendingLicenses.length ? html`<ul class="plain">
      ${pendingUsers.slice(0, DASHBOARD_ROWS).map((u) => html`<li><a href="/admin/users/${u.id}">${fullName(u)}</a> – הרשמה חדשה (${time.fmt(u.created_at)})</li>`)}
      ${pendingUsers.length > DASHBOARD_ROWS ? html`<li><a href="/admin/users?status=pending">לכל ${pendingUsers.length} הנרשמים הממתינים</a></li>` : ''}
      ${pendingLicenses.map((u) => html`<li><a href="/admin/users/${u.id}">${fullName(u)}</a> – רישיון חדש לבדיקה</li>`)}
    </ul>` : html`<p class="empty">${icon('check', 28)}<span>אין פריטים לבדיקה.</span></p>`}
    ${licenses.length ? html`<h3>תוקף רישיונות</h3><ul class="plain">${licenses.slice(0, DASHBOARD_ROWS).map((u) => html`<li>
      <a href="/admin/users/${u.id}">${fullName(u)}</a> – ${time.fmt(u.license_expiry)} ${u.license_expiry < today ? badge('blocked', 'פג') : badge('pending', 'בקרוב')}</li>`)}</ul>` : ''}
  </section>
</div>
${out.length ? html`<section class="card ${out.some((b) => b.late) ? 'alert' : ''}" id="out">
  <h2 class="section-title">${icon('car')} ${out.some((b) => b.late) ? 'הרכב לא הוחזר בזמן' : 'הרכב בדרכים'}</h2>
  <ul class="plain">${out.map((b) => html`<li><a href="/admin/bookings/${b.id}">${b.first_name ? fullName(b) : `הזמנה #${b.id}`}</a>
    – ${b.picked_up_at ? `נאסף ${time.fmt(b.picked_up_at)}, ` : 'האיסוף לא נרשם, '}החזרה ${time.fmt(b.end_at)}
    ${b.late ? badge('rejected', 'באיחור') : ''} ${b.phone ? html`<a href="tel:${b.phone}" dir="ltr">${b.phone}</a>` : ''}</li>`)}</ul>
</section>` : ''}
${vehicleAlerts.length ? html`<div class="card alert"><h2 class="section-title">${icon('alert')} התראות רכב</h2><ul>${vehicleAlerts.map((a) => html`<li>${a}</li>`)}</ul><a href="/admin/vehicle">לניהול הרכב</a></div>` : ''}
<section class="card">
  <div class="page-head"><h2 class="section-title">${icon('calendar')} ההזמנות הקרובות</h2>
    <div class="page-actions"><a class="btn btn-light btn-sm" href="/admin/blocks/new">${icon('wrench', 16)} חסימת מועד</a> <a class="btn btn-light btn-sm" href="/calendar">ליומן</a></div></div>
  ${bookingsTable(upcoming.slice(0, DASHBOARD_ROWS))}
  ${upcoming.length > DASHBOARD_ROWS ? html`<p><a href="/admin/bookings?status=approved&from=${today}">לכל ${upcoming.length} ההזמנות הקרובות</a></p>` : ''}
</section>`);
  });

};
