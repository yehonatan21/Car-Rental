'use strict';
// Manager's bookings pages: the list, new bookings and blocks, a booking's page, approve / reject / cancel.
const { db, defaultVehicle } = require('../../db');
const mail = require('../../mail');
const time = require('../../time');
const bookings = require('../../bookings');
const { html, filterBox, postForm, actionButton, field, pageOf, pager, icon, pageHead } = require('../../views/html');
const { later } = require('../../later');
const handover = require('../../handover');
const { handoverForm, handoverSummary } = require('../../views/handover');
const { fullName, bookingBadge, userBadge, getUser, guarded, safeBack, bookingsTable, approvalNotice, userOptions } = require('./shared');

module.exports = ({ app, requireAdmin }) => {
  // ---------- Bookings ----------
  app.get('/admin/bookings', requireAdmin, (req, res) => {
    const status = bookings.STATUS_LABELS[req.query.status] ? req.query.status : '';
    const q = String(req.query.q || '').trim();
    const from = time.isValidDate(req.query.from) ? req.query.from : '';
    const to = time.isValidDate(req.query.to) ? req.query.to : '';
    const kind = ['booking', 'block'].includes(req.query.kind) ? req.query.kind : '';
    const vehicles = db.prepare('SELECT * FROM vehicles ORDER BY id').all();
    const vehicleId = Number(req.query.vehicle) || 0;
    const where = [];
    const args = [];
    if (status) { where.push('b.status = ?'); args.push(status); }
    if (kind) { where.push('b.kind = ?'); args.push(kind); }
    if (vehicleId) { where.push('b.vehicle_id = ?'); args.push(vehicleId); }
    if (q) { where.push("(u.first_name || ' ' || u.last_name LIKE ? OR u.email LIKE ? OR b.block_reason LIKE ? OR b.purpose LIKE ?)"); args.push(...Array(4).fill(`%${q}%`)); }
    if (from) { where.push('b.end_at > ?'); args.push(from + 'T00:00'); }
    if (to) { where.push('b.start_at < ?'); args.push(time.addDays(to, 1) + 'T00:00'); }
    const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const p = pageOf(req, db.prepare(`SELECT COUNT(*) AS n FROM bookings b LEFT JOIN users u ON u.id = b.user_id ${whereSql}`).get(...args).n);
    const list = db.prepare(`SELECT b.*, u.first_name, u.last_name FROM bookings b LEFT JOIN users u ON u.id = b.user_id
      ${whereSql}
      ORDER BY CASE b.status WHEN 'pending' THEN 0 ELSE 1 END, b.start_at DESC LIMIT ? OFFSET ?`).all(...args, p.limit, p.offset);
    res.page('הזמנות', html`
${pageHead('הזמנות', {
    iconName: 'list', sub: 'בקשות ממתינות מופיעות ראשונות.',
    actions: html`<a class="btn btn-primary" href="/admin/bookings/new">${icon('plus')} הזמנה ידנית</a> <a class="btn btn-light" href="/admin/blocks/new">${icon('wrench')} חסימת מועד</a>`,
  })}
${filterBox([q, status, kind, vehicleId, from, to].filter(Boolean).length, html`<form class="filters" method="get">
  <input name="q" value="${q}" placeholder="שם משתמש, מייל או מטרה" aria-label="חיפוש הזמנות">
  <select name="status" aria-label="סינון לפי סטטוס"><option value="">כל הסטטוסים</option>
    ${Object.entries(bookings.STATUS_LABELS).map(([k, l]) => html`<option value="${k}" ${k === status ? 'selected' : ''}>${l}</option>`)}</select>
  <select name="kind" aria-label="סינון לפי סוג"><option value="">הזמנות וחסימות</option>
    <option value="booking" ${kind === 'booking' ? 'selected' : ''}>הזמנות בלבד</option>
    <option value="block" ${kind === 'block' ? 'selected' : ''}>חסימות בלבד</option></select>
  ${vehicles.length > 1 ? html`<select name="vehicle" aria-label="סינון לפי רכב"><option value="">כל הרכבים</option>
    ${vehicles.map((v) => html`<option value="${v.id}" ${v.id === vehicleId ? 'selected' : ''}>${v.plate}</option>`)}</select>` : ''}
  <label class="inline-label">מ־<input type="date" name="from" value="${from}"></label>
  <label class="inline-label">עד<input type="date" name="to" value="${to}"></label>
  <button class="btn btn-light">סינון</button>
</form>`)}
<section class="card">${bookingsTable(list, { req })}${pager(req, p)}</section>`);
  });

  app.get('/admin/bookings/new', requireAdmin, (req, res) => {
    const start = time.isValidLocal(req.query.start) ? req.query.start : '';
    const end = start ? time.addMinutes(start, 120) : '';
    res.page('הזמנה ידנית', html`
<div class="narrow">
  ${pageHead('הזמנה ידנית', { iconName: 'plus', sub: 'הזמנה שהמנהל יוצר עבור משתמש מאושרת מיד.' })}
  <p class="muted small">לחסימת זמן לתחזוקה <a href="/admin/blocks/new?start=${start}">השתמשו בחסימת מועד</a>.</p>
  ${postForm(req, '/admin/bookings/new', html`
    ${field('משתמש', html`<select name="user_id" required><option value="">בחירה…</option>${userOptions(req.query.user)}</select>`)}
    <div class="grid2">
      ${field('איסוף', html`<input type="datetime-local" name="start" value="${start}" required>`)}
      ${field('החזרה', html`<input type="datetime-local" name="end" value="${end}" required>`)}
    </div>
    <div class="duration-chips" role="group" aria-label="משך מהיר" hidden>
      <span class="muted small">משך:</span><button type="button" class="chip" data-dur="120">שעתיים</button><button type="button" class="chip" data-dur="300">חצי יום</button><button type="button" class="chip" data-dur="1440">יום שלם</button></div>
    ${field('מטרה', html`<input name="purpose" maxlength="200">`)}
    ${field('הערות', html`<textarea name="notes" maxlength="5000" rows="2"></textarea>`)}
    <label class="check"><input type="checkbox" name="notify" value="1" checked> <span>שליחת מייל אישור למשתמש</span></label>
    <button class="btn btn-primary btn-block">יצירת הזמנה מאושרת</button>`, 'class="card" data-times')}
</div>`);
  });

  app.post('/admin/bookings/new', requireAdmin, guarded((req) => `/admin/bookings/new?start=${encodeURIComponent(req.body.start || '')}`, async (req, res) => {
    const b = bookings.createManual(req.user.id, {
      vehicleId: defaultVehicle().id, userId: Number(req.body.user_id), start: String(req.body.start || ''), end: String(req.body.end || ''),
      purpose: String(req.body.purpose || '').trim(), notes: String(req.body.notes || '').trim(),
    });
    const notifyUser = req.body.notify === '1';
    const [type, text] = approvalNotice(b, await later(() => mail.bookingApproved(b, { approvedBy: fullName(req.user), notifyUser }), 'approval e-mails'), { notifyUser });
    res.flash(type, text.replace('ההזמנה אושרה', 'ההזמנה נוצרה ואושרה'));
    res.redirect(`/admin/bookings/${b.id}`);
  }));

  app.get('/admin/blocks/new', requireAdmin, (req, res) => {
    const start = time.isValidLocal(req.query.start) ? req.query.start : '';
    res.page('חסימת מועד', html`
<div class="narrow">
  ${pageHead('חסימת מועד ביומן', { iconName: 'wrench', sub: 'סימון שהרכב אינו זמין (טיפול, תקלה, שימוש פנימי) ללא יצירת הזמנה בשם משתמש.' })}
  ${postForm(req, '/admin/blocks/new', html`
    <div class="grid2">
      ${field('מ־', html`<input type="datetime-local" name="start" value="${start}" required>`)}
      ${field('עד', html`<input type="datetime-local" name="end" required>`)}
    </div>
    ${field('סיבה', html`<input name="reason" required maxlength="200" list="reasons" placeholder="טיפול תקופתי">`)}
    <datalist id="reasons"><option value="טיפול תקופתי"><option value="תקלה"><option value="שימוש פנימי"><option value="טסט"></datalist>
    <button class="btn btn-primary btn-block">חסימה</button>`, 'class="card"')}
</div>`);
  });

  app.post('/admin/blocks/new', requireAdmin, guarded('/admin/blocks/new', (req, res) => {
    const b = bookings.createBlock(req.user.id, {
      vehicleId: defaultVehicle().id, start: String(req.body.start || ''), end: String(req.body.end || ''), reason: String(req.body.reason || '').trim(),
    });
    res.flash('success', 'המועד נחסם ביומן');
    res.redirect(`/admin/bookings/${b.id}`);
  }));

  app.get('/admin/bookings/:id', requireAdmin, (req, res) => {
    const b = bookings.getBooking(Number(req.params.id));
    if (!b) return res.redirect('/'); // an old or mistyped link: back to the main page
    const history = db.prepare(`SELECT h.*, u.first_name, u.last_name FROM booking_history h LEFT JOIN users u ON u.id = h.actor_id
      WHERE booking_id = ? ORDER BY h.id`).all(b.id);
    const conflicts = b.status === 'pending' ? bookings.findConflicts(b.vehicle_id, b.start_at, b.end_at, { excludeId: b.id }) : [];
    const competing = ['pending', 'approved'].includes(b.status) ? bookings.findPendingOverlaps(b.vehicle_id, b.start_at, b.end_at, b.id) : [];
    const user = b.user_id ? getUser(b.user_id) : null;
    const problems = user && b.status === 'pending' ? bookings.eligibilityProblems(user, b.end_at) : [];
    res.page(`הזמנה #${b.id}`, html`
<p><a class="back" href="/admin/bookings">${icon('arrow', 16)} חזרה להזמנות</a></p>
${pageHead(`${b.kind === 'block' ? 'חסימת יומן' : 'הזמנה'} #${b.id}`, { iconName: b.kind === 'block' ? 'wrench' : 'calendar', sub: `${time.fmt(b.start_at)} – ${time.fmt(b.end_at)}`, actions: bookingBadge(b.status) })}
<div class="grid2">
  <section class="card">
    <h2 class="section-title">${icon('file')} פרטים</h2>
    <dl class="dl">
      ${user ? html`<dt>משתמש</dt><dd><a href="/admin/users/${user.id}">${fullName(user)}</a> ${userBadge(user.status)}<br>
        <a href="tel:${user.phone}">${user.phone}</a> · ${user.email}</dd>` : html`<dt>סיבה</dt><dd>${b.block_reason}</dd>`}
      <dt>רכב</dt><dd>${b.make} ${b.model} (${b.plate})</dd>
      <dt>איסוף</dt><dd>${time.fmtLong(b.start_at)}</dd>
      <dt>החזרה</dt><dd>${time.fmtLong(b.end_at)}</dd>
      <dt>משך</dt><dd>${time.hoursBetween(b.start_at, b.end_at).toFixed(1)} שעות</dd>
      ${b.purpose ? html`<dt>מטרה</dt><dd>${b.purpose}</dd>` : ''}
      ${b.notes ? html`<dt>הערות</dt><dd class="pre">${b.notes}</dd>` : ''}
      <dt>נוצרה</dt><dd>${time.fmt(b.created_at)}</dd>
    </dl>
  </section>
  <section class="card">
    <h2 class="section-title">${icon('check')} בדיקת זמינות ופעולות</h2>
    ${b.status === 'pending' ? (conflicts.length
      ? html`<div class="flash flash-error">המועד מתנגש עם:<ul>${conflicts.map((c) => html`<li><a href="/admin/bookings/${c.id}">
          ${c.kind === 'block' ? 'חסימה: ' + c.block_reason : fullName(c)}</a> ${time.fmt(c.start_at)}–${time.fmt(c.end_at)}</li>`)}</ul></div>`
      : html`<div class="flash flash-success">הרכב פנוי במועד זה</div>`) : ''}
    ${problems.length ? html`<div class="flash flash-error">${problems.join('. ')}</div>` : ''}
    ${competing.length ? html`<p><b>בקשות ממתינות נוספות לאותו מועד:</b></p><ul>${competing.map((c) => html`<li>
      <a href="/admin/bookings/${c.id}">${fullName(c)}</a> ${time.fmt(c.start_at)}–${time.fmt(c.end_at)} (הוגשה ${time.fmt(c.created_at)})</li>`)}</ul>`
      : html`<p class="muted">אין בקשות מתחרות.</p>`}
    <div class="actions-grid">
      ${b.status === 'pending' ? actionButton(req, `/admin/bookings/${b.id}/approve`, 'אישור ההזמנה', { cls: 'btn-primary' }) : ''}
      ${b.status === 'pending' ? actionButton(req, `/admin/bookings/${b.id}/reject`, 'דחייה', { cls: 'btn-danger', note: true }) : ''}
      ${b.status === 'approved' && !b.picked_up_at ? actionButton(req, `/admin/bookings/${b.id}/cancel`, b.kind === 'block' ? 'הסרת החסימה' : 'ביטול ההזמנה', { cls: 'btn-danger', note: b.kind !== 'block', confirm: 'לבטל?' }) : ''}
    </div>
  </section>
</div>
${handoverSummary(b, handover.photos(b.id), (p) => `/admin/bookings/${b.id}/photos/${p.id}`)}
${b.kind === 'booking' && b.status === 'approved' && b.start_at <= time.now() ? handoverForm(req, b, `/admin/bookings/${b.id}`) : ''}
<section class="card">
  <h2 class="section-title">${icon('clock')} היסטוריית שינויים</h2>
  <table class="table"><thead><tr><th>מועד</th><th>שינוי</th><th>על ידי</th><th>הערה</th></tr></thead><tbody>
  ${history.map((h) => html`<tr>
    <td data-label="מועד">${time.fmt(h.at)}</td>
    <td data-label="שינוי">${h.from_status ? bookings.STATUS_LABELS[h.from_status] + ' ← ' : ''}${bookings.STATUS_LABELS[h.to_status]}</td>
    <td data-label="על ידי">${h.actor_id ? fullName(h) : 'מערכת'}</td>
    <td data-label="הערה">${h.note || ''}</td></tr>`)}
  </tbody></table>
</section>`);
  });

  app.post('/admin/bookings/:id/approve', requireAdmin, guarded((req) => safeBack(req.body.back) || `/admin/bookings/${req.params.id}`, async (req, res) => {
    const b = bookings.approve(Number(req.params.id), req.user.id);
    const [type, text] = approvalNotice(b, await later(() => mail.bookingApproved(b, { approvedBy: fullName(req.user) }), 'approval e-mails'));
    const competing = bookings.findPendingOverlaps(b.vehicle_id, b.start_at, b.end_at, b.id);
    res.flash(competing.length ? 'warning' : type, competing.length
      ? `${text} יש ${competing.length} בקשות ממתינות נוספות לאותו מועד שכבר לא ניתן לאשר – מומלץ לדחות אותן.`
      : text);
    res.redirect(303, safeBack(req.body.back) || `/admin/bookings/${b.id}`);
  }));

  app.post('/admin/bookings/:id/reject', requireAdmin, guarded((req) => safeBack(req.body.back) || `/admin/bookings/${req.params.id}`, async (req, res) => {
    const note = String(req.body.note || '').trim().slice(0, 500);
    const b = bookings.reject(Number(req.params.id), req.user.id, note);
    await later(() => mail.bookingRejected(b, note), 'rejection e-mail');
    res.flash('success', 'הבקשה נדחתה והמשתמש עודכן');
    res.redirect(303, safeBack(req.body.back) || '/admin/bookings?status=pending');
  }));

  app.post('/admin/bookings/:id/cancel', requireAdmin, guarded((req) => `/admin/bookings/${req.params.id}`, async (req, res) => {
    const note = String(req.body.note || '').trim().slice(0, 500);
    const b = bookings.cancel(Number(req.params.id), req.user, note);
    if (b.kind === 'booking') await later(() => mail.bookingCancelled(b, true, note), 'cancellation e-mails');
    res.flash('success', b.kind === 'block' ? 'החסימה הוסרה' : 'ההזמנה בוטלה ונשלחה הודעה');
    res.redirect(`/admin/bookings/${b.id}`);
  }));

};
