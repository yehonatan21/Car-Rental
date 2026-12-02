'use strict';
// Manager's car page: its details, status and documents.
const { db, audit, defaultVehicle } = require('../../db');
const time = require('../../time');
const bookings = require('../../bookings');
const { html, postForm, field, icon, pageHead, VEHICLE_STATUS } = require('../../views/html');
const documents = require('../documents');
const { fullName } = require('./shared');

module.exports = ({ app, requireAdmin }) => {
  // ---------- Vehicle ----------
  app.get('/admin/vehicle', requireAdmin, (req, res) => {
    const v = defaultVehicle();
    const ready = bookings.vehicleReady(v);
    const plate = ready ? v.plate : '';
    // In service: the approved bookings from now on, whose people may need to hear about it.
    const affected = v.status === 'service' ? db.prepare(`SELECT b.*, u.first_name, u.last_name, u.email FROM bookings b JOIN users u ON u.id = b.user_id
      WHERE b.vehicle_id = ? AND b.kind = 'booking' AND b.status = 'approved' AND b.end_at > ? ORDER BY b.start_at`).all(v.id, time.now()) : [];
    res.page('ניהול הרכב', html`
<div class="narrow">
  ${pageHead('ניהול הרכב', { iconName: 'car', sub: ready ? html`${[v.make, v.model].filter(Boolean).join(' ')} · ${v.plate} · ${VEHICLE_STATUS[v.status]}` : 'פרטי הרכב עדיין לא הוזנו' })}
  ${ready ? '' : html`<div class="flash flash-warning"><b>הזמנות סגורות עד שיוזנו פרטי הרכב.</b> מלאו לפחות את מספר הרישוי ושמרו.</div>`}
  ${v.status === 'service' ? html`<section class="card alert" id="service">
    <h2 class="section-title">${icon('wrench')} הרכב בטיפול</h2>
    <p>כל עוד הרכב בטיפול, אי אפשר להגיש, לאשר או ליצור הזמנות חדשות. הזמנות שכבר אושרו נשארות, ולכן כדאי לעדכן את בעליהן.</p>
    ${affected.length ? html`<ul class="plain">${affected.map((b) => html`<li><a href="/admin/bookings/${b.id}">${fullName(b)}</a> –
      ${time.fmt(b.start_at)}–${time.fmt(b.end_at)} · <a href="mailto:${b.email}" dir="ltr">${b.email}</a></li>`)}</ul>`
    : html`<p class="muted">אין הזמנות מאושרות קרובות.</p>`}
    ${postForm(req, '/admin/vehicle/available', html`<button class="btn btn-primary">${icon('check', 16)} הרכב חזר לשירות</button>`)}
  </section>` : ''}
  ${postForm(req, '/admin/vehicle', html`
    <h2 class="section-title">${icon('car')} פרטי הרכב ומועדים</h2>
    <div class="grid2">
      ${field('מספר רישוי', html`<input name="plate" value="${plate}" required placeholder="12-345-67" dir="ltr">`)}
      ${field('סטטוס', html`<select name="status">${Object.entries(VEHICLE_STATUS).map(([k, l]) => html`<option value="${k}" ${k === v.status ? 'selected' : ''}>${l}</option>`)}</select>`,
        '"בטיפול" ו"מושבת" חוסמים הגשה, אישור ויצירה של הזמנות חדשות')}
      ${field('יצרן', html`<input name="make" value="${v.make}">`)}
      ${field('דגם', html`<input name="model" value="${v.model}">`)}
      ${field('חידוש ביטוח', html`<input type="date" name="insurance_renewal" value="${v.insurance_renewal}">`)}
      ${field('חידוש רישיון רכב (טסט)', html`<input type="date" name="registration_renewal" value="${v.registration_renewal}">`)}
      ${field('טיפול הבא', html`<input type="date" name="next_service" value="${v.next_service}">`)}
    </div>
    ${field('הנחיות לנהג (יופיעו במייל האישור)', html`<textarea name="instructions" rows="3" placeholder="מיקום החניה, איסוף מפתח, כרטיס דלק…">${v.instructions}</textarea>`)}
    ${field('הערות מנהל (פנימי)', html`<textarea name="notes" maxlength="5000" rows="3">${v.notes}</textarea>`)}
    <button class="btn btn-primary btn-block">שמירה</button>`, 'class="card"')}
  ${documents.documentsCard(req, v)}
  <nav class="quick" aria-label="תחזוקה">
    <a href="/admin/blocks/new">${icon('wrench')}חסימת מועד<small>לטיפול או תחזוקה</small></a>
    <a href="/admin/bookings?kind=block">${icon('list')}חסימות קיימות<small>צפייה וביטול</small></a>
  </nav>
</div>`);
  });

  app.post('/admin/vehicle', requireAdmin, (req, res) => {
    const v = defaultVehicle();
    const b = req.body;
    const date = (x) => (time.isValidDate(x) ? x : null);
    const status = VEHICLE_STATUS[b.status] ? b.status : v.status;
    const plate = String(b.plate || '').trim();
    if (!plate || plate === '00-000-00') {
      res.flash('error', 'יש להזין את מספר הרישוי של הרכב');
      return res.redirect(303, '/admin/vehicle');
    }
    db.prepare(`UPDATE vehicles SET plate = ?, make = ?, model = ?, status = ?, insurance_renewal = ?, registration_renewal = ?,
      next_service = ?, instructions = ?, notes = ? WHERE id = ?`).run(plate, String(b.make || '').trim(),
      String(b.model || '').trim(), status, date(b.insurance_renewal), date(b.registration_renewal), date(b.next_service),
      String(b.instructions || '').trim(), String(b.notes || '').trim(), v.id);
    audit(req.user.id, 'vehicle.update', 'vehicle', v.id, status);
    res.flash('success', status === 'service' && v.status !== 'service'
      ? 'פרטי הרכב נשמרו. הרכב בטיפול: הזמנות חדשות חסומות עד שיחזור לשירות.' : 'פרטי הרכב נשמרו');
    res.redirect('/admin/vehicle');
  });

  app.post('/admin/vehicle/available', requireAdmin, (req, res) => {
    const v = defaultVehicle();
    db.prepare("UPDATE vehicles SET status = 'available' WHERE id = ?").run(v.id);
    audit(req.user.id, 'vehicle.update', 'vehicle', v.id, 'available');
    res.flash('success', 'הרכב חזר לשירות ואפשר להזמין אותו שוב.');
    res.redirect(303, '/admin/vehicle');
  });

};
