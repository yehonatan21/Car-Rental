'use strict';
// Console: its settings (connections to the hosting services, e-mail, signing in).
const { db } = require('../../db');
const mail = require('../../mail');
const config = require('../../config');
const provision = require('../../provision');
const master = require('../../master');
const { html, raw, postForm, badge, icon, pageHead, pageTabs, activeTab } = require('../../views/html');
const { emailStatusCard, googleStatusCard } = require('../admin');
const { mainAdminEmail } = require('../../bootstrap');
const { VERCEL_TOKENS_URL } = require('./views');

module.exports = ({ app, requireAdmin }) => {
  // ---------- Settings: connections to the hosting services, e-mail, signing in ----------
  const SETTINGS_TABS = [['connections', 'חיבורים', 'wrench'], ['mail', 'מיילים', 'file'], ['signin', 'התחברות ומנהל ראשי', 'shield']];

  function settingsPage(req, checks) {
    const tab = checks ? 'connections' : activeTab(req, SETTINGS_TABS);
    const p = master.providers();
    const e = process.env;
    const main = mainAdminEmail();
    const mainUser = main && db.prepare('SELECT * FROM users WHERE email = ?').get(main);
    const state = (ok, text) => html`${ok ? badge('active', 'מוגדר') : badge('blocked', 'חסר')} ${text || ''}`;
    // Only the variables that are really missing (the page used to name both of a pair when either was).
    const missing = (...names) => names.filter((n) => !provision.clean(e[n])).join(', ');
    const result = (k) => (checks ? html`<br>${checks[k].ok ? badge('active', 'נבדק') : badge('blocked', 'נכשל')} <small>${checks[k].detail}</small>` : '');
    const smtp = master.sharedMailVars();
    return html`
${pageHead('הגדרות', { iconName: 'settings', sub: 'החיבורים שבהם נוצרים אתרי הלקוחות, המיילים של מרכז הניהול וההתחברות אליו.' })}
${pageTabs(SETTINGS_TABS, 'חלקי ההגדרות', tab)}
<div class="tab-panels">
<div class="tab-panel" id="connections" role="tabpanel" ${tab === 'connections' ? '' : raw('hidden')}>
  <section class="card" id="services">
    <h2 class="section-title">${icon('wrench')} השירותים שבהם נוצרים האתרים</h2>
    <dl class="dl">
      <dt>Turso (מסדי נתונים)</dt><dd>${state(p.turso, p.turso ? html`ארגון <code dir="ltr">${provision.clean(e.TURSO_ORG)}</code>` : html`חסר: <code dir="ltr">${missing('TURSO_API_TOKEN', 'TURSO_ORG')}</code>`)}${result('turso')}</dd>
      <dt>Vercel (אתרים)</dt><dd>${state(p.vercel, p.vercel ? (provision.clean(e.VERCEL_TEAM_ID) ? html`צוות <code dir="ltr">${provision.clean(e.VERCEL_TEAM_ID)}</code>` : 'חשבון אישי') : html`חסר: <code dir="ltr">${missing('VERCEL_TOKEN')}</code>`)}${result('vercel')}</dd>
      <dt>מאגר הקוד</dt><dd>${master.clientRepo() ? html`<code dir="ltr">${master.clientRepo()}</code>, ענף <code dir="ltr">${master.clientBranch()}</code>` : state(false, 'CLIENT_REPO')}</dd>
    </dl>
    ${postForm(req, '/master/settings/check', html`<button class="btn btn-light">${icon('check')} בדיקת החיבורים</button>`)}
  </section>
  <section class="card prose">
    <h2>הגדרת החיבורים</h2>
    <p>ב־Vercel ← הפרויקט של מרכז הניהול ← Settings ← Environment Variables (Production), ואחר כך Redeploy:</p>
    <ul>
      <li><code>TURSO_API_TOKEN</code> (Sensitive): ב־app.turso.tech ← Settings ← API Tokens ← Create.</li>
      <li><code>TURSO_ORG</code>: שם הארגון ב־Turso – החלק שאחרי שם מסד הנתונים בכתובת <span dir="ltr">libsql://&lt;db&gt;-&lt;org&gt;.&lt;region&gt;.turso.io</span>.</li>
      <li><code>VERCEL_TOKEN</code> (Sensitive): <a href="${VERCEL_TOKENS_URL}" target="_blank" rel="noopener">vercel.com/account/tokens</a> ← Create, עם הרשאה לצוות.</li>
      <li><code>VERCEL_TEAM_ID</code>: Vercel ← Team Settings ← General ← Team ID (מתחיל ב־<span dir="ltr">team_</span>).</li>
      <li><code>CLIENT_REPO</code> (לא חובה): מאגר הקוד של האתרים, למשל <span dir="ltr">yehonatan21/Car-Rental</span>. ברירת המחדל: המאגר של מרכז הניהול.</li>
    </ul>
    <p class="muted small">מפתח הניהול של כל לקוח נגזר מהסוד של מרכז הניהול (${provision.clean(e.MASTER_SECRET) ? 'MASTER_SECRET' : 'נוצר ונשמר במסד הנתונים של המרכז'}). אין לשנות אותו, אחרת המרכז יאבד את הגישה לאתרים.</p>
  </section>
</div>
<div class="tab-panel" id="mail" role="tabpanel" ${tab === 'mail' ? '' : raw('hidden')}>
  ${emailStatusCard(req, { action: '/master/settings/test-email', recipients: false })}
  <section class="card prose" id="mail-setup">
    <h2>מאיפה מגיעות הגדרות המייל</h2>
    <p>המיילים של מרכז הניהול (הזמנות למנהלי המרכז, קוד התחברות, איפוס סיסמה) נשלחים לפי משתני הסביבה של הפרויקט הזה ב־Vercel:
      <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code> (Sensitive), ולא חובה <code>MAIL_FROM_NAME</code> (שם השולח).
      אפשר להעתיק אותם כמו שהם מהפרויקט של האתר הקיים. אחרי שינוי: Redeploy.</p>
    <p>${smtp ? html`${badge('active', 'משותף')} בלקוח חדש אפשר לסמן "שליחת המיילים מתיבת הדואר של מרכז הניהול": האתר שלו יקבל את אותם משתנים,
      והמיילים יישלחו מ־<span dir="ltr">${smtp.MAIL_FROM}</span> בשם הלקוח.` : 'כשהמיילים יוגדרו כאן, אפשר יהיה לתת אותם גם ללקוחות חדשים.'}</p>
    ${smtp && p.vercel ? html`<p>לאתרים שכבר קיימים: הכפתור מעתיק את אותם משתנים (<code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code>)
      לכל פרויקט לקוח ב־Vercel ובונה אותו מחדש. שם השולח של כל לקוח נשאר שלו.</p>
    ${postForm(req, '/master/share-mail', html`<button class="btn btn-primary" data-confirm="להעתיק את הגדרות הדואר של מרכז הניהול לכל אתרי הלקוחות ולבנות אותם מחדש?">${icon('mail')} העתקה לכל האתרים</button>`)}` : ''}
  </section>
</div>
<div class="tab-panel" id="signin" role="tabpanel" ${tab === 'signin' ? '' : raw('hidden')}>
  <section class="card" id="main-admin">
    <h2 class="section-title">${icon('shield')} המנהל/ת הראשי/ת</h2>
    ${main ? html`<dl class="dl">
      <dt>מתוך <code>ADMIN_EMAIL</code></dt><dd><span dir="ltr">${main}</span> ${mainUser ? badge('active', 'מנהל/ת פעיל/ה') : badge('pending', 'ייווצר בהפעלה הבאה')}</dd>
      <dt>התחברות</dt><dd>${mainUser?.password_hash ? 'סיסמה' : 'אין סיסמה'}${config.smtp ? ' · קוד חד־פעמי במייל' : ''}${mainUser?.google_sub || master.sharedGoogleVars() ? ' · Google' : ''}</dd>
    </dl>
    <p class="muted small">החשבון הזה תמיד נשאר מנהל/ת פעיל/ה במרכז, ואי אפשר להסיר אותו מכאן. <code>ADMIN_PASSWORD</code> אינו חובה:
      בלעדיו מתחברים עם קוד שנשלח למייל, עם Google, או בוחרים סיסמה ב"שכחתי סיסמה" (כל אלה דורשים שהמיילים יהיו מוגדרים).</p>`
    : html`<p>${badge('blocked', 'חסר')} לא הוגדר <code>ADMIN_EMAIL</code>. הוסיפו אותו (עם המייל שלכם) במשתני הסביבה של הפרויקט ב־Vercel, ואז Redeploy.</p>`}
    ${config.master ? html`<p><a class="btn btn-light btn-sm" href="/master/admins">${icon('users', 16)} כל מנהלי המרכז</a></p>` : ''}
  </section>
  ${googleStatusCard(req)}
</div>
</div>`;
  }

  app.get('/master/settings', requireAdmin, (req, res) => res.page('הגדרות', settingsPage(req)));
  app.post('/master/settings/check', requireAdmin, async (req, res) => res.page('הגדרות', settingsPage(req, await master.checkConnections())));
  app.post('/master/settings/test-email', requireAdmin, async (req, res) => {
    const ok = await mail.test(req.user.email);
    if (!ok) res.flash('error', 'שליחת מייל הבדיקה נכשלה. פרטי השגיאה מופיעים למטה.');
    else if (config.smtp) res.flash('success', `מייל בדיקה נשלח אל ${req.user.email}. אם לא הגיע תוך דקה, בדקו בספאם.`);
    else res.flash('warning', 'המייל לא נשלח: למרכז הניהול לא הוגדר שרת דואר (SMTP_HOST וכו׳). ההוראות מופיעות למטה.');
    res.redirect(303, '/master/settings?tab=mail');
  });
};
