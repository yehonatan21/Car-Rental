'use strict';
// Console: the list of clients, monitoring, a new client and importing an existing site.
const { audit } = require('../../db');
const time = require('../../time');
const config = require('../../config');
const provision = require('../../provision');
const master = require('../../master');
const alerts = require('../../alerts');
const { DEFAULT_COLOR, brand } = require('../../brand');
const { html, raw, postForm, field, fieldError, errorSummary, icon, pageHead } = require('../../views/html');
const { validEmail } = require('../public');
const { loginButton, waitingCount, waitingBox, stateBadge, dot, statusData, alertsCard, monitoringSection, versionLabel, setupNotice } = require('./views');

module.exports = ({ app, requireAdmin, backTo }) => {
  // ---------- All clients ----------
  app.get('/master', requireAdmin, async (req, res) => {
    let clients = master.list();
    // Addresses of new sites appear once their first deployment is ready.
    await Promise.all(clients.filter((c) => !c.url).map((c) => master.discoverUrl(c).catch(() => null)));
    clients = master.list();
    const statuses = await master.statusAll(clients);
    const online = statuses.filter((s) => s.online);
    const sum = (k) => online.reduce((n, s) => n + (s.data.counts?.[k] || 0), 0);
    res.page('לקוחות', html`
${pageHead('לקוחות', {
    iconName: 'dashboard', sub: 'כל אתרי הלקוחות. לכל לקוח אתר, מסד נתונים ומנהלים משלו.',
    actions: html`<a class="btn btn-primary" href="/master/clients/new">${icon('plus')} לקוח חדש</a>
      <a class="btn btn-light" href="/master/clients/import">${icon('login')} הוספת אתר קיים</a>
      <a class="btn btn-light" href="/master/metrics">${icon('chart')} ניטור</a>
      ${config.master ? '' : html`<a class="btn btn-light" href="/master/settings">${icon('settings')} חיבורים</a>`}`,
  })}
${setupNotice()}
<div class="stats">
  <div class="stat">${icon('car')}<b>${clients.length}</b><span>לקוחות</span></div>
  <div class="stat ${online.length < clients.length ? 'warn' : ''}">${icon('check')}<b>${online.filter((s) => !s.data.suspended).length}</b><span>אתרים פעילים</span></div>
  <div class="stat">${icon('users')}<b>${sum('users')}</b><span>משתמשים בכל האתרים</span></div>
</div>
<div class="stats stats-waiting">
  ${waitingBox(req, clients, statuses, 'pendingBookings', 'clock', 'בקשות הזמנה ממתינות לאישור', '/admin/bookings?status=pending')}
  ${waitingBox(req, clients, statuses, 'pendingUsers', 'userplus', 'הרשמות ורישיונות ממתינים לבדיקה', '/admin/users?status=pending')}
</div>
<section class="card">
${clients.length ? html`<table class="table">
<thead><tr><th>לקוח</th><th>מצב</th><th>משתמשים</th><th>בקשות ממתינות</th><th>הרשמות ממתינות</th><th>הזמנות קרובות</th><th>מנהל/ת</th><th><span class="sr-only">פעולות</span></th></tr></thead>
<tbody>${clients.map((c, i) => {
    const st = statuses[i];
    const d = statusData(st);
    return html`<tr>
  <td data-label="לקוח"><a class="client-name" href="${backTo(c)}">${dot(d?.branding?.color)}<b>${c.name}</b></a>
    ${c.url ? html`<br><a class="muted small" href="${c.url}" target="_blank" rel="noopener" dir="ltr">${c.url.replace(/^https?:\/\//, '')}</a>` : ''}</td>
  <td data-label="מצב">${stateBadge(c, st)} ${st.online ? versionLabel(d) : ''}</td>
  <td data-label="משתמשים">${d ? d.counts.users : '—'}</td>
  <td data-label="בקשות ממתינות">${d ? waitingCount(req, c, st, d.counts.pendingBookings, '/admin/bookings?status=pending') : '—'}</td>
  <td data-label="הרשמות ממתינות">${d ? waitingCount(req, c, st, d.counts.pendingUsers, '/admin/users?status=pending') : '—'}</td>
  <td data-label="הזמנות קרובות">${d ? d.counts.upcomingBookings : '—'}</td>
  <td data-label="מנהל/ת"><span dir="ltr">${c.manager_email || '—'}</span></td>
  <td><a class="btn btn-light btn-sm" href="${backTo(c)}">ניהול</a>
    ${st.online ? loginButton(req, c, '', html`${icon('login', 16)} כניסה כמנהל`, 'btn btn-light btn-sm') : ''}</td>
</tr>`;
  })}</tbody></table>` : html`<p class="empty">${icon('car', 28)}<span>${config.master ? 'עדיין אין לקוחות. צרו אתר ללקוח חדש, או הוסיפו את האתר שכבר קיים.'
    : `עדיין אין לקוחות נוספים. האתר הזה (${brand().name}) מנוהל כרגיל מהתפריט; כאן יוצרים ומנהלים את האתרים של לקוחות אחרים.`}</span></p>`}
</section>`);
  });

  // ---------- Monitoring: the accounts (Turso, Vercel), e-mail volume, jobs and each site's numbers ----------
  app.get('/master/metrics', requireAdmin, async (req, res) => {
    const { clients, statuses, acc, own, ownDb } = await alerts.snapshot({ fresh: req.query.fresh === '1' });
    res.page('ניטור', html`
${pageHead('ניטור', {
    iconName: 'chart', sub: html`חשבונות האירוח, מיילים, משימות מתוזמנות והנתונים של כל אתר. נתוני החשבונות נכון ל־${time.fmt(acc.at.slice(0, 16).replace('T', ' '))} UTC.`,
    actions: html`<a class="btn btn-light" href="/master/metrics?fresh=1">${icon('clock')} רענון</a>`,
  })}
${alertsCard(alerts.open(), alerts.recipients())}
${monitoringSection(req, clients, statuses, acc, own, ownDb)}`);
  });

  // Errors dealt with (src/alerts.js markHandled): one (site + fp) or several (item = "site:fp").
  app.post('/master/errors/handled', requireAdmin, (req, res) => {
    const ok = (x) => /^[a-z0-9-]{1,63}$/.test(x.site) && /^[0-9a-f]{12}$/.test(x.fp);
    const list = [].concat(req.body.item || []).map((v) => { const [site, fp] = String(v).split(':'); return { site, fp }; })
      .concat(req.body.site ? [{ site: String(req.body.site), fp: String(req.body.fp || '') }] : []).filter(ok).slice(0, 100);
    const n = alerts.markHandled(list, req.user.id);
    if (n) audit(req.user.id, 'master.errors_handled', 'master', null, list.map((x) => `${x.site}:${x.fp}`).join(', ').slice(0, 300));
    res.flash(n ? 'success' : 'error', n ? (n === 1 ? 'השגיאה סומנה כטופלה.' : `${n} שגיאות סומנו כטופלו.`) : 'לא נמצאה שגיאה לסימון.');
    res.redirect(303, '/master/metrics#errors');
  });

  // ---------- A new client ----------
  function newClientPage(req, { errors = [], v = {} } = {}) {
    const p = master.providers();
    const ready = p.turso && p.vercel && master.clientRepo();
    const smtp = master.sharedMailVars();
    const g = master.sharedGoogleVars();
    return html`
<div class="narrow">
  ${pageHead('לקוח חדש', { iconName: 'plus', sub: 'נוצרים אתר ומסד נתונים חדשים, נפרדים לגמרי מכל לקוח אחר.' })}
  ${ready ? '' : html`<div class="flash flash-warning">${icon('alert', 18)} כדי ליצור אתר מכאן צריך קודם לחבר את Turso ו־Vercel.
    <a href="/master/settings">להגדרת החיבורים</a>. אפשר גם <a href="/master/clients/import">להוסיף אתר שכבר קיים</a>.</div>`}
  ${errorSummary(errors)}
  ${postForm(req, '/master/clients/new', html`
    ${field('שם הלקוח', html`<input name="name" value="${v.name || ''}" maxlength="60" required>`, 'מופיע בראש האתר, בכותרות ובמיילים. הלקוח יוכל לשנות אותו.')}
    ${field('מזהה קצר באנגלית', html`<input name="slug" value="${v.slug || ''}" pattern="[a-z0-9][a-z0-9\\-]{0,30}" maxlength="32" dir="ltr" required placeholder="bne-adam">`,
    'אותיות קטנות באנגלית, ספרות ומקף. ממנו נגזרת הכתובת: car-rental-<מזהה>.vercel.app')}
    <h2 class="section-title">${icon('user')} מנהל/ת האתר</h2>
    ${field('דואר אלקטרוני', html`<input type="email" name="manager_email" value="${v.manager_email || ''}" dir="ltr" required>`,
    'כשהאתר יעלה, תשלחו מכאן הזמנה עם קישור לבחירת סיסמה.')}
    <div class="grid2">
      ${field('שם פרטי', html`<input name="manager_first_name" value="${v.manager_first_name || ''}" maxlength="60">`)}
      ${field('שם משפחה', html`<input name="manager_last_name" value="${v.manager_last_name || ''}" maxlength="60">`)}
    </div>
    <h2 class="section-title">${icon('settings')} מראה ופרטי קשר</h2>
    ${field('צבע ראשי', html`<input type="color" name="color" value="${v.color || DEFAULT_COLOR}">`)}
    <div class="grid2">
      ${field('טלפון ליצירת קשר', html`<input name="contact_phone" value="${v.contact_phone || ''}" dir="ltr" maxlength="30">`)}
      ${field('מייל ליצירת קשר', html`<input type="email" name="contact_email" value="${v.contact_email || ''}" dir="ltr" maxlength="120">`)}
    </div>
    <h2 class="section-title">${icon('file')} מיילים והתחברות</h2>
    ${smtp ? html`<label class="check"><input type="checkbox" name="shared_mail" value="1" ${v.shared_mail === undefined || v.shared_mail ? 'checked' : ''}>
      <span>שליחת המיילים של הלקוח מתיבת הדואר של מרכז הניהול (<span dir="ltr">${smtp.MAIL_FROM}</span>), בשם הלקוח</span></label>`
    : html`<p class="muted small">למרכז הניהול לא הוגדרה תיבת דואר, ולכן לאתר החדש לא יוגדרו מיילים. אפשר להוסיף אותם אחר כך בהגדרות הפרויקט שלו ב־Vercel.</p>`}
    ${g ? html`<label class="check"><input type="checkbox" name="shared_google" value="1" ${v.shared_google === undefined || v.shared_google ? 'checked' : ''}>
      <span>התחברות עם Google (דרך כתובת החזרה של ${g.GOOGLE_RELAY_URL === new URL(config.baseUrl).origin ? 'האתר הזה'
        : html`<span dir="ltr">${g.GOOGLE_RELAY_URL}</span>`}, בלי שינוי ב־Google Cloud)</span></label>
      ${g.GOOGLE_RELAY_URL === new URL(config.baseUrl).origin ? '' : html`<p class="muted small">האתר החדש יתווסף אוטומטית
        ל־<code dir="ltr">GOOGLE_RELAY_ALLOWED</code> של <span dir="ltr">${g.GOOGLE_RELAY_URL}</span>, שייבנה מחדש.</p>`}` : ''}
    <button class="btn btn-primary btn-block" ${ready ? '' : raw('disabled')}>${icon('plus')} יצירת האתר</button>
    <p class="muted small">היצירה לוקחת כמה שניות, ובניית האתר עצמו עוד כ־1–2 דקות.</p>`, 'class="card"')}
</div>`;
  }

  app.get('/master/clients/new', requireAdmin, (req, res) => res.page('לקוח חדש', newClientPage(req)));

  app.post('/master/clients/new', requireAdmin, async (req, res) => {
    const b = req.body;
    const v = {
      name: String(b.name || '').trim(), slug: String(b.slug || '').trim().toLowerCase(),
      manager_email: String(b.manager_email || '').trim().toLowerCase(),
      manager_first_name: String(b.manager_first_name || '').trim(), manager_last_name: String(b.manager_last_name || '').trim(),
      color: String(b.color || '').toLowerCase(), contact_phone: String(b.contact_phone || '').trim(), contact_email: String(b.contact_email || '').trim(),
      shared_mail: b.shared_mail === '1', shared_google: b.shared_google === '1',
    };
    const errors = [];
    if (!v.name) errors.push(fieldError('name', 'יש למלא את שם הלקוח'));
    if (!provision.validSlug(v.slug)) errors.push(fieldError('slug', 'המזהה הקצר: אותיות קטנות באנגלית, ספרות ומקף (עד 32 תווים, לא בהתחלה או בסוף)'));
    else if (master.get(v.slug)) errors.push(fieldError('slug', 'כבר יש לקוח עם המזהה הזה'));
    if (!validEmail(v.manager_email)) errors.push(fieldError('manager_email', 'כתובת הדואר האלקטרוני של המנהל/ת אינה תקינה'));
    if (v.contact_email && !validEmail(v.contact_email)) errors.push(fieldError('contact_email', 'כתובת המייל ליצירת קשר אינה תקינה'));
    if (v.color && !/^#[0-9a-f]{6}$/.test(v.color)) errors.push(fieldError('color', 'הצבע אינו תקין'));
    if (errors.length) return res.status(400).page('לקוח חדש', newClientPage(req, { errors, v }));
    let result;
    try {
      result = await master.createClient({
        slug: v.slug, name: v.name, managerEmail: v.manager_email, color: v.color && v.color !== DEFAULT_COLOR ? v.color : '',
        contactPhone: v.contact_phone, contactEmail: v.contact_email, sharedMail: v.shared_mail, sharedGoogle: v.shared_google,
      }, req.user.id);
    } catch (err) {
      console.error('[master] creating a client failed:', err.message);
      return res.status(502).page('לקוח חדש', newClientPage(req, {
        errors: [`יצירת האתר נכשלה: ${err.message}`, 'אפשר לנסות שוב עם אותו מזהה: מה שכבר נוצר ישמש שוב.'], v,
      }));
    }
    master.update(v.slug, { notes: [v.manager_first_name, v.manager_last_name].filter(Boolean).join(' ') ? `מנהל/ת: ${v.manager_first_name} ${v.manager_last_name}`.trim() : null });
    audit(req.user.id, 'master.client_create', null, null, `${v.slug}: ${result.database.name}, ${result.deployment.project}`);
    const created = `האתר של ${v.name} נוצר ונבנה עכשיו (בדרך כלל 1–2 דקות). כשהוא יעלה, שלחו מכאן הזמנה למנהל/ת.`;
    if (result.googleRelay?.error) {
      res.flash('warning', `${created} ההתחברות עם Google עוד לא תעבוד: האתר שדרכו היא עוברת לא עודכן (${result.googleRelay.error}). לחצו "העתקת הגדרות Google" בדף הלקוח.`);
    } else res.flash('success', created);
    res.redirect(303, backTo(result.client));
  });

  // ---------- A site that already exists (created by hand or with npm run new-client) ----------
  function importPage(req, { errors = [], v = {} } = {}) {
    return html`
<div class="narrow">
  ${pageHead('הוספת אתר קיים', { iconName: 'login', sub: 'אתר הזמנת רכב שכבר פועל (למשל האתר הראשון), כדי לנהל אותו מכאן.' })}
  ${errorSummary(errors)}
  ${postForm(req, '/master/clients/import', html`
    ${field('שם הלקוח', html`<input name="name" value="${v.name || ''}" maxlength="60" required>`)}
    ${field('מזהה קצר באנגלית', html`<input name="slug" value="${v.slug || ''}" pattern="[a-z0-9][a-z0-9\\-]{0,30}" maxlength="32" dir="ltr" required>`,
    'לשימוש פנימי. ממנו נגזר מפתח הניהול של האתר, ולכן אין לשנות אותו אחר כך.')}
    ${field('כתובת האתר', html`<input name="url" value="${v.url || ''}" dir="ltr" required placeholder="https://car-rental-brown-kappa.vercel.app">`)}
    ${field('שם הפרויקט ב־Vercel', html`<input name="vercel_project" value="${v.vercel_project || ''}" dir="ltr" placeholder="car-rental">`,
    'לא חובה. מאפשר להגדיר מכאן את מפתח הניהול, לבנות מחדש ולמחוק.')}
    ${field('שם מסד הנתונים ב־Turso', html`<input name="turso_db" value="${v.turso_db || ''}" dir="ltr">`, 'לא חובה. נדרש רק למחיקה מלאה מכאן.')}
    ${field('מייל המנהל/ת', html`<input type="email" name="manager_email" value="${v.manager_email || ''}" dir="ltr">`, 'לא חובה.')}
    <button class="btn btn-primary btn-block">הוספה לרשימה</button>`, 'class="card"')}
</div>`;
  }

  app.get('/master/clients/import', requireAdmin, (req, res) => res.page('הוספת אתר קיים', importPage(req)));

  app.post('/master/clients/import', requireAdmin, (req, res) => {
    const b = req.body;
    const v = {
      name: String(b.name || '').trim(), slug: String(b.slug || '').trim().toLowerCase(), url: String(b.url || '').trim(),
      vercel_project: String(b.vercel_project || '').trim(), turso_db: String(b.turso_db || '').trim(),
      manager_email: String(b.manager_email || '').trim().toLowerCase(),
    };
    const errors = [];
    const url = master.normalizeUrl(v.url);
    if (!v.name) errors.push(fieldError('name', 'יש למלא את שם הלקוח'));
    if (!provision.validSlug(v.slug)) errors.push(fieldError('slug', 'המזהה הקצר: אותיות קטנות באנגלית, ספרות ומקף'));
    else if (master.get(v.slug)) errors.push(fieldError('slug', 'כבר יש לקוח עם המזהה הזה'));
    if (!url) errors.push(fieldError('url', 'כתובת האתר אינה תקינה (למשל https://car-rental-brown-kappa.vercel.app)'));
    else if (master.list().some((c) => c.url === url)) errors.push(fieldError('url', 'האתר בכתובת הזו כבר ברשימה'));
    if (v.manager_email && !validEmail(v.manager_email)) errors.push(fieldError('manager_email', 'כתובת הדואר האלקטרוני של המנהל/ת אינה תקינה'));
    if (v.vercel_project && !/^[\w.-]{1,100}$/.test(v.vercel_project)) errors.push(fieldError('vercel_project', 'שם הפרויקט ב־Vercel אינו תקין'));
    if (v.turso_db && !/^[\w.-]{1,100}$/.test(v.turso_db)) errors.push(fieldError('turso_db', 'שם מסד הנתונים אינו תקין'));
    if (errors.length) return res.status(400).page('הוספת אתר קיים', importPage(req, { errors, v }));
    const c = master.add({ ...v, url, created_by: req.user.id });
    audit(req.user.id, 'master.client_import', null, null, `${c.slug}: ${url}`);
    res.flash('success', `${c.name} נוסף לרשימה. כדי לנהל אותו מכאן, צריך להגדיר בו את מפתח הניהול (הוראות למטה).`);
    res.redirect(303, backTo(c));
  });

};
