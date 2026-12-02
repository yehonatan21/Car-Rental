'use strict';
// Pickup and return (src/handover.js): the driver's page for a booking, and the same actions for a manager on the
// booking's page. Photos are served only to the booking's driver and to managers, never cached.
const path = require('node:path');
const time = require('../time');
const mail = require('../mail');
const storage = require('../storage');
const bookings = require('../bookings');
const handover = require('../handover');
const { later } = require('../later');
const { html, icon, pageHead, badge } = require('../views/html');
const { handoverForm, handoverSummary } = require('../views/handover');

const discard = (req) => { for (const f of req.files || []) storage.discard(f); };

module.exports = ({ app, requireLogin, requireAdmin, photoUpload }) => {
  /** Runs a pickup or return for the base path's role, then goes back to where it came from. */
  const record = (step, back) => async (req, res) => {
    const id = Number(req.params.id);
    try {
      if ((req.files || []).some((f) => !f.mimetype.startsWith('image/'))) throw new bookings.BookingError('אפשר לצרף רק תמונות (JPG, PNG, WebP, HEIC)');
      if (step === 'pickup') {
        handover.pickUp(id, req.user, req.body, req.files);
        res.flash('success', 'האיסוף נרשם. נסיעה טובה!');
      } else {
        const { booking, damage } = handover.returnCar(id, req.user, req.body, req.files);
        if (damage) await later(() => mail.damageReported(booking, damage), 'damage report e-mail');
        res.flash('success', damage ? 'ההחזרה נרשמה, והמנהלים קיבלו את הדיווח על הנזק. תודה!' : 'ההחזרה נרשמה. תודה!');
      }
    } catch (err) {
      discard(req);
      if (!(err instanceof bookings.BookingError)) throw err;
      res.flash('error', err.message);
    }
    res.redirect(303, back(id));
  };

  const sendPhoto = async (req, res, b) => {
    const p = b && handover.photos(b.id).find((x) => x.id === Number(req.params.photo));
    const stored = p && await storage.open(p.file);
    if (!stored) return res.sendStatus(404);
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Disposition', 'inline');
    res.type(path.extname(p.file));
    await stored.pipe(res);
  };

  // ---------- The driver ----------
  const own = (req) => {
    const b = bookings.getBooking(Number(req.params.id));
    return b && b.user_id === req.user.id && b.kind === 'booking' ? b : null;
  };

  app.get('/me/bookings/:id/handover', requireLogin, (req, res) => {
    const b = own(req);
    if (!b) return res.redirect('/me/bookings');
    const photos = handover.photos(b.id);
    res.page(`איסוף והחזרה · ${time.fmt(b.start_at)}`, html`
<p><a class="back" href="/me/bookings">${icon('arrow', 16)} חזרה להזמנות שלי</a></p>
${pageHead('איסוף והחזרה של הרכב', { iconName: 'car', sub: `${time.fmt(b.start_at)} – ${time.fmt(b.end_at)}`, actions: badge(b.status, bookings.STATUS_LABELS[b.status]) })}
<div class="narrow">
  ${handoverForm(req, b, `/me/bookings/${b.id}`)}
  ${handoverSummary(b, photos, (p) => `/me/bookings/${b.id}/photos/${p.id}`)}
  ${b.instructions && !b.returned_at ? html`<section class="card"><h2 class="section-title">${icon('file')} הנחיות לרכב</h2><p class="pre">${b.instructions}</p></section>` : ''}
</div>`);
  });
  app.post('/me/bookings/:id/pickup', requireLogin, photoUpload, record('pickup', (id) => `/me/bookings/${id}/handover`));
  app.post('/me/bookings/:id/return', requireLogin, photoUpload, record('return', (id) => `/me/bookings/${id}/handover`));
  app.get('/me/bookings/:id/photos/:photo', requireLogin, (req, res) => sendPhoto(req, res, own(req)));

  // ---------- A manager, from the booking's page ----------
  app.post('/admin/bookings/:id/pickup', requireAdmin, photoUpload, record('pickup', (id) => `/admin/bookings/${id}#handover-details`));
  app.post('/admin/bookings/:id/return', requireAdmin, photoUpload, record('return', (id) => `/admin/bookings/${id}#handover-details`));
  app.get('/admin/bookings/:id/photos/:photo', requireAdmin, (req, res) => sendPhoto(req, res, bookings.getBooking(Number(req.params.id))));
};
