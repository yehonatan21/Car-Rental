'use strict';
// Manager's settings: general and branding, booking rules, policies, reports, system health and the action log.
const { db, audit, getSettings, setSetting, currentPolicy, defaultVehicle, storageInfo } = require('../../db');
const mail = require('../../mail');
const time = require('../../time');
const config = require('../../config');
const google = require('../../google');
const storage = require('../../storage');
const { html, raw, markdown, postForm, field, badge, icon, pageHead, pageTabs, tabPanel, activeTab } = require('../../views/html');
const { validEmail } = require('../public');
const { actionLabel } = require('../../views/audit-labels');
const { brand, saveBrand, validColor, DEFAULT_COLOR } = require('../../brand');
const { SETTING_LABELS, fullName } = require('./shared');

/** Settings → General: this client's own name, contact details, colour and logo (every client runs its own instance). */
function brandingCard(req) {
  const b = brand();
  const s = b.stored;
  return html`<section class="card" id="branding">
  <h2 class="section-title">${icon('users')} פרטי הארגון</h2>
  <p class="muted small card-intro">מופיעים בראש האתר, בדף הבית ובמיילים. שדה ריק חוזר לברירת המחדל של ההתקנה.</p>
  ${postForm(req, '/admin/settings/branding', html`
    <div class="grid2">
      ${field('שם הארגון', html`<input name="org_name" value="${s.org_name || ''}" maxlength="60" placeholder="${config.appName}">`)}
      ${field('מייל ליצירת קשר', html`<input type="email" name="contact_email" value="${s.contact_email || ''}" maxlength="120" dir="ltr" placeholder="${b.contactEmail}">`)}
      ${field('טלפון ליצירת קשר', html`<input type="tel" name="contact_phone" value="${s.contact_phone || ''}" maxlength="30" dir="ltr" placeholder="${b.contactPhone}">`)}
      ${field('שם השולח במיילים', html`<input name="mail_from_name" value="${s.mail_from_name || ''}" maxlength="60" placeholder="${config.mailFromName || b.name}">`,
    'מה שמופיע בתיבת הדואר במקום הכתובת')}
    </div>
    <hr class="form-sep">
    <h3 class="sub-title">${icon('settings', 18)} מראה ודף הבית</h3>
    <div class="grid2">
      ${field('צבע ראשי', html`<input type="color" name="brand_color" value="${b.color}">`, 'כפתורים, קישורים והדגשות. צבע בהיר מדי מוכהה אוטומטית כדי שהטקסט יישאר קריא.')}
      ${field('לוגו', html`<input type="file" name="logo" accept="image/png,image/jpeg,image/webp" data-max-bytes="${config.uploadMaxBytes}">`,
    'תמונה מרובעת נראית הכי טוב. מוצג בראש העמוד ובלשונית הדפדפן.')}
    </div>
    ${b.logoFile ? html`<p class="kv-inline"><img class="brand-logo" src="/brand/logo?v=${b.logoFile}" alt="הלוגו הנוכחי">
      <label class="check"><input type="checkbox" name="remove_logo" value="1"> <span>הסרת הלוגו</span></label></p>` : ''}
    ${field('טקסט פתיחה בדף הבית', html`<textarea name="welcome_text" rows="2" maxlength="300" placeholder="${b.welcomeText}">${s.welcome_text || ''}</textarea>`)}
    <hr class="form-sep">
    <h3 class="sub-title">${icon('shield', 18)} רכז/ת נגישות</h3>
    <p class="muted small">מופיעים ב<a href="/accessibility">הצהרת הנגישות</a>, שהחוק מחייב בכל אתר. עד שימולאו, ההצהרה מציגה "יש להשלים".</p>
    <div class="grid2">
      ${field('שם', html`<input name="a11y_name" value="${s.a11y_name || ''}" maxlength="60" autocomplete="off">`)}
      ${field('טלפון', html`<input type="tel" name="a11y_phone" value="${s.a11y_phone || ''}" maxlength="30" dir="ltr">`)}
      ${field('דואר אלקטרוני', html`<input type="email" name="a11y_email" value="${s.a11y_email || ''}" maxlength="120" dir="ltr">`)}
    </div>
    <div class="form-actions"><button class="btn btn-primary">שמירת השינויים</button></div>`, 'enctype="multipart/form-data"')}
</section>`;
}

/** Settings → Bookings and reminders: the rules every booking request is checked against, and when reminders go out. */
function bookingRulesCard(req) {
  const s = getSettings();
  const input = (k) => {
    const [label, hint] = SETTING_LABELS[k];
    return field(label, html`<input type="number" name="${k}" value="${s[k]}" min="0" step="1" required>`, hint);
  };
  const keys = Object.keys(SETTING_LABELS);
  return postForm(req, '/admin/settings', html`
    <h2 class="section-title">${icon('calendar')} כללי הזמנה</h2>
    <p class="muted small card-intro">כל בקשת הזמנה נבדקת מול הכללים האלה, גם כשמנהל יוצר אותה.</p>
    <label class="check toggle-row"><input type="checkbox" name="auto_approve" value="1" ${s.auto_approve ? 'checked' : ''}>
      <span><b>אישור אוטומטי של בקשות</b><br><small class="muted">בקשה שאין שום דבר שמונע אותה מאושרת מיד, בלי לחכות למנהל: המועד פנוי (כולל זמן ההתארגנות),
        הרכב זמין, והמשתמש פעיל עם רישיון בתוקף. אם בקשה של מישהו אחר ממתינה לאותו זמן, הבקשה נשארת לאישור מנהל.
        המשתמש והמנהלים מקבלים מייל אישור כרגיל.</small></span></label>
    <label class="check toggle-row"><input type="checkbox" name="handover_required" value="1" ${s.handover_required ? 'checked' : ''}>
      <span><b>חובה לרשום החזרה של כל הזמנה</b><br><small class="muted">בלי הסימון, רק הזמנה שהנהג/ת רשמו בה איסוף נשארת פתוחה עד שנרשמת ההחזרה.
        עם הסימון, כל הזמנה נשארת פתוחה עד רישום ההחזרה (על ידי הנהג/ת או מנהל), ומי שלא החזיר/ה 30 דקות אחרי המועד מקבל/ת תזכורת, וגם המנהלים.</small></span></label>
    <div class="grid2">${keys.slice(0, 4).map(input)}</div>
    <hr class="form-sep">
    <h3 class="sub-title">${icon('clock', 18)} תזכורות והתראות במייל</h3>
    <div class="grid2">${keys.slice(4).map(input)}</div>
    <div class="form-actions"><button class="btn btn-primary">שמירת השינויים</button></div>`, 'class="card" id="rules"');
}

/** Settings → System health: a link to the log of everything the managers did. */
const auditCard = () => html`<section class="card" id="audit">
  <h2 class="section-title">${icon('clock')} יומן פעולות</h2>
  <p class="muted small card-intro">כל פעולה של מנהלים (אישורים, שינויי הרשאות, הגדרות, צפייה ברישיונות ובמסמכים) נרשמת עם המועד ומי ביצע אותה.</p>
  <a class="btn btn-light" href="/admin/audit">${icon('list', 18)} לפתיחת היומן</a>
</section>`;

const SETTINGS_TABS = [
  ['general', 'כללי', 'users'], ['bookings', 'הזמנות ותזכורות', 'calendar'], ['integrations', 'מיילים והתחברות', 'file'],
  ['policies', 'נהלים', 'file'], ['reports', 'דוחות', 'chart'], ['health', 'תקינות המערכת', 'shield'],
];

/** Settings → system health: when reminders last ran, and the e-mails that wait or failed (with "retry now"). */
function jobsCard(req) {
  const last = require('../../jobs').lastRun();
  const box = mail.outboxStatus();
  const ago = last ? Math.round((Date.now() - new Date(last.at.replace(' ', 'T')).getTime()) / 60000) : null;
  const BY = { cron: 'הפעלה מתוזמנת', visit: 'כניסה לאתר (התזמון לא פעל)', timer: 'שרת מקומי' };
  return html`<section class="card" id="jobs">
  <h2 class="section-title">${icon('clock')} תזכורות ומיילים</h2>
  <dl class="dl">
    <dt>הרצה אחרונה</dt><dd>${last ? html`${time.fmt(last.at.replace(' ', 'T'))} (לפני ${ago < 1 ? 'פחות מדקה' : `${ago} דקות`}) · ${BY[last.by] || last.by}
      ${ago > 30 ? badge('blocked', 'מאחר') : badge('active', 'תקין')}` : html`${badge('pending', 'עדיין לא')} התזכורות טרם רצו`}</dd>
    <dt>מיילים ממתינים לשליחה</dt><dd>${box.waiting ? html`${box.waiting} · יישלחו שוב אוטומטית` : 'אין'}</dd>
    <dt>מיילים שנכשלו</dt><dd>${box.failed.length || 'אין'}</dd>
  </dl>
  <p class="muted small">תזכורות, התראות ומיילים שנכשלו נשלחים בהרצה מתוזמנת כל 10 דקות. מייל שנכשל נשלח שוב אחרי 1, 5, 15, 60 ו־180 דקות, ואחר כך מופיע כאן.
    מיילים עם קוד התחברות או קישור לבחירת סיסמה לא נשמרים לשליחה חוזרת: מבקשים חדש.</p>
  ${box.failed.length ? html`<table class="table"><thead><tr><th>נושא</th><th>אל</th><th>ניסיונות</th><th>השגיאה האחרונה</th></tr></thead><tbody>
    ${box.failed.map((m) => html`<tr><td data-label="נושא">${m.subject}</td><td data-label="אל"><span dir="ltr">${JSON.parse(m.recipients).join(', ')}</span></td>
      <td data-label="ניסיונות">${m.attempts}</td><td data-label="השגיאה האחרונה"><small>${m.last_error}</small></td></tr>`)}</tbody></table>
    ${postForm(req, '/admin/settings/outbox-retry', html`<button class="btn btn-primary">שליחה חוזרת עכשיו</button>`)}` : ''}
</section>`;
}

/** Settings page: which version runs and where the data is kept, so "is my data saved between versions?" is visible. */
function systemCard() {
  const s = storageInfo();
  const env = process.env;
  const commit = (env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7);
  const count = (sql) => db.prepare(sql).get().n;
  const leftovers = config.onVercel ? ['DATA_DIR', 'ALLOW_TEMPORARY_DATA', 'DB_FILE'].filter((k) => env[k]) : [];
  return html`<section class="card" id="system">
  <h2 class="section-title">${icon('settings')} מערכת ונתונים</h2>
  ${s.perDeployment ? html`<div class="flash flash-error small"><b>מסד נתונים חדש לכל גרסה:</b> מסד הנתונים הזה נוצר במיוחד לפריסה הזו
      על ידי האינטגרציה של Turso ב־Vercel, ולכן הנתונים לא יעברו לגרסה הבאה. יש להגדיר <code>LIBSQL_URL</code> ו־<code>LIBSQL_AUTH_TOKEN</code>
      של מסד נתונים קבוע אחד (פירוט ב־docs/vercel.md).</div>`
    : s.kind === 'hosted'
    ? html`<div class="flash flash-success small">הנתונים נשמרים במסד נתונים קבוע (Turso) ונשארים בין גרסאות.</div>`
    : s.kind === 'temporary'
      ? html`<div class="flash flash-error small"><b>הנתונים זמניים:</b> הם נשמרים בקובץ על השרת ונמחקים בכל גרסה חדשה. יש לחבר מסד נתונים (Turso) לסביבה הזו.</div>`
      : html`<p class="small">הנתונים נשמרים בקובץ <code dir="ltr">${s.file}</code>.</p>`}
  ${leftovers.length ? html`<div class="flash flash-warning small">ב־Vercel מוגדרים ${leftovers.join(', ')}, שלא צריכים להיות שם. יש למחוק אותם ולבצע Redeploy.</div>` : ''}
  <dl class="dl small">
    ${env.VERCEL_ENV ? html`<dt>סביבה</dt><dd>${env.VERCEL_ENV === 'production' ? 'Production (main)' : `${env.VERCEL_ENV} (${env.VERCEL_GIT_COMMIT_REF || '—'})`}</dd>` : ''}
    ${commit ? html`<dt>גרסה</dt><dd><code>${commit}</code> ${env.VERCEL_GIT_COMMIT_MESSAGE ? html`<span class="muted">${env.VERCEL_GIT_COMMIT_MESSAGE.split('\n')[0].slice(0, 80)}</span>` : ''}</dd>` : ''}
    ${s.host ? html`<dt>מסד נתונים</dt><dd><code dir="ltr">${s.host}</code> <span class="muted">(מתוך ${s.from})</span></dd>
    <dt>מפתח מסד הנתונים</dt><dd>${s.keyExpiresAt ? `תקף עד ${time.fmt(s.keyExpiresAt.slice(0, 10))}` : 'ללא תפוגה'}
      <span class="muted small">(מוחלף ממרכז הניהול)</span></dd>` : ''}
    <dt>מזהה מסד הנתונים</dt><dd><code>${s.id}</code> <span class="muted">נוצר ${time.fmt(s.createdAt)}</span></dd>
    <dt>נתונים</dt><dd>${count('SELECT COUNT(*) AS n FROM users')} משתמשים · ${count("SELECT COUNT(*) AS n FROM bookings WHERE kind = 'booking'")} הזמנות</dd>
  </dl>
  <p class="muted small">אחרי פריסה של גרסה חדשה, מזהה מסד הנתונים חייב להישאר זהה. אם הוא השתנה, הגרסה החדשה מחוברת למסד נתונים אחר (או חדש).</p>
</section>`;
}

/** Settings page: how e-mail is sent, the last delivery error, and a test button. */
function emailStatusCard(req, { action = '/admin/settings/test-email', recipients = true } = {}) {
  const m = mail.status();
  const admins = recipients ? mail.adminEmails() : [];
  return html`<section class="card" id="email">
  <h2 class="section-title">${icon('file')} שליחת מיילים</h2>
  ${m.configured
    ? html`<p>${m.verified === false ? badge('blocked', 'שגיאה') : badge('active', 'מוגדר')}
        שרת: <code>${m.host}:${m.port}</code> ${m.secure ? '(TLS)' : '(STARTTLS)'} · משתמש: <code>${m.user || '—'}</code> · שולח: <b>${m.fromName}</b> <code>&lt;${m.from}&gt;</code></p>`
    : config.onVercel || config.production
      ? html`<div class="flash flash-error small"><b>מיילים לא נשלחים:</b> באתר הזה לא הוגדר שרת דואר (<code>SMTP_HOST</code>),
          ולכן מנהלים ולקוחות לא מקבלים שום מייל.</div>
        <p class="small">${config.onVercel
          ? html`להגדרה: ב־Vercel ← Project ← <b>Settings ← Environment Variables</b> מוסיפים <code>SMTP_HOST</code>, <code>SMTP_PORT</code>,
            <code>SMTP_USER</code>, <code>SMTP_PASS</code> (מסומנים ל־Production), ואז <b>Deployments ← ⋯ ← Redeploy</b>. משתנים חלים רק על פריסה חדשה.`
          : html`להגדרה מוסיפים <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code> למשתני הסביבה ומפעילים מחדש.`}
          פירוט: <code>docs/email-setup.md</code>.</p>`
      : html`<p>${badge('pending', 'לא מוגדר')} לא הוגדר שרת דואר (<code>SMTP_HOST</code>), ולכן מיילים <b>לא נשלחים</b>:
        הם נשמרים בתיקייה <code>data/outbox</code>, וקודי התחברות מודפסים בחלון השרת. להגדרה (למשל Gmail) ראו README ← "מיילים אמיתיים".</p>`}
  ${m.lastError ? html`<div class="flash flash-error small"><b>שגיאה אחרונה (${time.fmt(time.toLocal(m.lastError.at))}):</b> <code>${m.lastError.message}</code>
    ${/Invalid login|Username and Password not accepted|535/i.test(m.lastError.message) ? html`<br>שם המשתמש או הסיסמה נדחו. ב־Gmail יש להשתמש ב־App password (לא בסיסמה הרגילה).` : ''}
    ${/ETIMEDOUT|ECONNREFUSED|ENOTFOUND|Greeting never received|timeout/i.test(m.lastError.message) ? html`<br>אין חיבור לשרת הדואר: בדקו את SMTP_HOST ו־SMTP_PORT (ב־Gmail: 465), ושחומת האש מאפשרת יציאה.` : ''}</div>` : ''}
  ${!recipients ? '' : admins.length
    ? html`<p class="small">הודעות על בקשות הזמנה חדשות נשלחות אל המנהלים הפעילים: <span dir="ltr">${admins.join(', ')}</span></p>`
    : html`<div class="flash flash-warning small">אין מנהל פעיל, ולכן אף אחד לא יקבל הודעה על בקשות הזמנה חדשות.</div>`}
  ${m.lastSentAt && m.configured ? html`<p class="muted small">מייל אחרון נשלח בהצלחה: ${time.fmt(time.toLocal(m.lastSentAt))}</p>` : ''}
  ${postForm(req, action, html`<button class="btn btn-light btn-sm">שליחת מייל בדיקה אל ${req.user.email}</button>`)}
</section>`;
}

/** Settings page: is "Sign in with Google" set up, and what exactly to enter in Google Cloud Console. */
function googleStatusCard(req) {
  const g = google.status();
  const check = (ok, text) => html`<li class="note-line ${ok ? 'ok' : 'bad'}">${icon(ok ? 'check' : 'alert', 18)} <span>${text}</span></li>`;
  const here = `${req.protocol}://${req.get('host')}`;
  return html`<section class="card" id="google">
  <h2 class="section-title">${icon('login')} התחברות עם Google</h2>
  <p>${g.enabled ? badge('active', 'מופעלת') : badge('blocked', 'לא מופעלת')}
    ${g.enabled ? 'הכפתור מוצג בדפי ההתחברות וההרשמה.' : 'הכפתור מוסתר עד שההגדרה תושלם.'}</p>
  <ul class="plain">
    ${check(g.clientIdSet, html`<code>GOOGLE_CLIENT_ID</code> מוגדר ב־.env`)}
    ${g.clientIdSet && !g.clientIdLooksRight ? html`<li class="note-line bad">${icon('alert', 18)} ה־Client ID אמור להסתיים ב־<code>.apps.googleusercontent.com</code></li>` : ''}
    ${check(g.secretSet, html`<code>GOOGLE_CLIENT_SECRET</code> מוגדר ב־.env`)}
    ${check(here === g.origin, html`האתר פתוח בכתובת שב־<code>BASE_URL</code> (${g.origin})`)}
  </ul>
  ${here !== g.origin ? html`<p class="small note-line">${icon('alert', 16)} פתחת את האתר בכתובת <code>${here}</code>. Google יחזיר את המשתמשים רק לכתובת <code>${g.origin}</code>,
    ולכן כפתור Google יפעל רק שם. כדי להשתמש בכתובת אחרת, יש לעדכן את <code>BASE_URL</code> ב־.env.</p>` : ''}
  ${g.relay ? html`<p class="small note-line">${icon('check', 16)} ההתחברות עוברת דרך כתובת החזרה של <code dir="ltr">${g.relay}</code>,
    שכבר רשומה ב־Google, ומשם חוזרת לאתר הזה. אין צורך להוסיף את האתר הזה ב־Google Cloud Console.</p>` : html`
  <h3>מה להזין ב־Google Cloud Console</h3>
  <p class="small">APIs &amp; Services ← Credentials ← OAuth client ID (Web application):</p>
  <dl class="dl small">
    <dt>Authorized JavaScript origins</dt><dd><code>${g.origin}</code></dd>
    <dt>Authorized redirect URIs</dt><dd><code>${g.redirectUri}</code></dd>
  </dl>`}
  <p class="muted small">כל עוד מסך ההסכמה (OAuth consent screen) במצב <b>Testing</b>, רק חשבונות שהוספו ב־<b>Test users</b> יכולים להתחבר.
    אחרי עריכת .env יש להפעיל מחדש את השרת.</p>
  ${g.lastError ? html`<div class="flash flash-error small"><b>שגיאה אחרונה (${time.fmt(time.toLocal(g.lastError.at))}):</b>
    <code>${g.lastError.message}</code></div>` : ''}
</section>`;
}


module.exports = ({ app, requireAdmin, logoUpload }) => {
  // ---------- Policies ----------
  /** Settings → Rules (and /admin/policies): edit the rules as a new version, see the versions and who accepted. */
  function policiesPanel(req) {
    const p = currentPolicy();
    const versions = db.prepare(`SELECT p.version, p.created_at, p.requires_reaccept, COUNT(a.id) AS accepted
      FROM policies p LEFT JOIN policy_acceptances a ON a.policy_version = p.version GROUP BY p.version ORDER BY p.version DESC`).all();
    return html`
<p class="muted">גרסה נוכחית: ${p.version}. כל שמירה יוצרת גרסה חדשה.</p>
<div class="grid2">
  ${postForm(req, '/admin/policies', html`
    <h2 class="section-title">${icon('file')} עריכה – תיצור גרסה ${p.version + 1}</h2>
    ${field('תוכן הנהלים', html`<textarea name="content" rows="20" class="mono" required>${p.content}</textarea>`, 'כותרות: # / ## , רשימות: - , הדגשה: **טקסט**')}
    <label class="check"><input type="checkbox" name="requires_reaccept" value="1"> <span>שינוי מהותי – לדרוש מכל המשתמשים אישור מחדש לפני ההזמנה הבאה</span></label>
    <button class="btn btn-primary">פרסום גרסה חדשה</button>`, 'class="card"')}
  <section class="card">
    <h2 class="section-title">${icon('list')} גרסאות</h2>
    <table class="table"><thead><tr><th>גרסה</th><th>פורסמה</th><th>אישור מחדש</th><th>אישורים</th></tr></thead><tbody>
    ${versions.map((x) => html`<tr><td data-label="גרסה">${x.version}</td><td data-label="פורסמה">${time.fmt(x.created_at)}</td>
      <td data-label="אישור מחדש">${x.requires_reaccept ? 'כן' : '—'}</td><td data-label="אישורים">${x.accepted}</td></tr>`)}
    </tbody></table>
    <h3>תצוגה מקדימה (גרסה נוכחית)</h3>
    <div class="prose">${markdown(p.content)}</div>
  </section>
</div>`;
  }

  app.get('/admin/policies', requireAdmin, (req, res) => {
    res.page('ניהול נהלים', html`${pageHead('נהלי השאלת הרכב', { iconName: 'shield', sub: 'נמצאים גם ב־הגדרות ← נהלים.' })}${policiesPanel(req)}`);
  });

  app.post('/admin/policies', requireAdmin, (req, res) => {
    const content = String(req.body.content || '').trim();
    if (!content) { res.flash('error', 'התוכן ריק'); return res.redirect('/admin/settings?tab=policies'); }
    const version = currentPolicy().version + 1;
    db.prepare('INSERT INTO policies (version, content, requires_reaccept, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(version, content, req.body.requires_reaccept === '1' ? 1 : 0, req.user.id, time.stamp());
    audit(req.user.id, 'policy.publish', 'policy', version, req.body.requires_reaccept === '1' ? 'requires reaccept' : '');
    res.flash('success', `גרסה ${version} פורסמה`);
    res.redirect('/admin/settings?tab=policies');
  });

  // ---------- Settings & audit ----------
  app.get('/admin/settings', requireAdmin, (req, res) => {
    const tab = activeTab(req, SETTINGS_TABS);
    res.page('הגדרות', html`
${pageHead('הגדרות', { iconName: 'settings', sub: 'פרטי הארגון, כללי ההזמנה והתזכורות, מיילים והתחברות, נהלים, דוחות ותקינות המערכת.' })}
${pageTabs(SETTINGS_TABS, 'חלקי ההגדרות', tab)}
<div class="tab-panels">
  ${tabPanel('general', tab, brandingCard(req))}
  ${tabPanel('bookings', tab, bookingRulesCard(req))}
  ${tabPanel('integrations', tab, html`${emailStatusCard(req)}${googleStatusCard(req)}`)}
  ${tab === 'policies' ? tabPanel('policies', tab, policiesPanel(req))
    : html`<div class="tab-panel" id="policies" role="tabpanel" data-load hidden></div>`}
  ${tab === 'reports' ? tabPanel('reports', tab, reportsPanel(req))
    // Computed only when opened: the tab then loads ?tab=reports (data-load, see app.js), the others stay quick.
    : html`<div class="tab-panel" id="reports" role="tabpanel" data-load hidden></div>`}
  ${tabPanel('health', tab, html`${jobsCard(req)}${systemCard()}${auditCard()}`)}
</div>`);
  });

  // The reports used to be a page of their own; old links and bookmarks open the tab.
  app.get('/admin/reports', requireAdmin, (req, res) => {
    const q = new URLSearchParams(Object.entries(req.query).filter(([k, v]) => ['period', 'from', 'to'].includes(k) && typeof v === 'string'));
    q.set('tab', 'reports');
    res.redirect(301, `/admin/settings?${q}`);
  });

  app.post('/admin/settings/branding', requireAdmin, logoUpload, (req, res) => {
    const b = req.body;
    const color = String(b.brand_color || '').toLowerCase();
    const values = {
      org_name: b.org_name, mail_from_name: b.mail_from_name, contact_phone: b.contact_phone, welcome_text: b.welcome_text,
      contact_email: b.contact_email, a11y_name: b.a11y_name, a11y_phone: b.a11y_phone, a11y_email: b.a11y_email,
      // The default colour is stored as "no override", so the instance's BRAND_COLOR (if any) applies again.
      brand_color: validColor(color) && color !== DEFAULT_COLOR ? color : '',
    };
    if (values.a11y_email && !validEmail(String(values.a11y_email).trim())) {
      storage.discard(req.file);
      res.flash('error', 'כתובת המייל של רכז/ת הנגישות אינה תקינה');
      return res.redirect('/admin/settings?tab=general');
    }
    if (values.contact_email && !validEmail(String(values.contact_email).trim())) {
      storage.discard(req.file);
      res.flash('error', 'כתובת המייל ליצירת קשר אינה תקינה');
      return res.redirect('/admin/settings?tab=general');
    }
    const old = brand().logoFile;
    if (req.file) {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(req.file.mimetype)) {
        storage.discard(req.file);
        res.flash('error', 'הלוגו צריך להיות תמונה (PNG, JPG או WebP)');
        return res.redirect('/admin/settings?tab=general');
      }
      storage.keep(req.file);
      values.logo_file = req.file.filename;
    } else if (b.remove_logo === '1') {
      values.logo_file = '';
    }
    saveBrand(values);
    if ('logo_file' in values && old) storage.remove(old);
    audit(req.user.id, 'settings.branding', null, null, Object.keys(values).filter((k) => values[k]).join(', '));
    res.flash('success', 'פרטי הארגון נשמרו');
    res.redirect('/admin/settings?tab=general');
  });

  app.post('/admin/settings/outbox-retry', requireAdmin, async (req, res) => {
    const n = mail.retryFailed();
    const r = await mail.drainOutbox();
    audit(req.user.id, 'mail.retry', null, null, `${n} → ${r.sent} נשלחו`);
    res.flash(r.sent || !n ? 'success' : 'warning', !n ? 'אין מיילים שנכשלו.' : r.sent === n ? `${n} המיילים נשלחו.` : `נשלחו ${r.sent} מתוך ${n}. השאר ממתינים לניסיון הבא.`);
    res.redirect(303, '/admin/settings?tab=health#jobs');
  });

  app.post('/admin/settings/test-email', requireAdmin, async (req, res) => {
    const ok = await mail.test(req.user.email);
    if (!ok) res.flash('error', 'שליחת מייל הבדיקה נכשלה. פרטי השגיאה מופיעים למטה.');
    else if (config.smtp) res.flash('success', `מייל בדיקה נשלח אל ${req.user.email}. אם לא הגיע תוך דקה, בדקו בספאם.`);
    else if (config.onVercel || config.production) res.flash('warning', 'המייל לא נשלח: באתר הזה לא הוגדר שרת דואר (SMTP). ההוראות מופיעות למטה.');
    else res.flash('warning', 'מייל הבדיקה לא נשלח אלא נשמר בתיקייה data/outbox, כי לא הוגדר שרת דואר (SMTP).');
    res.redirect('/admin/settings?tab=integrations');
  });

  app.post('/admin/settings', requireAdmin, (req, res) => {
    for (const k of Object.keys(SETTING_LABELS)) {
      const n = Number(req.body[k]);
      if (Number.isInteger(n) && n >= 0) setSetting(k, n);
    }
    // A checkbox: absent when unticked. Only this form posts the booking rules, so absent means off.
    if (Object.keys(SETTING_LABELS).some((k) => k in req.body)) {
      for (const k of ['auto_approve', 'handover_required']) setSetting(k, req.body[k] === '1' ? 1 : 0);
    }
    audit(req.user.id, 'settings.update', null, null, JSON.stringify(req.body, [...Object.keys(SETTING_LABELS), 'auto_approve', 'handover_required']));
    res.flash('success', 'ההגדרות נשמרו');
    res.redirect('/admin/settings?tab=bookings');
  });

  // ---------- Reports ----------
  /** Settings → Reports: the car's use, when, how fast requests are answered, for a chosen period. */
  function reportsPanel(req) {
    const PERIODS = [['30', '30 הימים האחרונים'], ['90', '3 חודשים'], ['365', 'שנה']];
    const days = PERIODS.some(([k]) => k === req.query.period) ? Number(req.query.period) : 30;
    const custom = time.isValidDate(req.query.from) && time.isValidDate(req.query.to) && req.query.from <= req.query.to;
    const to = custom ? req.query.to : time.today();
    const from = custom ? req.query.from : time.addDays(to, -(days - 1));
    const r = require('../../reports').usageReport(defaultVehicle().id, from, to);
    const maxWeekday = Math.max(...r.weekday.map((w) => w.avgHours), 0.1);
    const maxHour = Math.max(...r.hourOfDay, 0.1);
    const bar = (value, max, label) => html`<div class="bar-row"><span class="bar-label">${label}</span>
      <span class="bar">${value > 0 ? raw(`<i style="width:${Math.max(2, (value / max) * 100).toFixed(1)}%"></i>`) : ''}</span><b>${value}</b></div>`;
    const hoursLabel = (h) => (h == null ? '—' : h < 1 ? `${Math.max(1, Math.round(h * 60))} דק׳` : `${h} ש׳`);
    const stat = (n, label, sub) => html`<div class="stat"><b>${n}</b><span>${label}${sub ? html`<small>${sub}</small>` : ''}</span></div>`;
    return html`
<p class="muted">התקופה: ${time.fmt(from)}–${time.fmt(to)}${r.pastDays < r.days ? ` · ${r.pastDays} ימים עד היום` : ''}</p>
<form class="filters" method="get" action="/admin/settings">
  <input type="hidden" name="tab" value="reports">
  ${PERIODS.map(([k, l]) => html`<a class="btn btn-sm ${!custom && Number(k) === days ? 'btn-primary' : 'btn-light'}" href="?tab=reports&period=${k}">${l}</a>`)}
  <label class="inline-label">מ־<input type="date" name="from" value="${custom ? from : ''}"></label>
  <label class="inline-label">עד<input type="date" name="to" value="${custom ? to : ''}"></label>
  <button class="btn btn-light btn-sm">הצגה</button>
</form>
<div class="stats report-stats">
  ${stat(`${r.utilizationPct}%`, 'ניצולת הרכב', `${r.bookedHours} שעות מתוך ${r.pastDays * 24}`)}
  ${stat(r.bookings, 'הזמנות', r.averageHours ? `ממוצע ${r.averageHours} שעות` : '')}
  ${stat(r.idleDays, 'ימים בלי שימוש', `מתוך ${r.pastDays}`)}
  ${stat(hoursLabel(r.answerMedianHours), 'זמן מענה לבקשה (חציון)', r.answerMaxHours == null ? '' : `הארוך ביותר: ${hoursLabel(r.answerMaxHours)}`)}
  ${r.returnsRecorded ? html`${stat(r.kmDriven.toLocaleString('he-IL'), 'ק״מ שנסעו', `לפי ${r.returnsRecorded} החזרות שנרשמו`)}
  ${stat(r.lateReturns, 'החזרות באיחור', 'יותר מ־30 דקות אחרי המועד')}` : ''}
</div>
<div class="grid2">
  <section class="card">
    <h2 class="section-title">${icon('calendar')} שעות שימוש ממוצעות לפי יום</h2>
    <div class="bars">${r.weekday.map((w) => bar(w.avgHours, maxWeekday, w.day))}</div>
  </section>
  <section class="card">
    <h2 class="section-title">${icon('clock')} מתי הרכב בשימוש (שעות לפי שעה ביום)</h2>
    <div class="bars bars-hours">${r.hourOfDay.map((h, i) => (i >= 6 && i <= 23 ? bar(h, maxHour, `${String(i).padStart(2, '0')}:00`) : ''))}</div>
  </section>
</div>
<div class="grid2">
  <section class="card">
    <h2 class="section-title">${icon('list')} בקשות בתקופה</h2>
    <dl class="dl">
      <dt>בקשות שהוגשו</dt><dd>${r.requests}</dd>
      <dt>אושרו אוטומטית</dt><dd>${r.autoApproved}</dd>
      <dt>נדחו</dt><dd>${r.rejected}</dd>
      <dt>בוטלו</dt><dd>${r.cancelled}</dd>
      <dt>עדיין ממתינות</dt><dd>${r.stillWaiting ? html`<a href="/admin/bookings?status=pending">${r.stillWaiting}</a>` : 0}</dd>
      <dt>הזמנות קדימה בתקופה</dt><dd>${r.aheadBookings}</dd>
      <dt>הרכב חסום (טיפול, תחזוקה)</dt><dd>${r.blockedHours} שעות</dd>
    </dl>
  </section>
  <section class="card">
    <h2 class="section-title">${icon('users')} המשתמשים הפעילים ביותר</h2>
    ${r.topUsers.length ? html`<div class="bars">${r.topUsers.map((u) => bar(u.hours, r.topUsers[0].hours, html`<a href="/admin/users/${u.id}">${u.name}</a>`))}</div>
      <p class="muted small">שעות שימוש בתקופה.</p>` : html`<p class="empty">${icon('users', 28)}<span>אין שימוש בתקופה.</span></p>`}
  </section>
</div>
<p class="muted small">הזמנות שהסתיימו או אושרו נספרות עד היום; ניצולת = שעות שימוש מתוך כל שעות התקופה. זמן מענה: מהגשת הבקשה עד שאושרה או נדחתה.</p>`;
  }

  app.get('/admin/audit', requireAdmin, (req, res) => {
    // Who did it, and who or what it was about, by name (the account may have been deleted since: then by number).
    const rows = db.prepare(`SELECT a.*, u.first_name, u.last_name, t.first_name AS t_first, t.last_name AS t_last
      FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN users t ON a.target_type = 'user' AND t.id = a.target_id
      ORDER BY a.id DESC LIMIT 300`).all();
    const target = (r) => {
      if (r.target_type === 'user') {
        return r.t_first != null ? html`<a href="/admin/users/${r.target_id}">${r.t_first} ${r.t_last}</a>` : html`משתמש/ת #${r.target_id} (נמחק/ה)`;
      }
      if (r.target_type === 'booking') return html`<a href="/admin/bookings/${r.target_id}">הזמנה #${r.target_id}</a>`;
      return r.target_type ? `${r.target_type} #${r.target_id}` : '';
    };
    res.page('יומן פעולות', html`
${pageHead('יומן פעולות', { iconName: 'clock', sub: 'מי עשה מה ומתי: 300 הפעולות האחרונות באתר.' })}
<section class="card">
${rows.length ? html`<table class="table"><thead><tr><th>מועד</th><th>מבצע/ת</th><th>פעולה</th><th>על</th><th>פרטים</th></tr></thead><tbody>
${rows.map((r) => html`<tr><td data-label="מועד">${time.fmt(r.at)}</td><td data-label="מבצע/ת">${r.actor_id ? fullName(r) || `#${r.actor_id}` : 'מערכת'}</td>
  <td data-label="פעולה"><span title="${r.action}">${actionLabel(r.action)}</span></td>
  <td data-label="על">${target(r)}</td>
  <td data-label="פרטים" class="audit-details">${r.details}</td></tr>`)}
</tbody></table>` : html`<p class="empty">${icon('clock', 28)}<span>עדיין אין פעולות ביומן. כאן יופיעו אישורים, ביטולים, שינויי הגדרות ופעולות מנהלים אחרות.</span></p>`}
</section>`);
  });
};

// Shared with the master console's settings (routes/master.js).
module.exports.emailStatusCard = emailStatusCard;
module.exports.googleStatusCard = googleStatusCard;
