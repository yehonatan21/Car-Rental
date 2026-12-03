'use strict';
// Helpers shared by the manager's pages (src/routes/admin/*).
const { db } = require('../../db');
const time = require('../../time');
const config = require('../../config');
const bookings = require('../../bookings');
const { html, postForm, actionButton, decisionButtons, badge, icon, USER_STATUS } = require('../../views/html');

const SETTING_LABELS = {
  buffer_minutes: ['זמן התארגנות בין הזמנות (דקות)', 'מרווח חובה בין החזרת הרכב להזמנה הבאה'],
  cancel_hours_before: ['ביטול עצמי של הזמנה מאושרת – עד כמה שעות לפני תחילתה', 'אחרי מועד זה רק מנהל יכול לבטל'],
  max_booking_hours: ['משך הזמנה מקסימלי (שעות)', '0 = ללא הגבלה'],
  max_open_bookings: ['מספר הזמנות פתוחות מקסימלי למשתמש', '0 = ללא הגבלה'],
  pickup_reminder_hours: ['תזכורת לפני איסוף (שעות)', ''],
  return_reminder_hours: ['תזכורת לפני החזרה (שעות)', ''],
  pending_alert_hours: ['התראה על בקשה שממתינה יותר מ־(שעות)', ''],
  license_warn_days: ['תזכורת למשתמש לפני פקיעת רישיון (ימים)', ''],
};

const fullName = (u) => `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim();
const bookingBadge = (s) => badge(s, bookings.STATUS_LABELS[s]);
const userBadge = (s) => badge(s, USER_STATUS[s]);
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));

/**
 * The console's main admin (ADMIN_EMAIL, when this site hosts the console: MASTER_CONSOLE) controls every client site.
 * The site's other managers must not change that account (password, reset link, role, status), or they could take
 * over the console (SEC-001). Answers on its own when refused.
 */
function protectsMainAdmin(req, res, u) {
  if (!config.masterConsole || u.id === req.user.id || String(u.email).toLowerCase() !== require('../../bootstrap').mainAdminEmail()) return false;
  res.flash('error', 'זה חשבון המנהל הראשי של מרכז הניהול, ורק הוא עצמו יכול לשנות אותו.');
  res.redirect(req.method === 'GET' ? 302 : 303, `/admin/users/${u.id}`);
  return true;
}

/** Wraps a POST handler that may throw BookingError, flashing the message and redirecting back. */
const guarded = (fallback, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!(err instanceof bookings.BookingError)) throw err;
    res.flash('error', err.message);
    res.redirect(typeof fallback === 'function' ? fallback(req) : fallback);
  }
};

/** How many rows each list on the dashboard shows; the rest is one link away (the counts above stay exact). */
const DASHBOARD_ROWS = 10;

/** A local path to return to after an action (only this site's own pages). */
const safeBack = (v) => (typeof v === 'string' && /^\/(?![/\\])/.test(v) && !/[\r\n]/.test(v) ? v : null);


/** With `req`, pending requests get approve / reject buttons right in the row (returning to this page). */
function bookingsTable(list, { showUser = true, req } = {}) {
  if (!list.length) return html`<p class="empty">${icon('calendar', 28)}<span>אין רשומות.</span></p>`;
  return html`<table class="table">
<thead><tr>${showUser ? html`<th>משתמש</th>` : ''}<th>איסוף</th><th>החזרה</th><th>מטרה</th><th>סטטוס</th><th><span class="sr-only">פעולות</span></th></tr></thead>
<tbody>${list.map((b) => html`<tr>
  ${showUser ? html`<td data-label="משתמש">${b.kind === 'block' ? html`<span class="note-line">${icon('wrench', 16)} ${b.block_reason}</span>` : fullName(b)}</td>` : ''}
  <td data-label="איסוף">${time.fmt(b.start_at)}</td>
  <td data-label="החזרה">${time.fmt(b.end_at)}</td>
  <td data-label="מטרה">${b.purpose || '—'}</td>
  <td data-label="סטטוס">${b.kind === 'block' ? badge('block', 'חסימה') : ''} ${bookingBadge(b.status)}</td>
  <td class="row-actions">${req && b.status === 'pending' && b.kind !== 'block' ? decisionButtons(req, b, req.originalUrl) : ''}<a class="btn btn-light btn-sm" href="/admin/bookings/${b.id}">פרטים</a></td>
</tr>`)}</tbody></table>`;
}

/**
 * The message after an approval, built from what really happened to the e-mails (mail.bookingApproved's outcome)
 * rather than assuming they went out. Returns [flashType, text].
 */
function approvalNotice(b, sent, { notifyUser = true } = {}) {
  // Sent after the response (later()): nothing to report yet; a failure is retried and shown in Settings → health.
  if (sent === undefined) return ['success', 'ההזמנה אושרה. המיילים נשלחים ברקע; מייל שלא יגיע יישלח שוב אוטומטית (הגדרות ← תקינות המערכת).'];
  if (!sent.delivered) {
    return ['warning', 'ההזמנה אושרה, אבל המיילים לא נשלחו בפועל: לא הוגדר שרת דואר (SMTP), ולכן הם נשמרו רק בתיקייה data/outbox. '
      + 'ההגדרה מוסברת בהגדרות ← שליחת מיילים.'];
  }
  if (notifyUser && sent.user === false) {
    return ['warning', `ההזמנה אושרה, אבל שליחת מייל האישור אל ${b.email} נכשלה. פרטי השגיאה מופיעים בהגדרות ← שליחת מיילים.`];
  }
  const toUser = notifyUser && sent.user ? `נשלח מייל אישור אל ${b.email}` : 'לא נשלח מייל למשתמש';
  if (sent.admins === false) return ['warning', `ההזמנה אושרה (${toUser}), אבל שליחת העותק למנהלים נכשלה.`];
  return ['success', `ההזמנה אושרה. ${toUser}${sent.admins ? ' ועותק למנהלים' : ''}.`];
}


// ---------- Manager levels ----------
// owner: alone may add or remove managers, change levels, delete users, set a manager's password and remove someone's
// passkeys. manager: everything else. viewer: sees everything, changes nothing. A site with no owner yet (all sites
// before this) keeps working as before: every manager acts as an owner until one is chosen.
const LEVELS = { owner: 'בעלים', manager: 'מנהל', viewer: 'צפייה בלבד' };
const levelOf = (u) => (u.role !== 'admin' ? null : LEVELS[u.admin_level] ? u.admin_level : 'manager');
const siteHasOwner = () => Boolean(db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND admin_level = 'owner' AND status = 'active'").get());
const isOwner = (u) => u.role === 'admin' && u.status === 'active' && u.admin_level !== 'viewer'
  && (u.admin_level === 'owner' || String(u.email).toLowerCase() === require('../../bootstrap').mainAdminEmail() || !siteHasOwner());

/** Only an owner (see above). Used on a user's actions: refused, back to that user's card. */
function requireOwner(req, res, next) {
  if (isOwner(req.user)) return next();
  res.flash('error', 'רק הבעלים של האתר יכולים לבצע את הפעולה הזו.');
  res.redirect(303, `/admin/users/${req.params.id}`);
}

/** "Permissions" section of the user card: current role, what it allows, and the button to change it. */
function permissionsCard(req, u, isSelf) {
  const isAdmin = u.role === 'admin';
  const owner = isOwner(req.user);
  let action;
  if (isSelf) {
    action = html`<p class="muted">לא ניתן לשנות את ההרשאות של עצמך. מנהל אחר יכול לעשות זאת.</p>`;
  } else if (!owner) {
    action = html`<p class="muted">מינוי מנהלים ושינוי הרשאות: רק הבעלים של האתר.</p>`;
  } else if (isAdmin) {
    action = actionButton(req, `/admin/users/${u.id}/remove-admin`, 'הסרת הרשאת מנהל', {
      cls: 'btn-danger', confirm: `להסיר את הרשאת המנהל של ${fullName(u)}? הוא/היא יחזרו להיות משתמש/ת רגיל/ה.`,
    });
  } else if (u.status !== 'active') {
    action = html`<p class="muted">ניתן למנות למנהל רק משתמש פעיל. יש לאשר את המשתמש קודם.</p>`;
  } else {
    action = actionButton(req, `/admin/users/${u.id}/make-admin`, 'הפיכה למנהל', {
      cls: 'btn-primary', confirm: `לתת ל־${fullName(u)} הרשאות מנהל מלאות? מנהל יכול לאשר משתמשים והזמנות, לצפות ברישיונות נהיגה ולשנות הגדרות.`,
    });
  }
  const level = levelOf(u);
  const keys = isAdmin && require('../../passkeys').enabled() ? require('../../passkeys').list(u.id).length : 0;
  return html`<section class="card" id="permissions">
  <h2 class="section-title">${icon('shield')} הרשאות</h2>
  <p>תפקיד נוכחי: ${isAdmin ? html`${badge('admin', 'מנהל מערכת')} ${badge(level === 'viewer' ? 'pending' : 'active', LEVELS[level])}` : badge('completed', 'משתמש רגיל')}</p>
  <p class="muted small">${!isAdmin ? 'יכול להזמין את הרכב ולנהל את ההזמנות והפרטים שלו בלבד.'
    : level === 'viewer' ? 'רואה את כל ממשק הניהול, אבל לא יכול לשנות דבר.'
      : level === 'owner' ? 'גישה מלאה, וגם: מינוי והסרה של מנהלים, שינוי הרשאות, מחיקת משתמשים, סיסמה למנהל אחר והסרת מפתחות גישה.'
        : 'גישה מלאה לממשק הניהול: אישור משתמשים והזמנות, צפייה ברישיונות נהיגה, ניהול הרכב, הנהלים וההגדרות. מקבל את התראות המנהל במייל.'}</p>
  ${isAdmin && !isSelf && owner ? postForm(req, `/admin/users/${u.id}/level`, html`
    <label class="inline-label">רמת הרשאה <select name="level">${Object.entries(LEVELS).map(([k, l]) => html`<option value="${k}" ${k === level ? 'selected' : ''}>${l}</option>`)}</select></label>
    <button class="btn btn-light btn-sm">שמירה</button>`, 'class="inline"') : ''}
  ${isAdmin && !siteHasOwner() ? html`<p class="muted small">לאתר עדיין אין בעלים, ולכן כל המנהלים יכולים לעשות הכול. כדאי לקבוע בעלים (רמת הרשאה ← בעלים).</p>` : ''}
  ${isAdmin && require('../../passkeys').enabled() ? html`<p class="small">מפתחות גישה: ${keys ? `${keys}` : 'אין'}${keys && !isSelf && owner ? html` ${actionButton(req, `/admin/users/${u.id}/passkeys/remove`, 'הסרת מפתחות הגישה', {
    cls: 'btn-light btn-sm', confirm: `להסיר את כל מפתחות הגישה של ${fullName(u)}? (למשל אחרי שאיבד/ה את המכשיר) הכניסה תהיה שוב בסיסמה ובקוד במייל.`,
  })}` : ''}</p>` : ''}
  ${action}
</section>`;
}


function userOptions(selected) {
  const users = db.prepare("SELECT * FROM users WHERE status = 'active' ORDER BY first_name, last_name").all();
  return users.map((u) => html`<option value="${u.id}" ${u.id === Number(selected) ? 'selected' : ''}>${fullName(u)} (${u.email})</option>`);
}


module.exports = {
  SETTING_LABELS, fullName, bookingBadge, userBadge, getUser, protectsMainAdmin, guarded, DASHBOARD_ROWS, safeBack,
  bookingsTable, approvalNotice, LEVELS, levelOf, siteHasOwner, isOwner, requireOwner, permissionsCard, userOptions,
};
