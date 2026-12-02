'use strict';
// Manager's users pages: the list, adding a user, a user's card and every action on it, passwords.
const path = require('node:path');
const { db, transaction, audit, forgetIdentifiers } = require('../../db');
const auth = require('../../auth');
const { passwordProblem } = require('../../passwords');
const mail = require('../../mail');
const time = require('../../time');
const config = require('../../config');
const storage = require('../../storage');
const { html, filterBox, passOnLink, postForm, actionButton, field, fieldError, errorSummary, pageOf, pager, badge, icon, pageHead, newPasswordPage, licenseInput, uploadLimitLabel, USER_STATUS } = require('../../views/html');
const { validIsraeliId, normalizePhone, validPhone, validEmail } = require('../public');
const { actionLabel } = require('../../views/audit-labels');
const { fullName, userBadge, getUser, protectsMainAdmin, bookingsTable, LEVELS, isOwner, requireOwner, permissionsCard } = require('./shared');

/** "Delete user" at the bottom of a user's page: says what goes with the account, and asks again before. */
function deleteUserCard(req, u, list) {
  const open = list.filter((b) => ['pending', 'approved'].includes(b.status) && b.end_at > time.now()).length;
  return html`<section class="card danger-zone" id="delete">
  <h2 class="section-title">${icon('alert')} מחיקת המשתמש</h2>
  <p>החשבון של ${fullName(u)} יימחק לצמיתות, כולל ${list.length ? `${list.length} ההזמנות שלו/ה (גם ההיסטוריה)` : 'כל הנתונים שלו/ה'}, צילומי הרישיון ואישורי הנהלים.
    ${open ? html`<b>יש לו/ה ${open} הזמנות עתידיות פתוחות, והן יימחקו בלי הודעה.</b>` : ''} אי אפשר לבטל את המחיקה.</p>
  <p class="muted small">כדי רק למנוע כניסה ולשמור את ההיסטוריה, עדיף לחסום את המשתמש.</p>
  ${postForm(req, `/admin/users/${u.id}/delete`, html`
    <label class="check"><input type="checkbox" name="confirm" value="1" required> <span>כן, למחוק את ${fullName(u)} (<span dir="ltr">${u.email}</span>) לצמיתות</span></label>
    <button class="btn btn-danger" data-confirm="למחוק את ${fullName(u)} לצמיתות? אי אפשר לבטל.">מחיקת המשתמש</button>`)}
</section>`;
}


/**
 * The status actions of the user card, as one form (U-10): the expected action first and prominent (approve, for a
 * user waiting for it), the others as secondary buttons under it, and one note that goes with whichever is chosen.
 */
function userActionsForm(req, u) {
  const canApprove = ['pending', 'license_update', 'rejected', 'blocked'].includes(u.status) && !u.pending_license_file;
  const to = (a) => `/admin/users/${u.id}/${a}`;
  const others = [
    u.status === 'pending' && html`<button class="btn btn-danger" formaction="${to('reject')}" formnovalidate data-confirm="לדחות את ההרשמה של ${fullName(u)}?">דחיית ההרשמה</button>`,
    ['active', 'pending'].includes(u.status) && html`<button class="btn btn-light" formaction="${to('request-license')}" formnovalidate>בקשת רישיון חדש</button>`,
    u.status !== 'blocked' && html`<button class="btn btn-danger" formaction="${to('block')}" formnovalidate data-confirm="לחסום את ${fullName(u)}? הזמנות עתידיות לא יבוטלו אוטומטית.">חסימת המשתמש</button>`,
  ].filter(Boolean);
  return postForm(req, canApprove ? to('approve') : to('note'), html`
  ${canApprove ? html`<div class="primary-action">
    ${field('תוקף הרישיון, כפי שנבדק', html`<input type="date" name="license_expiry" value="${u.license_expiry}" required>`)}
    <button class="btn btn-primary">${icon('check', 18)} ${u.status === 'blocked' ? 'הפעלה מחדש' : 'אישור המשתמש והרישיון'}</button>
  </div>` : ''}
  ${others.length ? html`
  ${field('הערה למשתמש (אופציונלי, תצורף למייל)', html`<input name="note" maxlength="1000">`)}
  <div class="secondary-actions">${others}</div>` : ''}`, 'class="user-actions"');
}


/** Admin → Users → "Add user": the account is active right away; the person chooses a password from an invitation. */
function newUserPage(req, { errors = [], v = {} } = {}) {
  const invite = v.send_invite ?? true;
  return html`
<div class="narrow-wide">
  <p><a class="back" href="/admin/users">${icon('arrow', 16)} חזרה לרשימה</a></p>
  ${pageHead('הוספת משתמש', { iconName: 'userplus', sub: 'בלי הרשמה עצמית: המשתמש יקבל במייל קישור לבחירת סיסמה.' })}
  ${errorSummary(errors)}
  ${postForm(req, '/admin/users/new', html`
    <fieldset>
      <legend>${icon('user')} פרטים אישיים</legend>
      <div class="grid2">
        ${field('שם פרטי', html`<input name="first_name" maxlength="60" value="${v.first_name}" required>`)}
        ${field('שם משפחה', html`<input name="last_name" maxlength="60" value="${v.last_name}" required>`)}
        ${field('מספר תעודת זהות', html`<input name="id_number" value="${v.id_number}" required inputmode="numeric" maxlength="9">`)}
        ${field('טלפון נייד', html`<input type="tel" name="phone" value="${v.phone}" required placeholder="05XXXXXXXX">`)}
      </div>
      ${field('דואר אלקטרוני', html`<input type="email" name="email" value="${v.email}" required>`, 'משמש גם כשם המשתמש להתחברות')}
    </fieldset>
    <fieldset>
      <legend>${icon('id')} רישיון נהיגה (אופציונלי)</legend>
      ${field('תאריך פקיעת תוקף הרישיון', html`<input type="date" name="license_expiry" value="${v.license_expiry}" min="${time.today()}">`,
        'מילוי התאריך מסמן שבדקת את הרישיון, והחשבון פעיל מיד. בלי תאריך המשתמש יתבקש להעלות רישיון, ואחרי אישורך יוכל להזמין.')}
      ${field('צילום רישיון נהיגה', licenseInput({ required: false }), `תמונה או PDF, עד ${uploadLimitLabel()}`)}
    </fieldset>
    <fieldset>
      <legend>${icon('shield')} תפקיד והזמנה</legend>
      ${field('תפקיד', html`<select name="role">
        <option value="user" ${v.role !== 'admin' ? 'selected' : ''}>משתמש רגיל</option>
        <option value="admin" ${v.role === 'admin' ? 'selected' : ''}>מנהל מערכת</option></select>`)}
      <label class="check"><input type="checkbox" name="send_invite" value="1" ${invite ? 'checked' : ''}> <span>שליחת מייל עם קישור לבחירת סיסמה (תקף ל־7 ימים)</span></label>
    </fieldset>
    <button class="btn btn-primary btn-block">${icon('userplus')} יצירת המשתמש</button>
    <p class="muted small">את נהלי השאלת הרכב המשתמש יאשר בעצמו לפני ההזמנה הראשונה.</p>
  `, 'enctype="multipart/form-data" class="card"')}
</div>`;
}


module.exports = ({ app, requireAdmin, requireRecentAuth, licenseUpload }) => {
  // ---------- Users ----------
  app.get('/admin/users', requireAdmin, (req, res) => {
    const status = USER_STATUS[req.query.status] ? req.query.status : '';
    const q = String(req.query.q || '').trim();
    const role = ['admin', 'user'].includes(req.query.role) ? req.query.role : '';
    const where = [];
    const args = [];
    if (status) { where.push('status = ?'); args.push(status); }
    if (role) { where.push('role = ?'); args.push(role); }
    if (q) { where.push("(first_name || ' ' || last_name LIKE ? OR email LIKE ? OR phone LIKE ? OR id_number LIKE ?)"); args.push(...Array(4).fill(`%${q}%`)); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const p = pageOf(req, db.prepare(`SELECT COUNT(*) AS n FROM users ${whereSql}`).get(...args).n);
    const users = db.prepare(`SELECT * FROM users ${whereSql} ORDER BY
      CASE status WHEN 'pending' THEN 0 WHEN 'license_update' THEN 1 ELSE 2 END, created_at DESC LIMIT ? OFFSET ?`).all(...args, p.limit, p.offset);
    res.page('משתמשים', html`
${pageHead('משתמשים', {
    iconName: 'users', sub: 'אישור נרשמים, בדיקת רישיונות וניהול הרשאות.',
    actions: html`<a class="btn btn-primary" href="/admin/users/new">${icon('userplus')} הוספת משתמש</a>`,
  })}
${filterBox([q, status, role].filter(Boolean).length, html`<form class="filters" method="get">
  <input name="q" value="${q}" placeholder="חיפוש לפי שם, מייל, טלפון או ת״ז" aria-label="חיפוש משתמשים">
  <select name="status" aria-label="סינון לפי סטטוס"><option value="">כל הסטטוסים</option>
    ${Object.entries(USER_STATUS).map(([k, l]) => html`<option value="${k}" ${k === status ? 'selected' : ''}>${l}</option>`)}</select>
  <select name="role" aria-label="סינון לפי תפקיד"><option value="">כל התפקידים</option>
    <option value="admin" ${role === 'admin' ? 'selected' : ''}>מנהלים</option>
    <option value="user" ${role === 'user' ? 'selected' : ''}>משתמשים רגילים</option></select>
  <button class="btn btn-light">סינון</button>
</form>`)}
<section class="card">
<table class="table">
<thead><tr><th>שם</th><th>דואר אלקטרוני</th><th>טלפון</th><th>תוקף רישיון</th><th>סטטוס</th><th><span class="sr-only">פעולות</span></th></tr></thead>
<tbody>${users.map((u) => html`<tr>
  <td data-label="שם">${fullName(u)} ${u.role === 'admin' ? badge('admin', 'מנהל') : ''}</td>
  <td data-label="מייל">${u.email}</td>
  <td data-label="טלפון">${u.phone}</td>
  <td data-label="רישיון">${time.fmt(u.license_expiry)} ${u.pending_license_file ? badge('pending', 'חדש לבדיקה') : ''}</td>
  <td data-label="סטטוס">${userBadge(u.status)}</td>
  <td><a class="btn btn-light btn-sm" href="/admin/users/${u.id}">כרטיס משתמש</a></td>
</tr>`)}</tbody></table>
${users.length ? '' : html`<p class="empty">${icon('users', 28)}<span>לא נמצאו משתמשים.</span></p>`}
${pager(req, p)}
</section>
<p class="muted small">למינוי מנהל: פותחים את כרטיס המשתמש ← "הרשאות" ← "הפיכה למנהל".</p>`);
  });

  // Registered before /admin/users/:id so "new" is not taken as an id.
  app.get('/admin/users/new', requireAdmin, (req, res) => res.page('הוספת משתמש', newUserPage(req)));

  app.post('/admin/users/new', requireAdmin, licenseUpload, async (req, res) => {
    const b = req.body;
    const v = {
      first_name: String(b.first_name || '').trim(), last_name: String(b.last_name || '').trim(),
      id_number: String(b.id_number || '').trim(), phone: normalizePhone(b.phone),
      email: String(b.email || '').trim().toLowerCase(), license_expiry: String(b.license_expiry || ''),
      role: b.role === 'admin' ? 'admin' : 'user', send_invite: b.send_invite === '1',
    };
    const errors = [];
    if (!v.first_name || !v.last_name) errors.push(fieldError(['first_name', 'last_name'], 'יש למלא שם פרטי ושם משפחה'));
    if (!validIsraeliId(v.id_number)) errors.push(fieldError('id_number', 'מספר תעודת הזהות אינו תקין'));
    if (!validPhone(v.phone)) errors.push(fieldError('phone', 'מספר הטלפון הנייד אינו תקין'));
    if (!validEmail(v.email)) errors.push(fieldError('email', 'כתובת הדואר האלקטרוני אינה תקינה'));
    if (v.license_expiry && (!time.isValidDate(v.license_expiry) || v.license_expiry < time.today())) errors.push(fieldError('license_expiry', 'תאריך תוקף הרישיון חייב להיות עתידי'));
    if (req.file && !v.license_expiry) errors.push(fieldError('license_expiry', 'עם צילום רישיון יש למלא גם את תאריך התוקף שלו'));
    // Two separate messages: "this e-mail already has an account" (sign in instead) is a different problem from
    // "this ID number belongs to another account".
    // The admin may see that account: link to it (users of this site only; every site has its own database).
    const existing = (u, what) => html`${what} כבר שייך/ת למשתמש/ת באתר הזה: <a href="/admin/users/${u.id}">${fullName(u)}</a> (${USER_STATUS[u.status] || u.status}). אפשר לפתוח ולעדכן את החשבון הקיים.`;
    const byEmail = db.prepare('SELECT * FROM users WHERE email = ?').get(v.email);
    const byId = !byEmail && validIsraeliId(v.id_number) && db.prepare('SELECT * FROM users WHERE id_number = ?').get(v.id_number);
    if (byEmail) errors.push(fieldError('email', existing(byEmail, 'כתובת הדואר האלקטרוני הזו')));
    else if (byId) errors.push(fieldError('id_number', existing(byId, 'מספר תעודת הזהות הזה')));
    if (errors.length) {
      storage.discard(req.file);
      return res.status(400).page('הוספת משתמש', newUserPage(req, { errors, v }));
    }
    if (req.file) storage.keep(req.file);
    const now = time.stamp();
    // With a license date the admin vouches for the license; without one the person uploads it first (the usual
    // "license update" flow: upload → the admin approves → active). Admins can manage the system without a license.
    const status = v.license_expiry || v.role === 'admin' ? 'active' : 'license_update';
    const id = Number(db.prepare(`INSERT INTO users (first_name, last_name, id_number, phone, email, role, status, license_file,
        license_expiry, license_verified, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(v.first_name, v.last_name, v.id_number, v.phone, v.email, v.role, status, req.file?.filename ?? null,
        v.license_expiry || null, v.license_expiry ? 1 : 0, now, now).lastInsertRowid);
    audit(req.user.id, 'user.create', 'user', id, `${v.role}${v.license_expiry ? `, רישיון עד ${v.license_expiry}` : ''}`);
    const u = getUser(id);

    const licenseNote = status === 'license_update' ? ' הוא יתבקש להעלות רישיון נהיגה, ואחרי אישורך יוכל להזמין.' : '';
    let notice = ['success', `המשתמש ${fullName(u)} נוצר.`];
    if (v.send_invite) {
      const token = auth.createPasswordReset(id, auth.INVITE_TTL_MS);
      const sent = await mail.invitation(u, token, fullName(req.user)) && Boolean(config.smtp);
      if (!sent) {
        // No e-mail reached them: the link to pass on is shown on a page of its own, never put in the message cookie.
        return linkPage(res, { link: `${config.baseUrl}/password/reset?token=${encodeURIComponent(token)}`,
          text: `המשתמש ${fullName(u)} נוצר, אבל ${config.smtp ? 'שליחת המייל נכשלה' : 'לא הוגדר שרת דואר ולכן לא נשלח מייל'}.${licenseNote} `
            + 'אפשר להעביר לו את הקישור לבחירת סיסמה (תקף ל־7 ימים, מוצג רק כאן):' }, `/admin/users/${id}`);
      }
      auth.markResetDelivered(token);
      notice = ['success', `המשתמש ${fullName(u)} נוצר, ונשלח אליו מייל לבחירת סיסמה.`];
    }
    res.flash(notice[0], notice[1] + licenseNote);
    res.redirect(`/admin/users/${id}`);
  });

  app.get('/admin/users/:id', requireAdmin, (req, res) => {
    const u = getUser(req.params.id);
    if (!u) return res.redirect('/'); // an old or mistyped link: back to the main page
    const list = db.prepare("SELECT * FROM bookings WHERE user_id = ? AND kind = 'booking' ORDER BY start_at DESC").all(u.id);
    const acceptances = db.prepare('SELECT * FROM policy_acceptances WHERE user_id = ? ORDER BY id DESC').all(u.id);
    const log = db.prepare('SELECT a.*, x.first_name, x.last_name FROM audit_log a LEFT JOIN users x ON x.id = a.actor_id WHERE target_type = ? AND target_id = ? ORDER BY a.id DESC LIMIT 30').all('user', u.id);
    const preview = (pending) => {
      const file = pending ? u.pending_license_file : u.license_file;
      if (!file) return html`<p class="muted">לא הועלה קובץ.</p>`;
      const src = `/admin/users/${u.id}/license${pending ? '?pending=1' : ''}`;
      return file.endsWith('.pdf') || file.endsWith('.heic')
        ? html`<p><a class="btn btn-light" href="${src}" target="_blank">פתיחת הקובץ</a></p>`
        : html`<a href="${src}" target="_blank"><img class="license-img" src="${src}" alt="רישיון נהיגה"></a>`;
    };
    const isSelf = u.id === req.user.id;
    res.page(fullName(u), html`
<p><a class="back" href="/admin/users">${icon('arrow', 16)} חזרה לרשימה</a></p>
${pageHead(html`${fullName(u)} ${u.role === 'admin' ? badge('admin', 'מנהל') : ''}`, { iconName: 'user', sub: u.email, actions: userBadge(u.status) })}
<div class="grid2">
  <section class="card">
    <h2 class="section-title">${icon('user')} פרטים</h2>
    <dl class="dl">
      <dt>ת"ז</dt><dd>${u.id_number}</dd>
      <dt>טלפון</dt><dd><a href="tel:${u.phone}">${u.phone}</a></dd>
      <dt>דואר אלקטרוני</dt><dd><a href="mailto:${u.email}">${u.email}</a></dd>
      <dt>נרשם</dt><dd>${time.fmt(u.created_at)}</dd>
      <dt>מדיניות פרטיות</dt><dd>${u.privacy_accepted_at ? 'אושרה ' + time.fmt(u.privacy_accepted_at) : '—'}</dd>
      <dt>אישורי נהלים</dt><dd>${acceptances.map((a) => html`גרסה ${a.policy_version} – ${time.fmt(a.accepted_at)}<br>`)}</dd>
    </dl>
    ${postForm(req, `/admin/users/${u.id}/note`, html`
      ${field('הערת מנהל (פנימית)', html`<textarea name="admin_note" rows="2">${u.admin_note}</textarea>`)}
      <button class="btn btn-light btn-sm">שמירת הערה</button>`)}
    <div class="kv-inline">
      ${actionButton(req, `/admin/users/${u.id}/send-reset`, 'שליחת קישור לאיפוס סיסמה', { cls: 'btn-light btn-sm', confirm: `לשלוח אל ${u.email} קישור לאיפוס הסיסמה?` })}
      ${isSelf ? '' : html`<a class="btn btn-light btn-sm" href="/admin/users/${u.id}/password">${icon('lock', 16)} הגדרת סיסמה חדשה</a>`}
    </div>
  </section>

  <section class="card">
    <h2 class="section-title" id="license">${icon('id')} רישיון נהיגה</h2>
    ${isSelf ? html`<p class="small">${u.pending_license_file
      ? 'זה הרישיון שלך: כמנהל ניתן לאשר אותו כאן. האישור נרשם ביומן הפעולות.'
      : html`זה החשבון שלך. כדי להזמין את הרכב גם אתה צריך רישיון מאושר: <a href="/me/license">העלאת רישיון</a>, ואז אישור כאן.`}</p>` : ''}
    <p>תוקף: <b>${time.fmt(u.license_expiry)}</b> ${u.license_verified ? badge('active', 'אומת') : badge('pending', 'טרם אומת')}
      ${u.license_expiry && u.license_expiry < time.today() ? badge('blocked', 'פג תוקף') : ''}</p>
    ${preview(false)}
    ${u.pending_license_file ? html`
      <h3>רישיון חדש שהועלה – תוקף ${time.fmt(u.pending_license_expiry)}</h3>
      ${preview(true)}
      ${postForm(req, `/admin/users/${u.id}/license/approve`, html`
        ${field('תאריך תוקף (לאחר בדיקה)', html`<input type="date" name="license_expiry" value="${u.pending_license_expiry}" required>`)}
        <button class="btn btn-primary">אישור הרישיון החדש</button>`)}
      ${actionButton(req, `/admin/users/${u.id}/license/reject`, 'דחיית הרישיון החדש', { cls: 'btn-danger', note: true })}` : ''}
  </section>
</div>

<section class="card">
  <h2 class="section-title">${icon('settings')} פעולות</h2>
  ${isSelf ? html`<p class="muted">לא ניתן לשנות את סטטוס החשבון שלך.</p>` : userActionsForm(req, u)}
</section>

${permissionsCard(req, u, isSelf)}
${isSelf ? '' : deleteUserCard(req, u, list)}

<section class="card">
  <h2 class="section-title">${icon('list')} היסטוריית הזמנות</h2>
  ${bookingsTable(list, { showUser: false, req })}
</section>
<section class="card">
  <h2 class="section-title">${icon('clock')} יומן פעולות</h2>
  ${log.length ? html`<ul class="plain small">${log.map((a) => html`<li>${time.fmt(a.at)} – <span title="${a.action}">${actionLabel(a.action)}</span> ${a.details ? '(' + a.details + ')' : ''} ${a.first_name ? '· ' + fullName(a) : ''}</li>`)}</ul>` : html`<p class="muted">אין פעולות.</p>`}
</section>`);
  });

  // Deleting an account for good: its bookings (and their history) and license photos with it; where it appears as
  // the one who did something (approved a booking, uploaded a document, the action log), that stays, without a name.
  app.post('/admin/users/:id/delete', requireAdmin, requireOwner, requireRecentAuth, (req, res) => {
    const u = getUser(req.params.id);
    if (!u) return res.redirect(303, '/admin/users');
    const refuse = (text) => { res.flash('error', text); res.redirect(303, `/admin/users/${u.id}#delete`); };
    if (u.id === req.user.id) return refuse('לא ניתן למחוק את החשבון שלך');
    if (protectsMainAdmin(req, res, u)) return;
    if (String(u.email).toLowerCase() === require('../../bootstrap').mainAdminEmail()) {
      return refuse('זה החשבון שמוגדר ב־ADMIN_EMAIL, והוא נוצר מחדש בכל הפעלה. כדי להסיר אותו, שנו קודם את ADMIN_EMAIL ב־Vercel.');
    }
    if (req.body.confirm !== '1') return refuse('יש לסמן את תיבת האישור כדי למחוק את המשתמש');
    const files = [u.license_file, u.pending_license_file].filter(Boolean);
    require('../../handover').removePhotos('user_id = ?', u.id); // their bookings' pickup and return photos
    const bookingsCount = db.prepare('SELECT COUNT(*) AS n FROM bookings WHERE user_id = ?').get(u.id).n;
    transaction(() => {
      db.prepare('DELETE FROM bookings WHERE user_id = ?').run(u.id); // their history goes with them (ON DELETE CASCADE)
      for (const [table, column] of [['bookings', 'created_by'], ['booking_history', 'actor_id'], ['audit_log', 'actor_id'], ['policies', 'created_by'], ['vehicle_documents', 'uploaded_by'], ['booking_photos', 'uploaded_by']]) {
        db.prepare(`UPDATE ${table} SET ${column} = NULL WHERE ${column} = ?`).run(u.id);
      }
      db.prepare('DELETE FROM users WHERE id = ?').run(u.id); // sessions, codes, reset links, policy acceptances: cascade
    });
    for (const f of files) storage.remove(f);
    forgetIdentifiers(u);
    audit(req.user.id, 'user.delete', 'user', u.id, `${bookingsCount} הזמנות`); // no name or e-mail: the person asked to be forgotten
    res.flash('success', `המשתמש ${fullName(u)} נמחק${bookingsCount ? `, יחד עם ${bookingsCount} הזמנות` : ''}.`);
    res.redirect(303, '/admin/users');
  });

  // License images are never public: served only here, to admins, with no caching.
  app.get('/admin/users/:id/license', requireAdmin, async (req, res) => {
    const u = getUser(req.params.id);
    const file = u && (req.query.pending ? u.pending_license_file : u.license_file);
    const stored = await storage.open(file);
    if (!stored) return res.sendStatus(404);
    audit(req.user.id, 'license.view', 'user', u.id);
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', 'inline');
    res.type(path.extname(file));
    await stored.pipe(res);
  });

  const SELF_ALLOWED = new Set(['note', 'license/approve', 'license/reject', 'send-reset']);
  // Changing managers or someone's passkeys: owners only, and only after confirming who they are (requireRecentAuth).
  const SENSITIVE = new Set(['make-admin', 'remove-admin', 'level', 'passkeys/remove']);
  const userAction = (name, handler) => app.post(`/admin/users/:id/${name}`, requireAdmin,
    ...(SENSITIVE.has(name) ? [requireOwner, requireRecentAuth] : []), async (req, res) => {
    const u = getUser(req.params.id);
    if (!u) return res.redirect(303, '/'); // the user no longer exists (old page): back to the main page
    // On your own account you may verify your own driving license, keep notes and get a reset link,
    // but never change your own status or role.
    if (u.id === req.user.id && !SELF_ALLOWED.has(name)) {
      res.flash('error', 'לא ניתן לבצע פעולה זו על החשבון שלך');
      return res.redirect(`/admin/users/${u.id}`);
    }
    if (name !== 'note' && protectsMainAdmin(req, res, u)) return;
    const note = String(req.body.note || '').trim().slice(0, 500);
    const msg = await handler(u, req, note);
    if (msg?.passOn) return linkPage(res, msg.passOn, `/admin/users/${u.id}`);
    if (msg) res.flash(msg.type || 'success', msg.text || msg);
    res.redirect(`/admin/users/${u.id}`);
  });

  /** A password link to pass on, on a page of its own: in no cookie (as a message would be), and not cached. */
  const linkPage = (res, { text, link }, back) => res.set('Cache-Control', 'no-store').page('קישור להעברה', html`
<div class="narrow"><section class="card">
  ${passOnLink(text, link)}
  <p><a class="btn btn-primary" href="${back}">${icon('arrow', 16)} חזרה לכרטיס המשתמש</a></p>
</section></div>`);

  userAction('approve', async (u, req) => {
    const expiry = String(req.body.license_expiry || '');
    if (!time.isValidDate(expiry) || expiry < time.today()) return { type: 'error', text: 'לא ניתן לאשר: תוקף הרישיון אינו עתידי' };
    db.prepare("UPDATE users SET status = 'active', license_verified = 1, license_expiry = ?, updated_at = ? WHERE id = ?").run(expiry, time.stamp(), u.id);
    audit(req.user.id, 'user.approve', 'user', u.id, `רישיון עד ${expiry}`);
    await mail.userApproved(u);
    return 'המשתמש אושר';
  });

  userAction('reject', async (u, req, note) => {
    db.prepare("UPDATE users SET status = 'rejected', rejected_at = ? WHERE id = ?").run(time.stamp(), u.id);
    audit(req.user.id, 'user.reject', 'user', u.id, note);
    await mail.userRejected(u, note);
    return 'ההרשמה נדחתה';
  });

  userAction('block', async (u, req, note) => {
    db.prepare("UPDATE users SET status = 'blocked' WHERE id = ?").run(u.id);
    auth.destroyAllSessions(u.id);
    audit(req.user.id, 'user.block', 'user', u.id, note);
    await mail.userBlocked(u, note);
    const open = db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND status IN ('pending','approved') AND end_at > ?").get(u.id, time.now()).n;
    return open ? { type: 'warning', text: `המשתמש נחסם. שימו לב: יש לו ${open} הזמנות פתוחות שלא בוטלו.` } : 'המשתמש נחסם';
  });

  userAction('request-license', async (u, req, note) => {
    db.prepare("UPDATE users SET status = 'license_update' WHERE id = ?").run(u.id);
    audit(req.user.id, 'user.request_license', 'user', u.id, note);
    await mail.licenseRequested(u, note);
    return 'נשלחה בקשה להעלאת רישיון חדש';
  });

  userAction('license/approve', async (u, req) => {
    const expiry = String(req.body.license_expiry || '');
    if (!u.pending_license_file) return { type: 'error', text: 'אין רישיון חדש לאישור' };
    if (!time.isValidDate(expiry) || expiry < time.today()) return { type: 'error', text: 'תוקף הרישיון אינו עתידי' };
    storage.remove(u.license_file);
    const status = u.status === 'license_update' ? 'active' : u.status;
    db.prepare(`UPDATE users SET license_file = pending_license_file, license_expiry = ?, license_verified = 1,
      pending_license_file = NULL, pending_license_expiry = NULL, status = ? WHERE id = ?`).run(expiry, status, u.id);
    audit(req.user.id, 'user.license_approve', 'user', u.id, u.id === req.user.id ? `${expiry} (self)` : expiry);
    if (status === 'active' && u.status !== 'active') await mail.userApproved(u);
    return status === 'pending' ? 'הרישיון אושר. יש לאשר גם את המשתמש' : 'הרישיון החדש אושר';
  });

  userAction('license/reject', async (u, req, note) => {
    storage.remove(u.pending_license_file);
    db.prepare('UPDATE users SET pending_license_file = NULL, pending_license_expiry = NULL WHERE id = ?').run(u.id);
    audit(req.user.id, 'user.license_reject', 'user', u.id, note);
    await mail.licenseRequested(u, note || 'הרישיון שהועלה לא אושר');
    return 'הרישיון נדחה והמשתמש התבקש להעלות רישיון אחר';
  });

  userAction('make-admin', async (u, req) => {
    if (u.role === 'admin') return { type: 'warning', text: 'המשתמש כבר מנהל' };
    if (u.status !== 'active') return { type: 'error', text: 'ניתן למנות למנהל רק משתמש פעיל. יש לאשר את המשתמש קודם' };
    db.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ?").run(time.stamp(), u.id);
    audit(req.user.id, 'user.make_admin', 'user', u.id);
    await mail.roleChanged(u, true);
    return `${fullName(u)} מונה למנהל ונשלחה אליו הודעה`;
  });

  userAction('remove-admin', async (u, req) => {
    if (u.role !== 'admin') return { type: 'warning', text: 'המשתמש אינו מנהל' };
    db.prepare("UPDATE users SET role = 'user', admin_level = NULL, updated_at = ? WHERE id = ?").run(time.stamp(), u.id);
    audit(req.user.id, 'user.remove_admin', 'user', u.id);
    await mail.roleChanged(u, false);
    return `הרשאת המנהל של ${fullName(u)} הוסרה`;
  });

  userAction('level', async (u, req) => {
    if (u.role !== 'admin') return { type: 'error', text: 'רמת הרשאה קיימת רק למנהלים' };
    const level = LEVELS[req.body.level] ? req.body.level : 'manager';
    db.prepare('UPDATE users SET admin_level = ?, updated_at = ? WHERE id = ?').run(level === 'manager' ? null : level, time.stamp(), u.id);
    audit(req.user.id, 'user.admin_level', 'user', u.id, level);
    return `רמת ההרשאה של ${fullName(u)}: ${LEVELS[level]}`;
  });

  userAction('passkeys/remove', async (u, req) => {
    const n = require('../../passkeys').removeAll(u.id, req.user.id);
    return n ? `הוסרו ${n} מפתחות גישה של ${fullName(u)}` : { type: 'warning', text: 'אין מפתחות גישה' };
  });

  userAction('send-reset', async (u, req) => {
    const token = auth.createPasswordReset(u.id);
    const sent = await mail.passwordReset(u, token) && Boolean(config.smtp); // without SMTP it only reaches data/outbox
    if (sent) auth.markResetDelivered(token);
    audit(req.user.id, 'user.password_reset_sent', 'user', u.id, sent ? 'email' : 'shown to admin');
    if (sent) return `נשלח אל ${u.email} קישור לאיפוס סיסמה (תקף לשעה)`;
    // No e-mail reached the user: give the admin the link to pass on (WhatsApp, SMS…). Single use, valid one hour.
    return { passOn: { link: `${config.baseUrl}/password/reset?token=${encodeURIComponent(token)}`,
      text: `${config.smtp ? 'שליחת המייל נכשלה' : 'לא הוגדר שרת דואר, ולכן לא נשלח מייל'}. `
        + 'אפשר להעביר למשתמש את קישור האיפוס הזה (חד־פעמי, תקף לשעה, מוצג רק כאן):' } };
  });

  // A new password chosen by a manager (e.g. for someone who cannot receive e-mail). Not for your own account: that is
  // changed in the personal area, with the current password.
  const passwordFor = (req, res, u, error) => res.status(error ? 400 : 200).page('סיסמה חדשה', newPasswordPage(req, {
    action: `/admin/users/${u.id}/password`, user: { firstName: u.first_name, lastName: u.last_name, email: u.email },
    back: `/admin/users/${u.id}`, mailOn: Boolean(config.smtp), error,
  }));
  const notSelf = (req, res, u) => {
    if (u.id !== req.user.id) return true;
    res.flash('warning', 'את הסיסמה שלך משנים באזור האישי ← אבטחה, עם הסיסמה הנוכחית.');
    res.redirect(req.method === 'GET' ? 302 : 303, '/me/security');
    return false;
  };

  app.get('/admin/users/:id/password', requireAdmin, (req, res) => {
    const u = getUser(req.params.id);
    if (!u) return res.redirect('/admin/users');
    if (protectsMainAdmin(req, res, u)) return;
    if (notSelf(req, res, u)) passwordFor(req, res, u);
  });

  app.post('/admin/users/:id/password', requireAdmin, requireRecentAuth, async (req, res) => {
    const u = getUser(req.params.id);
    if (!u) return res.redirect(303, '/admin/users');
    if (u.role === 'admin' && !isOwner(req.user)) {
      res.flash('error', 'סיסמה למנהל אחר: רק הבעלים של האתר.');
      return res.redirect(303, `/admin/users/${u.id}`);
    }
    if (protectsMainAdmin(req, res, u)) return;
    if (!notSelf(req, res, u)) return;
    const password = String(req.body.password || '');
    const problem = passwordProblem(password, u);
    if (problem) return passwordFor(req, res, u, problem);
    // Off the main thread (~35 ms of CPU): other requests on the instance don't wait.
    const passwordHash = await auth.hashPasswordAsync(password);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, time.stamp(), u.id);
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(u.id);
    auth.destroyAllSessions(u.id);
    audit(req.user.id, 'user.password_set', 'user', u.id, u.email);
    const emailed = req.body.notify === '1' && Boolean(await mail.passwordSetByAdmin(u)) && Boolean(config.smtp);
    res.flash('success', `נקבעה סיסמה חדשה ל־${fullName(u)}. כל החיבורים שלו/ה נותקו${emailed ? ', ונשלח מייל שהסיסמה הוחלפה' : ''}. `
      + 'העבירו לו/ה את הסיסמה החדשה.');
    res.redirect(303, `/admin/users/${u.id}`);
  });

  userAction('note', async (u, req) => {
    db.prepare('UPDATE users SET admin_note = ? WHERE id = ?').run(String(req.body.admin_note || '').slice(0, 2000), u.id);
    return 'ההערה נשמרה';
  });

};
