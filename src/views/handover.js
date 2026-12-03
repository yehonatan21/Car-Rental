'use strict';
// Pickup and return on the page (src/handover.js): the driver's forms, phone first, and what was recorded, for the
// driver's and the manager's booking pages.
const config = require('../config');
const time = require('../time');
const handover = require('../handover');
const { html, raw, postForm, field, icon, badge } = require('./html');

const km = (n) => (n == null ? '—' : `${Number(n).toLocaleString('he-IL')} ק״מ`);
const fuel = (n) => (n == null ? '—' : handover.FUEL_LEVELS[n]); // only the gauge's five levels are ever stored

/** The fuel gauge as five large buttons (radio), easy to hit with a thumb. */
const fuelChoice = (required) => html`<fieldset class="field fuel-choice"><legend>מצב הדלק</legend>
  <div class="choice-row">${Object.entries(handover.FUEL_LEVELS).map(([v, label]) => html`<label class="choice">
    <input type="radio" name="fuel" value="${v}" ${required ? raw('required') : ''}><span>${label}</span></label>`)}</div></fieldset>`;

/** Up to 4 photos, taken with the phone's camera or chosen; app.js makes them small before sending. */
const photosInput = (label) => field(label, html`<input type="file" name="photos" accept="image/*" capture="environment" multiple
  data-photos="4" data-max-bytes="${config.uploadMaxBytes}">`, 'עד 4 תמונות. מומלץ: ארבע פינות הרכב, ולוח המחוונים (קילומטרים ודלק).');

/**
 * The form for the next step of a booking (pickup or return), or nothing. `base` is where it posts
 * (/me/bookings/:id or /admin/bookings/:id); a manager's return may leave the readings empty.
 */
function handoverForm(req, b, base) {
  const { step, reason } = handover.nextStep(b, req.user);
  if (!step) return reason ? html`<p class="muted">${icon('clock', 18)} ${reason}</p>` : '';
  const forDriver = req.user.id === b.user_id;
  const required = forDriver || step === 'pickup';
  const odometer = field('קריאת מד הקילומטרים', html`<input type="text" name="odometer" inputmode="numeric" pattern="[0-9,]*" autocomplete="off"
    ${required ? raw('required') : ''} ${b.odometer_start != null ? raw(`min="${Number(b.odometer_start)}"`) : ''}>`,
  step === 'return' && b.odometer_start != null ? `באיסוף: ${km(b.odometer_start)}` : 'המספר שמופיע בלוח המחוונים');
  if (step === 'pickup') {
    return postForm(req, `${base}/pickup`, html`
    <h2 class="section-title">${icon('car')} איסוף הרכב</h2>
    <p class="muted small">לפני הנסיעה: רשמו את הקילומטרים ואת הדלק, וצלמו את הרכב. כך ברור מה היה מצבו כשקיבלתם אותו.</p>
    ${odometer}
    ${fuelChoice(true)}
    ${photosInput('תמונות הרכב')}
    ${field('נזק או תקלה שכבר קיימים', html`<textarea name="note" rows="2" maxlength="1000" placeholder="לא חובה"></textarea>`)}
    <div class="form-actions"><button class="btn btn-primary btn-block">${icon('check')} קיבלתי את הרכב</button></div>`,
    'enctype="multipart/form-data" class="card handover-form" id="handover"');
  }
  return postForm(req, `${base}/return`, html`
    <h2 class="section-title">${icon('car')} החזרת הרכב</h2>
    <p class="muted small">${forDriver ? 'בסיום הנסיעה, כשהרכב חנה במקומו: רשמו את הקילומטרים ואת הדלק, וצלמו את הרכב.'
      : 'רישום ההחזרה על ידי מנהל. הקריאות אינן חובה, אבל עדיף לרשום אותן.'}</p>
    ${b.end_at < time.now() ? html`<p class="flash flash-warning">${icon('alert', 18)} מועד ההחזרה היה ${time.fmt(b.end_at)}.</p>` : ''}
    ${odometer}
    ${fuelChoice(required)}
    ${photosInput('תמונות הרכב')}
    ${field('נזק, תקלה או משהו שהמנהל צריך לדעת', html`<textarea name="damage" rows="3" maxlength="1000" placeholder="לא חובה. אם יש נזק, המנהלים יקבלו הודעה"></textarea>`)}
    <div class="form-actions"><button class="btn btn-primary btn-block">${icon('check')} החזרתי את הרכב</button></div>`,
  'enctype="multipart/form-data" class="card handover-form" id="handover"');
}

/** What was recorded at pickup and return, with the photos (photoUrl(photo) → where to see each). */
function handoverSummary(b, photos, photoUrl) {
  if (!b.picked_up_at && !b.returned_at) return '';
  const driven = b.odometer_end != null && b.odometer_start != null ? b.odometer_end - b.odometer_start : null;
  const late = b.returned_at && b.returned_at.replace(' ', 'T').slice(0, 16) > b.end_at;
  const gallery = (stage) => {
    const list = photos.filter((p) => p.stage === stage);
    return list.length ? html`<div class="photo-row">${list.map((p) => html`<a href="${photoUrl(p)}" target="_blank" rel="noopener">
      <img src="${photoUrl(p)}" alt="תמונה ${stage === 'pickup' ? 'מהאיסוף' : 'מההחזרה'}" loading="lazy" width="96" height="72"></a>`)}</div>` : '';
  };
  return html`<section class="card" id="handover-details">
  <h2 class="section-title">${icon('car')} איסוף והחזרה</h2>
  <dl class="dl">
    <dt>נאסף</dt><dd>${b.picked_up_at ? html`${time.fmt(b.picked_up_at)} · ${km(b.odometer_start)} · דלק: ${fuel(b.fuel_start)}` : 'לא נרשם'}</dd>
    ${gallery('pickup') ? html`<dt>תמונות באיסוף</dt><dd>${gallery('pickup')}</dd>` : ''}
    <dt>הוחזר</dt><dd>${b.returned_at ? html`${time.fmt(b.returned_at)} · ${km(b.odometer_end)} · דלק: ${fuel(b.fuel_end)}
      ${late ? html` ${badge('rejected', 'באיחור')}` : ''}` : 'עדיין לא'}</dd>
    ${gallery('return') ? html`<dt>תמונות בהחזרה</dt><dd>${gallery('return')}</dd>` : ''}
    ${driven != null ? html`<dt>נסיעה</dt><dd>${km(driven)}</dd>` : ''}
    ${b.damage_note ? html`<dt>נזק / הערות</dt><dd class="pre">${b.damage_note}</dd>` : ''}
  </dl>
</section>`;
}

module.exports = { handoverForm, handoverSummary, km, fuel };
