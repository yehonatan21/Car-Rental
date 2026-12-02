'use strict';
// Console: one client's page and every action on it, its users' passwords, shared mail, deleting it.
const fs = require('node:fs');
const { audit } = require('../../db');
const { passwordProblem } = require('../../passwords');
const time = require('../../time');
const config = require('../../config');
const storage = require('../../storage');
const master = require('../../master');
const { html, raw, postForm, field, badge, icon, pageHead, newPasswordPage: passwordPage } = require('../../views/html');
const { validEmail } = require('../public');
const { fullName, LOGO_TYPES, LOGO_MAX_BYTES, isMainAdmin, ROLE_LABEL, isNew, loginButton, stateBadge, dot, statusData, keyExpiry, versionLabel } = require('./views');

module.exports = ({ app, requireAdmin, logoUpload, backTo, withClient, clientAction, requireMain }) => {
  // ---------- One client ----------
  app.get('/master/clients/:slug', requireAdmin, withClient(async (req, res, c) => {
    if (!c.url) await master.discoverUrl(c).catch(() => null);
    c = master.get(c.slug);
    const st = await master.statusOf(c);
    const d = statusData(st);
    let admins = null;
    if (st.online) admins = (await master.call(c, 'GET', '/api/manage/admins').catch(() => null))?.admins || null;
    const p = master.providers();
    const project = c.vercel_project_id || c.vercel_project;
    const tokenProblem = ['unauthorized', 'not_enabled', 'not_app'].includes(st.kind) && !(isNew(c) && st.kind === 'not_app');

    res.page(c.name, html`
${pageHead(html`${dot(d?.branding?.color)} ${c.name}`, {
    sub: html`${c.url ? html`<a href="${c.url}" target="_blank" rel="noopener" dir="ltr">${c.url}</a> · ` : ''}<span dir="ltr">${c.slug}</span> · ${stateBadge(c, st)}`,
    actions: html`${st.online ? loginButton(req, c, '', html`${icon('login')} כניסה כמנהל`, 'btn btn-primary') : ''}
      <a class="btn btn-light" href="/master">${icon('arrow')} לכל הלקוחות</a>`,
  })}
${st.online ? '' : html`<div class="card alert">
  <h2 class="section-title">${icon('alert')} ${!c.url || (isNew(c) && !tokenProblem) ? 'האתר עדיין לא זמין' : 'אין חיבור לאתר'}</h2>
  <p>${!c.url && isNew(c) ? 'האתר נבנה עכשיו ב־Vercel. רעננו את הדף בעוד דקה.' : st.error}</p>
  ${isNew(c) && !tokenProblem ? html`<p><a class="btn btn-light btn-sm" href="${backTo(c)}">רענון</a></p>` : ''}
  ${tokenProblem ? html`<p>כדי לנהל את האתר מכאן, צריך להגדיר בו את מפתח הניהול:</p>
    <ol>
      <li>ב־Vercel ← הפרויקט${project ? html` <b dir="ltr">${project}</b>` : ''} ← Settings ← Environment Variables, הוסיפו משתנה בשם
        <code>MANAGE_TOKEN</code> (Sensitive, Production) עם הערך:<br>${isMainAdmin(req.user)
    ? html`<code class="select-all" dir="ltr">${master.manageToken(c.slug)}</code>`
    : html`<span class="muted">(הערך מוצג רק למנהל/ת הראשי/ת של מרכז הניהול. אפשר להשתמש בכפתור "להגדיר אוטומטית" למטה.)</span>`}</li>
      <li>Deployments ← Redeploy, ואחרי כדקה רעננו את הדף.</li>
    </ol>
    ${project && p.vercel ? postForm(req, backTo(c, '/install-token'), html`<button class="btn btn-primary btn-sm">${icon('wrench', 16)} להגדיר אוטומטית ולבנות מחדש</button>`, 'class="inline"') : ''}` : ''}
  ${!c.url ? postForm(req, backTo(c, '/find-url'), html`<button class="btn btn-light btn-sm">חיפוש כתובת האתר</button>`, 'class="inline"') : ''}
</div>`}
${st.online && c.manager_email && !c.manager_invited_at && admins && !admins.some((a) => a.email === c.manager_email && !a.invitePending) ? html`
<div class="card alert">
  <h2 class="section-title">${icon('userplus')} ${c.provisioned ? 'האתר מוכן: שלחו הזמנה למנהל/ת' : 'המנהל/ת הרשום/ה כאן עדיין לא מנהל/ת באתר'}</h2>
  ${postForm(req, backTo(c, '/managers'), html`<input type="hidden" name="email" value="${c.manager_email}">
    <button class="btn btn-primary">${icon('userplus')} שליחת הזמנה אל <span dir="ltr">${c.manager_email}</span></button>`)}
</div>` : ''}
${d ? html`
<div class="stats">
  <div class="stat">${icon('users')}<b>${d.counts.users}</b><span>משתמשים (${d.counts.activeUsers} פעילים)</span></div>
  <div class="stat ${d.counts.pendingUsers ? 'hot' : ''}">${icon('userplus')}<b>${d.counts.pendingUsers}</b><span>משתמשים ממתינים לאישור</span></div>
  <div class="stat ${d.counts.pendingBookings ? 'hot' : ''}">${icon('clock')}<b>${d.counts.pendingBookings}</b><span>בקשות הזמנה ממתינות</span></div>
  <div class="stat">${icon('calendar')}<b>${d.counts.upcomingBookings}</b><span>הזמנות קרובות</span></div>
</div>
${st.online ? '' : html`<p class="muted small">הנתונים נכונים ל־${time.fmt(c.last_seen_at)}, הפעם האחרונה שהאתר ענה.</p>`}` : ''}
<div class="grid2">
  <section class="card" id="managers">
    <h2 class="section-title">${icon('shield')} מנהלי האתר</h2>
    ${admins ? html`<ul class="plain">${admins.map((a) => html`<li>
      <b>${a.firstName} ${a.lastName}</b> <span class="muted" dir="ltr">${a.email}</span>
      ${a.invitePending ? badge('pending', 'טרם בחר/ה סיסמה') : a.status === 'active' ? '' : badge('blocked', 'חסום/ה')}
      <div class="kv-inline">
        ${postForm(req, backTo(c, '/managers'), html`<input type="hidden" name="email" value="${a.email}"><input type="hidden" name="new_link" value="1">
          <button class="btn btn-light btn-sm">שליחת קישור לבחירת סיסמה</button>`, 'class="inline"')}
        ${postForm(req, backTo(c, `/managers/${a.id}/remove`), html`<button class="btn btn-light btn-sm" data-confirm="להסיר את הרשאות הניהול של ${a.email}?">הסרת הרשאת ניהול</button>`, 'class="inline"')}
      </div></li>`)}</ul>` : html`<p class="muted">${st.online ? 'לא ניתן לטעון את רשימת המנהלים.' : 'הרשימה תופיע כשיהיה חיבור לאתר.'}</p>`}
    ${st.online ? postForm(req, backTo(c, '/managers'), html`
      <h3>הוספת מנהל/ת</h3>
      ${field('דואר אלקטרוני', html`<input type="email" name="email" dir="ltr" required>`)}
      <div class="grid2">
        ${field('שם פרטי', html`<input name="first_name" maxlength="60">`)}
        ${field('שם משפחה', html`<input name="last_name" maxlength="60">`)}
      </div>
      <button class="btn btn-primary">${icon('userplus')} הוספה ושליחת הזמנה</button>
      <p class="muted small">נשלח מייל עם קישור לבחירת סיסמה (תקף ל־7 ימים). מי שכבר רשום באתר מקבל הרשאות ניהול.</p>`) : ''}
  </section>

  <section class="card" id="branding">
    <h2 class="section-title">${icon('settings')} שם, מראה ופרטי קשר</h2>
    ${d ? postForm(req, backTo(c, '/branding'), html`
      ${field('שם הלקוח', html`<input name="org_name" value="${d.branding.stored?.org_name || ''}" placeholder="${d.branding.name}" maxlength="60">`)}
      ${field('שם השולח במיילים', html`<input name="mail_from_name" value="${d.branding.stored?.mail_from_name || ''}" placeholder="${d.branding.mailFromName}" maxlength="60">`)}
      ${field('צבע ראשי', html`<input type="color" name="brand_color" value="${d.branding.color}">`)}
      <div class="grid2">
        ${field('טלפון ליצירת קשר', html`<input name="contact_phone" value="${d.branding.stored?.contact_phone || ''}" placeholder="${d.branding.contactPhone}" dir="ltr" maxlength="30">`)}
        ${field('מייל ליצירת קשר', html`<input type="email" name="contact_email" value="${d.branding.stored?.contact_email || ''}" placeholder="${d.branding.contactEmail}" dir="ltr" maxlength="120">`)}
      </div>
      ${field('טקסט הפתיחה בדף הבית', html`<textarea name="welcome_text" rows="2" maxlength="300" placeholder="${d.branding.welcomeText}">${d.branding.stored?.welcome_text || ''}</textarea>`)}
      ${field('לוגו', html`<input type="file" name="logo" accept="image/png,image/jpeg,image/webp" data-max-bytes="${LOGO_MAX_BYTES}">`, 'PNG, JPG או WebP, עד 1MB.')}
      ${d.branding.logo ? html`<p><img class="brand-logo" src="${c.url}/brand/logo" alt="הלוגו הנוכחי">
        <label class="check"><input type="checkbox" name="remove_logo" value="1"> <span>הסרת הלוגו</span></label></p>` : ''}
      <button class="btn btn-primary">שמירה באתר של הלקוח</button>
      <p class="muted small">שדה ריק: ברירת המחדל של האתר. גם מנהלי הלקוח יכולים לשנות את אלה בהגדרות שלהם.</p>`,
    'enctype="multipart/form-data"') : html`<p class="muted">יופיע כשיהיה חיבור לאתר.</p>`}
  </section>
</div>

${d ? html`<section class="card" id="system">
  <h2 class="section-title">${icon('wrench')} מצב האתר</h2>
  <dl class="dl">
    <dt>גרסה</dt><dd>${versionLabel(d) || '—'}</dd>
    <dt>מסד נתונים</dt><dd>${d.storage.kind === 'hosted' ? 'קבוע (Turso)' : d.storage.kind === 'temporary' ? html`<b>זמני – הנתונים נמחקים!</b>` : 'קובץ מקומי'} · מזהה <code>${d.storage.id}</code></dd>
    ${d.storage.kind === 'hosted' ? html`<dt>מפתח מסד הנתונים</dt><dd>${keyExpiry(d.storage.keyExpiresAt)}</dd>` : ''}
    <dt>מיילים</dt><dd>${d.mail.configured ? html`נשלחים מ־<span dir="ltr">${d.mail.from}</span>`
    : st.mailShared ? html`${badge('pending', 'בהגדרה')} הגדרות הדואר של מרכז הניהול נשלחו לאתר, והוא נבנה מחדש. המיילים יישלחו בעוד כ־1–2 דקות.`
      : c.mail_shared_at && config.smtp ? html`<b>עדיין לא מוגדרים</b> – הגדרות הדואר של מרכז הניהול נשלחו ב־${c.mail_shared_at.slice(11, 16)}. אם זה נמשך, לחצו "העתקת הגדרות הדואר" למטה.`
        : html`<b>לא מוגדרים</b> – מנהלים ומשתמשים לא מקבלים מיילים${config.smtp ? '' : '. כשיוגדרו מיילים במרכז הניהול, האתרים יקבלו אותם אוטומטית.'}`}</dd>
    <dt>התחברות עם Google</dt><dd>${!d.google ? 'לא מוגדרת' : d.googleRelay ? html`פעילה, דרך כתובת החזרה של <span dir="ltr">${d.googleRelay}</span> (אין צורך לשנות דבר ב־Google Cloud)`
    : html`פעילה. ב־Google Cloud צריך להופיע ה־Redirect URI: <code dir="ltr">${c.url}/auth/google/callback</code>`}</dd>
    <dt>הזמנה אחרונה</dt><dd>${d.lastBookingAt ? time.fmt(d.lastBookingAt) : '—'}</dd>
    <dt>נוסף למרכז</dt><dd>${time.fmt(c.created_at)}</dd>
  </dl>
</section>` : ''}

${st.online && isMainAdmin(req.user) ? html`<section class="card" id="users">
  <h2 class="section-title">${icon('users')} משתמשי האתר</h2>
  <p class="muted small card-intro">חיפוש משתמש/ת באתר של ${c.name} כדי להגדיר לו/ה סיסמה חדשה.</p>
  <form method="get" action="${backTo(c, '/users')}" class="kv-inline">
    <input name="q" placeholder="שם, מייל או טלפון" aria-label="חיפוש משתמש" class="inline-note">
    <button class="btn btn-light">${icon('users', 16)} חיפוש</button>
  </form>
</section>` : ''}

<section class="card" id="suspend">
  <h2 class="section-title">${icon('lock')} השהיית האתר</h2>
  ${d?.suspended ? html`<p>${badge('pending', 'האתר מושהה')} מאז ${time.fmt(d.suspended.at)}. כל מי שנכנס רואה: "${d.suspended.message || 'האתר אינו זמין כרגע'}".</p>
    ${postForm(req, backTo(c, '/resume'), html`<button class="btn btn-primary">${icon('check')} החזרת האתר לפעילות</button>`)}`
    : st.online ? postForm(req, backTo(c, '/suspend'), html`
      <p class="muted">האתר כולו ייסגר למשתמשים ולמנהלים (הנתונים נשמרים), עד שתחזירו אותו מכאן.</p>
      ${field('הודעה למבקרים', html`<input name="message" maxlength="500" placeholder="האתר אינו זמין כרגע. נסו שוב מאוחר יותר.">`)}
      <button class="btn btn-danger" data-confirm="להשהות את האתר של ${c.name}?">השהיית האתר</button>`) : html`<p class="muted">אפשרי כשיש חיבור לאתר.</p>`}
</section>

<section class="card" id="details">
  <h2 class="section-title">${icon('file')} פרטי הלקוח במרכז הניהול</h2>
  ${postForm(req, backTo(c, '/details'), html`
    ${field('שם', html`<input name="name" value="${c.name}" maxlength="60" required>`)}
    ${field('כתובת האתר', html`<input name="url" value="${c.url || ''}" dir="ltr" placeholder="https://…">`)}
    ${field('מייל המנהל/ת', html`<input type="email" name="manager_email" value="${c.manager_email || ''}" dir="ltr">`)}
    <div class="grid2">
      ${field('פרויקט ב־Vercel', html`<input name="vercel_project" value="${c.vercel_project || ''}" dir="ltr">`)}
      ${field('מסד נתונים ב־Turso', html`<input name="turso_db" value="${c.turso_db || ''}" dir="ltr">`)}
    </div>
    ${field('הערות', html`<textarea name="notes" rows="2" maxlength="1000">${c.notes || ''}</textarea>`)}
    <button class="btn btn-primary">שמירה</button>`)}
  <div class="kv-inline">
    ${project && p.vercel ? postForm(req, backTo(c, '/redeploy'), html`<button class="btn btn-light btn-sm" data-confirm="לבנות מחדש את האתר של ${c.name} מהגרסה האחרונה?">${icon('wrench', 16)} בנייה מחדש (גרסה אחרונה)</button>`, 'class="inline"') : ''}
    ${project && p.vercel && p.turso && d?.storage?.kind === 'hosted' && isMainAdmin(req.user) ? postForm(req, backTo(c, '/rotate-db-key'), html`<button class="btn btn-light btn-sm" data-confirm="ליצור מפתח חדש למסד הנתונים של ${c.name}? המפתח הנוכחי יפסיק לעבוד מיד, והאתר לא יהיה זמין כדקה עד שייבנה מחדש עם המפתח החדש.">${icon('lock', 16)} החלפת מפתח מסד הנתונים</button>`, 'class="inline"') : ''}
    ${project && p.vercel && master.sharedGoogleVars() ? postForm(req, backTo(c, '/share-google'), html`<button class="btn btn-light btn-sm" data-confirm="להגדיר באתר של ${c.name} את ההתחברות עם Google של מרכז הניהול, לאשר אותו באתר שדרכו עוברת ההתחברות, ולבנות את שניהם מחדש?">${icon('login', 16)} העתקת הגדרות Google</button>`, 'class="inline"') : ''}
    ${project && p.vercel && config.smtp ? postForm(req, backTo(c, '/share-mail'), html`<button class="btn btn-light btn-sm" data-confirm="להעתיק לאתר של ${c.name} את הגדרות הדואר של מרכז הניהול (SMTP), ולבנות אותו מחדש?">${icon('mail', 16)} העתקת הגדרות הדואר</button>`, 'class="inline"') : ''}
    ${isMainAdmin(req.user) ? html`<a class="btn btn-light btn-sm btn-danger-text" href="${backTo(c, '/delete')}">מחיקת הלקוח…</a>` : ''}
  </div>
</section>`);
  }));

  // Sign in to the client's site as a manager. A link (GET), not a form: browsers refuse to follow a form to another
  // site (the page's form-action policy). A link from another site only asks first, so it cannot be used to slip
  // someone into a client's site unnoticed.
  // ?next=/admin/…: which page of the client's admin area to open after signing in (only pages under /admin).
  const adminPage = (v) => (/^\/admin(\/|\?|$)/.test(String(v || '')) && !/[\r\n\\]/.test(v) ? String(v) : '');

  // An old link or bookmark: it only asks; signing in is the button's form post below.
  app.get('/master/clients/:slug/login', requireAdmin, withClient((req, res, c) => res.page('כניסה לאתר הלקוח', html`<div class="narrow"><section class="card">
    <h1>כניסה לאתר של ${c.name}</h1>
    <p>${loginButton(req, c, adminPage(req.query.next), html`${icon('login')} כניסה כמנהל`, 'btn btn-primary')}</p></section></div>`)));

  app.post('/master/clients/:slug/login', requireAdmin, withClient(async (req, res, c) => {
    const next = adminPage(req.body.next);
    try {
      const r = await master.call(c, 'POST', '/api/manage/login-link', {
        email: req.user.email, first_name: req.user.first_name, last_name: req.user.last_name, by: req.user.email,
      });
      audit(req.user.id, 'master.client_login', null, null, c.slug);
      res.set('Cache-Control', 'no-store').redirect(303, c.url + r.path + (next ? `&next=${encodeURIComponent(next)}` : ''));
    } catch (err) {
      if (!(err instanceof master.InstanceError)) throw err;
      res.flash('error', `הכניסה לאתר נכשלה: ${err.message}`);
      res.redirect(303, backTo(c));
    }
  }));

  clientAction('managers', async (req, res, c) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!validEmail(email)) {
      res.flash('error', 'כתובת הדואר האלקטרוני אינה תקינה');
      return res.redirect(303, backTo(c, '#managers'));
    }
    const r = await master.call(c, 'POST', '/api/manage/admins', {
      email, first_name: req.body.first_name, last_name: req.body.last_name, new_link: req.body.new_link === '1',
      invited_by: fullName(req.user) || 'מנהל השירות', by: req.user.email,
    });
    if (email === c.manager_email) master.update(c.slug, { manager_invited_at: time.stamp() });
    audit(req.user.id, 'master.manager_invite', null, null, `${c.slug}: ${email}`);
    const what = r.created ? 'נוצר חשבון מנהל/ת' : r.promoted ? 'החשבון הקיים קיבל הרשאות ניהול' : 'החשבון כבר מנהל/ת';
    if (r.emailed) res.flash('success', `${what} עבור ${email}, ונשלח אליו/ה מייל${r.link ? ' עם קישור לבחירת סיסמה' : ''}.`);
    else if (r.link) {
      res.flash('warning', `${what} עבור ${email}, אבל ${r.mailConfigured ? 'שליחת המייל נכשלה' : 'באתר לא מוגדרים מיילים'}. `
        + `העבירו לו/ה את הקישור לבחירת סיסמה (תקף ל־7 ימים): ${c.url}${r.link}`);
    } else res.flash('success', `${what} עבור ${email}.`);
    res.redirect(303, backTo(c, '#managers'));
  });

  app.post('/master/clients/:slug/managers/:id/remove', requireAdmin, withClient(async (req, res, c) => {
    try {
      await master.call(c, 'POST', `/api/manage/admins/${Number(req.params.id)}/remove`, { by: req.user.email });
      audit(req.user.id, 'master.manager_remove', null, null, `${c.slug}: #${req.params.id}`);
      res.flash('success', 'הרשאת הניהול הוסרה');
    } catch (err) {
      if (!(err instanceof master.InstanceError)) throw err;
      res.flash('error', err.message);
    }
    res.redirect(303, backTo(c, '#managers'));
  }));

  clientAction('branding', async (req, res, c) => {
    const b = req.body;
    const body = { by: req.user.email };
    for (const k of ['org_name', 'mail_from_name', 'contact_phone', 'contact_email', 'welcome_text', 'brand_color']) if (k in b) body[k] = b[k];
    if (req.file) {
      const ok = LOGO_TYPES.includes(req.file.mimetype) && req.file.size <= LOGO_MAX_BYTES;
      const data = ok ? fs.readFileSync(req.file.path) : null;
      storage.discard(req.file);
      if (!ok) {
        res.flash('error', 'הלוגו צריך להיות תמונה (PNG, JPG או WebP) עד 1MB');
        return res.redirect(303, backTo(c, '#branding'));
      }
      body.logo = { type: req.file.mimetype, data: data.toString('base64') };
    } else if (b.remove_logo === '1') body.remove_logo = true;
    const st = await master.call(c, 'POST', '/api/manage/branding', body);
    if (b.org_name !== undefined && st.branding?.name) master.update(c.slug, { name: st.branding.name });
    audit(req.user.id, 'master.client_branding', null, null, c.slug);
    res.flash('success', 'הפרטים נשמרו באתר של הלקוח');
    res.redirect(303, backTo(c, '#branding'));
  }, logoUpload);


  app.get('/master/clients/:slug/users', requireAdmin, requireMain, withClient(async (req, res, c) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    let r;
    try {
      r = await master.call(c, 'GET', `/api/manage/users${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    } catch (err) {
      if (!(err instanceof master.InstanceError)) throw err;
      res.flash('error', err.message);
      return res.redirect(backTo(c));
    }
    res.page(`משתמשים · ${c.name}`, html`
<p><a class="back" href="${backTo(c)}">${icon('arrow', 16)} ${c.name}</a></p>
${pageHead('משתמשי האתר', { iconName: 'users', sub: `באתר של ${c.name}: ${r.total} משתמשים. מוצגים עד 50.` })}
<form method="get" class="filters card">
  <input name="q" value="${q}" placeholder="שם, מייל או טלפון" aria-label="חיפוש משתמש" class="inline-note">
  <button class="btn btn-primary">${icon('users', 16)} חיפוש</button>
  ${q ? html`<a class="btn btn-light" href="${backTo(c, '/users')}">ניקוי</a>` : ''}
</form>
<section class="card">
${r.users.length ? html`<table class="table"><thead><tr><th>שם</th><th>דואר אלקטרוני</th><th>תפקיד</th><th>התחברות</th><th><span class="sr-only">פעולות</span></th></tr></thead><tbody>
${r.users.map((u) => html`<tr>
  <td data-label="שם"><b>${u.firstName} ${u.lastName}</b></td>
  <td data-label="דואר אלקטרוני"><span dir="ltr">${u.email}</span></td>
  <td data-label="תפקיד">${ROLE_LABEL(u)} ${u.status === 'blocked' ? badge('blocked', 'חסום/ה') : ''}</td>
  <td data-label="התחברות">${[u.hasPassword && 'סיסמה', u.google && 'Google'].filter(Boolean).join(' · ') || badge('pending', 'ללא סיסמה')}</td>
  <td><a class="btn btn-light btn-sm" href="${backTo(c, `/users/${u.id}/password`)}">${icon('lock', 16)} סיסמה חדשה</a></td>
</tr>`)}</tbody></table>` : html`<p class="empty">${icon('users', 28)}<span>לא נמצאו משתמשים.</span></p>`}
</section>`);
  }));

  const sitePasswordPage = async (req, res, c, error) => {
    const { user } = await master.call(c, 'GET', `/api/manage/users/${Number(req.params.id)}`);
    const st = await master.statusOf(c);
    res.status(error ? 400 : 200).page('סיסמה חדשה', passwordPage(req, {
      action: backTo(c, `/users/${user.id}/password`), user, where: `באתר של ${c.name}`, back: `${backTo(c, '/users')}?q=${encodeURIComponent(user.email)}`,
      mailOn: Boolean(st.online && st.data.mail?.configured), error,
    }));
  };

  app.get('/master/clients/:slug/users/:id/password', requireAdmin, requireMain, withClient(async (req, res, c) => {
    try {
      await sitePasswordPage(req, res, c);
    } catch (err) {
      if (!(err instanceof master.InstanceError)) throw err;
      res.flash('error', err.message);
      res.redirect(backTo(c, '/users'));
    }
  }));

  clientAction('users/:id/password', async (req, res, c) => {
    const password = String(req.body.password || '');
    const problem = passwordProblem(password);
    if (problem) return sitePasswordPage(req, res, c, problem);
    const r = await master.call(c, 'POST', `/api/manage/users/${Number(req.params.id)}/password`, {
      password, notify: req.body.notify === '1', by: req.user.email,
    });
    audit(req.user.id, 'master.user_password', null, null, `${c.slug}: ${r.user.email}`);
    res.flash('success', `נקבעה סיסמה חדשה ל־${r.user.firstName} ${r.user.lastName} (${r.user.email}) באתר של ${c.name}. כל החיבורים שלו/ה נותקו`
      + `${r.emailed ? ', ונשלח מייל שהסיסמה הוחלפה' : ''}. העבירו לו/ה את הסיסמה החדשה.`);
    res.redirect(303, `${backTo(c, '/users')}?q=${encodeURIComponent(r.user.email)}`);
  }, requireMain);

  clientAction('suspend', async (req, res, c) => {
    await master.call(c, 'POST', '/api/manage/suspend', { suspended: true, message: req.body.message, by: req.user.email });
    audit(req.user.id, 'master.client_suspend', null, null, c.slug);
    res.flash('success', `האתר של ${c.name} הושהה`);
    res.redirect(303, backTo(c, '#suspend'));
  });

  clientAction('resume', async (req, res, c) => {
    await master.call(c, 'POST', '/api/manage/suspend', { suspended: false, by: req.user.email });
    audit(req.user.id, 'master.client_resume', null, null, c.slug);
    res.flash('success', `האתר של ${c.name} חזר לפעילות`);
    res.redirect(303, backTo(c, '#suspend'));
  });

  clientAction('redeploy', async (req, res, c) => {
    await master.redeploy(c);
    audit(req.user.id, 'master.client_redeploy', null, null, c.slug);
    res.flash('success', 'הבנייה מחדש התחילה. האתר יתעדכן בעוד כ־1–2 דקות.');
    res.redirect(303, backTo(c));
  });

  clientAction('rotate-db-key', async (req, res, c) => {
    const st = await master.statusOf(c);
    await master.rotateDatabaseKey(c, statusData(st)?.storage?.host);
    audit(req.user.id, 'master.client_db_key', null, null, c.slug);
    res.flash('success', 'נוצר מפתח חדש למסד הנתונים, והקודם הפסיק לעבוד. האתר נבנה מחדש עם המפתח החדש, ויחזור לפעול בעוד כ־1–2 דקות.');
    res.redirect(303, backTo(c));
  });

  clientAction('install-token', async (req, res, c) => {
    await master.installToken(c);
    audit(req.user.id, 'master.client_token', null, null, c.slug);
    res.flash('success', 'מפתח הניהול הוגדר באתר, והוא נבנה מחדש. רעננו את הדף בעוד כ־1–2 דקות.');
    res.redirect(303, backTo(c));
  });

  clientAction('share-mail', async (req, res, c) => {
    if (!(await master.shareMail(c))) {
      res.flash('warning', 'למרכז הניהול לא הוגדר שרת דואר (SMTP_HOST וכו׳), ולכן אין הגדרות להעתיק.');
      return res.redirect(303, backTo(c));
    }
    audit(req.user.id, 'master.client_share_mail', null, null, c.slug);
    res.flash('success', `הגדרות הדואר של מרכז הניהול הועתקו לאתר של ${c.name}, והוא נבנה מחדש. המיילים יישלחו בעוד כ־1–2 דקות.`);
    res.redirect(303, backTo(c));
  });

  clientAction('share-google', async (req, res, c) => {
    const r = await master.shareGoogle(c);
    if (!r) {
      res.flash('warning', 'למרכז הניהול לא הוגדרה התחברות עם Google (GOOGLE_CLIENT_ID ו־GOOGLE_CLIENT_SECRET), ולכן אין הגדרות להעתיק.');
      return res.redirect(303, backTo(c));
    }
    audit(req.user.id, 'master.client_share_google', null, null, `${c.slug}${r.relay?.added.length ? `: ${r.relay.added.join(' ')}` : ''}`);
    res.flash('success', `ההתחברות עם Google הוגדרה באתר של ${c.name}, והוא נבנה מחדש${r.relay?.added.length
      ? ` (וגם ${r.relay.site}, שאושר בו להעביר אליו את ההתחברות)` : ''}. היא תעבוד בעוד כ־1–2 דקות.`);
    res.redirect(303, backTo(c));
  });

  // The console's mail settings to every client with a Vercel project (each is redeployed).
  app.post('/master/share-mail', requireAdmin, async (req, res) => {
    if (!config.smtp) {
      res.flash('warning', 'למרכז הניהול לא הוגדר שרת דואר (SMTP_HOST וכו׳), ולכן אין הגדרות להעתיק.');
      return res.redirect(303, '/master/settings?tab=mail');
    }
    const done = [];
    const failed = [];
    for (const c of master.list().filter((x) => x.vercel_project || x.vercel_project_id)) {
      try {
        await master.shareMail(c);
        done.push(c.name);
      } catch (err) {
        console.warn(`[master] share-mail for ${c.slug} failed:`, err.message);
        failed.push(`${c.name} (${err.message})`);
      }
    }
    audit(req.user.id, 'master.share_mail_all', null, null, done.join(', '));
    if (failed.length) res.flash('error', `ההעתקה נכשלה עבור: ${failed.join('; ')}${done.length ? `. הצליחה עבור: ${done.join(', ')}` : ''}`);
    else res.flash('success', done.length ? `הגדרות הדואר הועתקו ל־${done.length} אתרים (${done.join(', ')}), והם נבנים מחדש.` : 'אין אתרים עם פרויקט ב־Vercel.');
    res.redirect(303, '/master/settings?tab=mail');
  });

  clientAction('find-url', async (req, res, c) => {
    const url = await master.discoverUrl(c);
    res.flash(url ? 'success' : 'warning', url ? `נמצאה כתובת האתר: ${url}`
      : 'הכתובת עדיין לא נמצאה. אם האתר כבר נבנה, העתיקו אותה מ־Vercel (הפרויקט ← Domains) ל"פרטי הלקוח".');
    res.redirect(303, backTo(c));
  });

  clientAction('details', async (req, res, c) => {
    const b = req.body;
    const url = String(b.url || '').trim();
    const fields = {
      name: String(b.name || '').trim() || c.name, url: url ? master.normalizeUrl(url) : '', manager_email: String(b.manager_email || '').trim().toLowerCase(),
      vercel_project: String(b.vercel_project || '').trim(), turso_db: String(b.turso_db || '').trim(), notes: String(b.notes || '').trim().slice(0, 1000),
    };
    const errors = [];
    if (url && !fields.url) errors.push('כתובת האתר אינה תקינה');
    if (fields.manager_email && !validEmail(fields.manager_email)) errors.push('כתובת המייל של המנהל/ת אינה תקינה');
    for (const k of ['vercel_project', 'turso_db']) if (fields[k] && !/^[\w.-]{1,100}$/.test(fields[k])) errors.push('שם הפרויקט או מסד הנתונים אינו תקין');
    if (errors.length) {
      res.flash('error', errors.join('. '));
      return res.redirect(303, backTo(c, '#details'));
    }
    if (fields.vercel_project !== (c.vercel_project || '')) fields.vercel_project_id = '';
    if (fields.manager_email !== (c.manager_email || '')) fields.manager_invited_at = '';
    master.update(c.slug, fields);
    audit(req.user.id, 'master.client_details', null, null, c.slug);
    res.flash('success', 'הפרטים נשמרו');
    res.redirect(303, backTo(c, '#details'));
  });

  app.get('/master/clients/:slug/delete', requireAdmin, (req, res, next) => requireMain(req, res, next), withClient((req, res, c) => {
    const p = master.providers();
    res.page(`מחיקת ${c.name}`, html`
<div class="narrow">
  ${pageHead(`מחיקת ${c.name}`, { iconName: 'alert' })}
  ${postForm(req, backTo(c, '/delete'), html`
    <label class="check"><input type="radio" name="mode" value="all" ${p.vercel || p.turso ? 'checked' : raw('disabled')}>
      <span><b>מחיקה מלאה:</b> הפרויקט ב־Vercel${c.vercel_project ? html` (<span dir="ltr">${c.vercel_project}</span>)` : ''}
      ומסד הנתונים ב־Turso${c.turso_db ? html` (<span dir="ltr">${c.turso_db}</span>)` : ''}. <b>כל הנתונים של הלקוח יימחקו לצמיתות</b>
      (משתמשים, הזמנות, רישיונות ומסמכים), והאתר יפסיק לפעול.</span></label>
    <label class="check"><input type="radio" name="mode" value="list" ${p.vercel || p.turso ? '' : 'checked'}>
      <span><b>הסרה מהרשימה בלבד:</b> האתר ממשיך לפעול כרגיל, רק לא מנוהל מכאן.</span></label>
    ${field(html`להמשך, הקלידו את המזהה <b dir="ltr">${c.slug}</b>`, html`<input name="confirm" dir="ltr" autocomplete="off" required>`)}
    <button class="btn btn-danger btn-block">מחיקה</button>
    <p class="muted small">לפני מחיקה מלאה אפשר לשמור גיבוי: <code dir="ltr">turso db shell ${c.turso_db || 'car-rental-…'} .dump &gt; backup.sql</code></p>`, 'class="card"')}
  <p><a class="back" href="${backTo(c)}">${icon('arrow', 16)} ביטול</a></p>
</div>`);
  }));

  clientAction('delete', async (req, res, c) => {
    if (String(req.body.confirm || '').trim() !== c.slug) {
      res.flash('error', 'המזהה שהוקלד אינו תואם, ולכן דבר לא נמחק');
      return res.redirect(303, backTo(c, '/delete'));
    }
    const resources = req.body.mode === 'all';
    await master.deleteClient(c, { resources });
    audit(req.user.id, resources ? 'master.client_delete' : 'master.client_unlist', null, null, `${c.slug}: ${c.vercel_project || '-'}, ${c.turso_db || '-'}`);
    res.flash('success', resources ? `${c.name} נמחק, כולל האתר ומסד הנתונים שלו.` : `${c.name} הוסר מהרשימה. האתר עצמו לא שונה.`);
    res.redirect(303, '/master');
  });

};
