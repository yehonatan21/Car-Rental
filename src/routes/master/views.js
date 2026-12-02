'use strict';
// Page pieces shared by the console's pages (src/routes/master/*): client states, monitoring cards.
const time = require('../../time');
const master = require('../../master');
const monitoring = require('../../monitoring');
const alerts = require('../../alerts');
const { DEFAULT_COLOR } = require('../../brand');
const { html, postForm, badge, icon } = require('../../views/html');
const { mainAdminEmail } = require('../../bootstrap');
const fullName = (u) => `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim();
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const LOGO_MAX_BYTES = 1024 * 1024;
const VERCEL_TOKENS_URL = 'https://vercel.com/account/tokens';

/**
 * Setting other people's passwords is for the main admin only: the ADMIN_EMAIL account (or, while ADMIN_EMAIL is not
 * set, every console admin).
 */
const isMainAdmin = (u) => { const main = mainAdminEmail(); return Boolean(u) && (!main || u.email === main); };
const ROLE_LABEL = (u) => (u.role === 'admin' ? badge('admin', 'מנהל/ת') : badge('completed', 'משתמש/ת'));

/** Created here in the last 20 minutes: a site that does not answer yet is most likely still being built. */
const isNew = (c) => Boolean(c.provisioned) && c.created_at >= time.stamp(new Date(Date.now() - 20 * 60000));

/**
 * "Sign in as manager" is a form post with the session's token, never a plain link: it can create or promote a manager
 * account on the client's site, so a link on another page, or a browser prefetching links, must not set it off.
 */
const loginButton = (req, c, next, inner, cls, title = '') => postForm(req, `/master/clients/${encodeURIComponent(c.slug)}/login`,
  html`${next ? html`<input type="hidden" name="next" value="${next}">` : ''}<button class="${cls}" ${title ? html`title="${title}"` : ''}>${inner}</button>`,
  'class="inline"');

/** A count of waiting items in the list: when there are any, it signs in to that site straight at the page with them. */
const waitingCount = (req, c, st, n, page) => (n && st.online
  ? loginButton(req, c, page, n, 'waiting-link', `כניסה כמנהל לרשימה באתר של ${c.name}`) : String(n || 0));

/**
 * A summary box of one kind of waiting item across all sites, with the sites that have any: each opens that site,
 * signed in as manager, at the list of those items.
 */
function waitingBox(req, clients, statuses, key, iconName, label, page) {
  const sites = clients.map((c, i) => ({ c, st: statuses[i], n: statuses[i].online ? statuses[i].data.counts?.[key] || 0 : 0 })).filter((x) => x.n);
  const total = sites.reduce((t, x) => t + x.n, 0);
  return html`<div class="stat ${total ? 'hot' : ''}">${icon(iconName)}<b>${total}</b><span>${label}</span>
    ${sites.length ? html`<ul class="stat-sites">${sites.map(({ c, n }) => html`<li>${loginButton(req, c, page, `${c.name}: ${n}`, 'site-chip')}</li>`)}</ul>`
    : html`<small class="muted">אין כרגע באף אתר</small>`}</div>`;
}

function stateBadge(c, st) {
  if (st.online) return st.data.suspended ? badge('pending', 'מושהה') : badge('active', 'פעיל');
  if (!c.url) return badge('pending', isNew(c) ? 'בבנייה' : 'ללא כתובת');
  if (isNew(c) && ['unreachable', 'timeout', 'not_app', 'down'].includes(st.kind)) return badge('pending', 'בבנייה');
  return badge('blocked', 'לא זמין');
}

const dot = (color) => html`<span class="client-dot" style="background:${/^#[0-9a-f]{6}$/i.test(color || '') ? color : DEFAULT_COLOR}"></span>`;
const statusData = (st) => (st.online ? st.data : st.last);

// ---------- Monitoring (src/monitoring.js) ----------
const LEVEL = { ok: ['active', 'תקין'], warn: ['pending', 'לבדוק'], bad: ['rejected', 'בעיה'] };
const levelDot = (lv, text) => html`<span class="mon-dot mon-${lv}" aria-hidden="true"></span><span class="sr-only">${LEVEL[lv][1]}: </span>${text}`;
const num = (n) => (n == null ? '—' : Number(n).toLocaleString('he-IL'));
function bytes(n) {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = Number(n);
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; } // decimal, as the plans state their limits (5 GB = 5×10⁹)
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
/** A usage bar: used of limit, coloured by its level. */
const meterRow = (label, m, fmt = num) => html`<div class="mon-meter">
  <div class="mon-meter-head"><span>${label}</span><b dir="ltr">${fmt(m.used)}${m.limit ? html` / ${fmt(m.limit)}` : ''}</b></div>
  ${m.limit ? html`<div class="mon-bar mon-${m.level}" role="img" aria-label="${m.pct}%"><i style="width:${Math.min(100, Math.max(m.pct, 1))}%"></i></div>
    <small class="muted">${m.pct}% ${m.level === 'ok' ? '' : m.level === 'warn' ? '· מתקרב למגבלה' : '· כמעט במגבלה!'}</small>` : ''}
</div>`;

function accountCard(title, iconName, a, body) {
  return html`<section class="card mon-card">
  <h3 class="section-title">${icon(iconName)} ${title}</h3>
  ${a.ok ? body(a.data) : html`<p class="muted">${a.error === 'not_configured' ? 'אין מפתח API לשירות הזה (הגדרות ← חיבורים).' : html`לא ניתן לקרוא את הנתונים: <span dir="ltr">${a.error}</span>`}</p>`}
</section>`;
}

/** Server errors of the last 24 hours on every site (src/errors.js): what, where in the code, how often, and the stack. */
/** A site's error kinds in the last 24 hours, each with its state: 'open', 'handled' or 'again' (src/alerts.js). */
const siteErrors = (handled, slug, errors) => (errors?.recent || []).map((e) => ({ ...e, slug, state: alerts.errorState(handled, slug, e) }));

/** Server errors of the last 24 hours on every site (src/errors.js), each to be marked as handled once dealt with. */
function errorsCard(req, sites) {
  const handled = alerts.handledErrors();
  const all = sites.flatMap((s) => siteErrors(handled, s.slug, s.errors).map((e) => ({ ...e, site: s.site })))
    .sort((a, b) => (a.last_at < b.last_at ? 1 : -1));
  const rows = all.filter((e) => e.state !== 'handled');
  const hidden = all.length - rows.length;
  const since = time.stamp(new Date(Date.now() - 24 * 3600000));
  const mark = (e) => postForm(req, '/master/errors/handled', html`<input type="hidden" name="site" value="${e.slug}"><input type="hidden" name="fp" value="${e.fp}">
    <button class="btn btn-light btn-sm">${icon('check', 16)} סמן כטופל</button>`, 'class="inline"');
  return html`<section class="card" id="errors">
  <div class="mon-errors-head"><h3 class="section-title">${icon('alert')} שגיאות שרת (24 שעות)</h3>
    ${rows.length > 1 ? postForm(req, '/master/errors/handled', html`${rows.map((e) => html`<input type="hidden" name="item" value="${e.slug}:${e.fp}">`)}
      <button class="btn btn-light btn-sm">${icon('check', 16)} סמן הכל כטופל</button>`, 'class="inline"') : ''}</div>
  ${rows.length ? html`<ul class="mon-errors">${rows.map((e) => html`<li>
    <div class="mon-error-top"><div>${levelDot('warn', html`<b>${e.site}</b>: <span dir="ltr">${e.name}: ${e.message}</span>`)}
      ${e.state === 'again' ? html`<span class="badge badge-rejected">חזרה</span>` : e.first_at >= since ? html`<span class="badge badge-pending">חדשה</span>` : ''}</div>
      ${mark(e)}</div>
    <div class="muted small">${e.count} פעמים · לאחרונה ${time.fmt(e.last_at.slice(0, 16))}${e.route ? html` · <span dir="ltr">${e.route}</span>` : ''}${e.frame ? html` · <span dir="ltr">${e.frame}</span>` : ''}</div>
    ${e.stack ? html`<details><summary class="small">מקום בקוד</summary><pre dir="ltr">${e.stack}</pre></details>` : ''}
  </li>`)}</ul>` : html`<p>${levelDot('ok', hidden ? 'אין שגיאות פתוחות.' : 'לא היו שגיאות שרת ב־24 השעות האחרונות.')}</p>`}
  ${hidden ? html`<p class="muted small">${hidden === 1 ? 'שגיאה אחת סומנה כטופלה ומוסתרת' : `${hidden} שגיאות סומנו כטופלו ומוסתרות`}. אם תקרה שוב, תופיע כאן עם התווית "חזרה" ותישלח עליה התראה.</p>` : ''}
  <p class="muted small">נשמר בכל אתר בלי פרטי בקשה או משתמש: סוג השגיאה, הודעה מקוצרת והמקום בקוד. על סוג חדש נשלחת התראה במייל.</p>
</section>`;
}

/** The errors column: kinds not marked as handled (amber when new or back). */
function errorsCell(slug, errors) {
  if (!errors) return '—';
  const open = siteErrors(alerts.handledErrors(), slug, errors).filter((e) => e.state !== 'handled');
  if (!open.length) return levelDot('ok', 'אין');
  const since = time.stamp(new Date(Date.now() - 24 * 3600000));
  const warn = open.some((e) => e.state === 'again' || e.first_at >= since);
  return html`<a href="#errors">${levelDot(warn ? 'warn' : 'ok', `${open.length} פתוחות`)}</a>`;
}

/** The alerts e-mailed and still open (src/alerts.js), and who gets them. */
function alertsCard(open, to) {
  return html`<section class="card mon-alerts" id="alerts">
  <h3 class="section-title">${icon('alert')} התראות במייל</h3>
  ${open.length ? html`<ul class="mon-alert-list">${open.map((a) => html`<li>${levelDot(a.level, a.text)} <span class="muted small">מאז ${time.fmt(a.since.slice(0, 16))}</span></li>`)}</ul>`
    : html`<p>${levelDot('ok', 'אין התראות פתוחות.')}</p>`}
  <p class="muted small">${to.length ? html`נשלחות אל ${to.join(', ')}` : 'כבויות (ALERT_EMAIL=off) או שאין מנהל פעיל לשלוח אליו'}: כשבעיה מופיעה, מחמירה או נפתרת, ותזכורת פעם ביום כל עוד היא פתוחה. הבדיקה רצה עם המשימות המתוזמנות.</p>
</section>`;
}

function monitoringSection(req, clients, statuses, acc, own, ownDb) {
  const online = statuses.map((st, i) => ({ c: clients[i], st, d: st.online ? st.data : null }));
  const mailToday = online.reduce((t, x) => t + (x.d?.metrics?.mail?.today?.recipients || 0), 0) + (own?.mail?.today?.recipients || 0);
  const mailFailedToday = online.reduce((t, x) => t + (x.d?.metrics?.mail?.today?.failed || 0), 0);
  const outboxFailed = online.reduce((t, x) => t + (x.d?.metrics?.mail?.failed || 0), 0);
  const outboxWaiting = online.reduce((t, x) => t + (x.d?.metrics?.mail?.waiting || 0), 0);
  const mailMeter = monitoring.meter(mailToday, monitoring.mailDailyLimit());
  // A site's errors count as something to check only while some are not marked as handled.
  const handled = alerts.handledErrors();
  const checks = online.map((x) => monitoring.siteChecks(x.st, x.st.ms).map((k) => (k.key !== 'errors' ? k
    : { ...k, level: siteErrors(handled, x.c.slug, x.d?.metrics?.errors).some((e) => e.state === 'again' || (e.state === 'open' && k.level !== 'ok')) ? 'warn' : 'ok' })));
  const jobsAges = checks.map((ch) => ch.find((k) => k.key === 'jobs')).filter(Boolean);
  const jobsLevel = jobsAges.some((j) => j.level === 'bad') ? 'bad' : jobsAges.some((j) => j.level === 'warn') ? 'warn' : 'ok';
  const t = acc.turso.ok ? acc.turso.data : null;
  const v = acc.vercel.ok ? acc.vercel.data : null;
  const problems = [
    ...checks.flat().filter((k) => k.level !== 'ok'),
    ...(t ? Object.values(t.meters).filter((m) => m.level !== 'ok') : []), ...(v ? Object.values(v.meters).filter((m) => m.level !== 'ok') : []),
    ...(mailMeter.level !== 'ok' ? [mailMeter] : []), ...(t?.blocked.reads || t?.blocked.writes || t?.paymentFailing || v?.blocked ? [{ level: 'bad' }] : []),
  ];
  const overall = problems.some((p) => p.level === 'bad') ? 'bad' : problems.length ? 'warn' : 'ok';
  return html`<section class="monitoring" id="monitoring">
  <p class="mon-overall">${badge(LEVEL[overall][0], overall === 'ok' ? 'הכול תקין' : overall === 'warn' ? `${problems.length} דברים לבדוק` : 'יש בעיה')}
    ${overall === 'ok' ? '' : html`<span class="muted small">הנקודות הצהובות והאדומות למטה מראות מה.</span>`}</p>
  <div class="mon-grid">
    ${accountCard('מסדי נתונים (Turso)', 'file', acc.turso, (d) => html`
      <dl class="dl"><dt>תוכנית</dt><dd>${d.plan || '—'}${d.overages ? ' (חריגות מותרות)' : ''}</dd>
        <dt>יתרת זיכוי</dt><dd dir="ltr">$${d.balance ?? '0.00'}</dd>
        <dt>תקופת חיוב</dt><dd>${d.period.start ? `${time.fmt(d.period.start.slice(0, 10))} – ${time.fmt(d.period.end.slice(0, 10))}` : '—'}</dd>
        ${d.unpaidInvoices ? html`<dt>חשבוניות</dt><dd>${levelDot('bad', `${d.unpaidInvoices} לא שולמו`)}</dd>` : ''}
        ${d.blocked.reads || d.blocked.writes ? html`<dt>חסימה</dt><dd>${levelDot('bad', d.blocked.writes ? 'כתיבה חסומה' : 'קריאה חסומה')}</dd>` : ''}
        ${d.paymentFailing ? html`<dt>תשלום</dt><dd>${levelDot('bad', 'התשלום נכשל')}</dd>` : ''}</dl>
      ${meterRow('שורות שנקראו החודש', d.meters.rowsRead)}${meterRow('שורות שנכתבו החודש', d.meters.rowsWritten)}
      ${meterRow('אחסון', d.meters.storage, bytes)}${meterRow('מסדי נתונים', d.meters.databases)}`)}
    ${accountCard('אירוח (Vercel)', 'wrench', acc.vercel, (d) => html`
      <dl class="dl"><dt>תוכנית</dt><dd>${d.plan || '—'}${d.plan === 'hobby' ? html` <span class="muted small">(חינם, לשימוש לא מסחרי)</span>` : ''}</dd>
        <dt>מצב החשבון</dt><dd>${d.blocked ? levelDot('bad', `חסום${d.blockReason ? ` (${d.blockReason})` : ''}`) : levelDot('ok', d.status === 'active' ? 'פעיל' : d.status || 'פעיל')}</dd>
        <dt>שגיאות שרת החודש</dt><dd>${levelDot(d.errorRate > 5 ? 'bad' : d.errorRate > 1 ? 'warn' : 'ok', `${num(d.errors)} (${d.errorRate}%)`)}</dd></dl>
      ${meterRow(`בקשות מאז ${time.fmt(d.since)}`, d.meters.requests)}${meterRow('הפעלות שרת', d.meters.invocations)}
      ${meterRow('תעבורה יוצאת', d.meters.bandwidth, bytes)}${meterRow('זמן שרת (GB-hours)', d.meters.gbHours, (n) => Number(n).toFixed(2))}
      <p class="muted small">המגבלות לפי תוכנית Hobby (Vercel לא מחזירה אותן ב־API).</p>`)}
    <section class="card mon-card">
      <h3 class="section-title">${icon('mail')} מיילים</h3>
      ${meterRow('נמענים היום, בכל האתרים', mailMeter)}
      <dl class="dl"><dt>נכשלו היום</dt><dd>${levelDot(mailFailedToday ? 'warn' : 'ok', num(mailFailedToday))}</dd>
        <dt>ממתינים לשליחה חוזרת</dt><dd>${levelDot(outboxWaiting ? 'warn' : 'ok', num(outboxWaiting))}</dd>
        <dt>נכשלו סופית</dt><dd>${levelDot(outboxFailed ? 'warn' : 'ok', num(outboxFailed))}</dd></dl>
      <p class="muted small">כל האתרים שולחים מאותה תיבה; למשל Gmail מאפשר כ־${num(monitoring.mailDailyLimit())} נמענים ביום (MAIL_DAILY_LIMIT).</p>
    </section>
    <section class="card mon-card">
      <h3 class="section-title">${icon('clock')} משימות מתוזמנות</h3>
      <p>${levelDot(jobsLevel, jobsLevel === 'ok' ? 'רצות כל 10 דקות' : 'לא רצו לאחרונה בכל האתרים')}</p>
      ${jobsLevel === 'ok' ? '' : html`<p class="muted small">תזכורות והתראות יוצאות באיחור. בדקו ב־cron-job.org שהמשימה פעילה ושהכותרת Authorization שלה היא Bearer עם ה־CRON_SECRET של מרכז הניהול.</p>`}
      <dl class="dl">${online.map((x, i) => {
    const j = checks[i].find((k) => k.key === 'jobs');
    return html`<dt>${x.c.name}</dt><dd>${j ? levelDot(j.level, j.text === 'אף פעם' ? 'אף פעם' : j.text === '0 דק׳' ? 'עכשיו' : `לפני ${j.text}`) : '—'}</dd>`;
  })}</dl>
    </section>
  </div>
  <section class="card">
    <h3 class="section-title">${icon('list')} לפי אתר</h3>
    <table class="table mon-table">
      <thead><tr><th>אתר</th><th>זמן תגובה</th><th>בקשות ב־24 שעות</th><th>מסד נתונים</th><th>שורות</th><th>קבצים</th><th>שימוש ב־Turso החודש</th><th>בקשות החודש</th><th>מיילים היום</th><th>שגיאות</th><th>מפתח מסד</th></tr></thead>
      <tbody>${online.map((x, i) => {
    const m = x.d?.metrics;
    const ch = Object.fromEntries(checks[i].map((k) => [k.key, k]));
    const dbName = x.d?.storage?.host ? master.databaseName(x.c, x.d.storage.host) : x.c.turso_db;
    const tu = t && dbName ? t.perDb[dbName] : null;
    const reqs = v && x.c.vercel_project ? v.perProject[x.c.vercel_project] ?? 0 : null;
    if (!x.d) return html`<tr><td data-label="אתר"><b>${x.c.name}</b></td><td data-label="מצב" colspan="10">${levelDot('bad', x.st.error || 'לא עונה')}</td></tr>`;
    return html`<tr>
      <td data-label="אתר"><a href="/master/clients/${encodeURIComponent(x.c.slug)}"><b>${x.c.name}</b></a><br><span class="muted small">${versionLabel(x.d) || ''}</span></td>
      <td data-label="זמן תגובה">${levelDot(ch.response.level, ch.response.text)}${m ? html`<br><span class="muted small">שאילתה ${m.db.queryMs} ms</span>` : ''}</td>
      <td data-label="בקשות ב־24 שעות">${requestsCell(m?.requests)}</td>
      <td data-label="מסד נתונים">${m ? bytes(m.db.sizeBytes) : '—'}</td>
      <td data-label="שורות">${m ? html`${num(m.db.rows.users)} משתמשים<br><span class="muted small">${num(m.db.rows.bookings)} הזמנות · ${num(m.db.rows.audit)} פעולות · ${num(m.db.rows.sessions)} חיבורים</span>` : '—'}</td>
      <td data-label="קבצים">${m ? html`${num(m.files.count)}<br><span class="muted small">${bytes(m.files.bytes)}</span>` : '—'}</td>
      <td data-label="שימוש ב־Turso החודש">${tu ? html`${num(tu.rows_read)} נקראו<br><span class="muted small">${num(tu.rows_written)} נכתבו · ${bytes(tu.storage_bytes)}</span>` : '—'}</td>
      <td data-label="בקשות החודש">${reqs != null ? num(reqs) : '—'}</td>
      <td data-label="מיילים היום">${ch.mail ? levelDot(ch.mail.level, num(m.mail.today.recipients)) : '—'}${m?.mail?.failed ? html`<br><span class="muted small">${m.mail.failed} נכשלו</span>` : ''}</td>
      <td data-label="שגיאות">${errorsCell(x.c.slug, m?.errors)}</td>
      <td data-label="מפתח מסד">${ch.key ? levelDot(ch.key.level, ch.key.text) : '—'}</td>
    </tr>`;
  })}
      ${own ? html`<tr class="mon-own"><td data-label="אתר"><b>מרכז הניהול</b></td><td data-label="זמן תגובה">—</td><td data-label="בקשות ב־24 שעות">${requestsCell(own.requests)}</td><td data-label="מסד נתונים">${bytes(own.db.sizeBytes)}</td>
        <td data-label="שורות">${num(own.db.rows.users)} מנהלים</td><td data-label="קבצים">${num(own.files.count)}</td>
        <td data-label="שימוש ב־Turso החודש">${ownDb && t?.perDb[ownDb] ? html`${num(t.perDb[ownDb].rows_read)} נקראו` : '—'}</td>
        <td data-label="בקשות החודש">${v && process.env.VERCEL_PROJECT_ID ? num(Object.entries(v.perProject).find(([n]) => n.endsWith('master'))?.[1]) : '—'}</td><td data-label="מיילים היום">${num(own.mail.today.recipients)}</td>
        <td data-label="שגיאות">${errorsCell('console', own.errors)}</td><td data-label="מפתח מסד">—</td></tr>` : ''}
      </tbody>
    </table>
  </section>
  ${errorsCard(req, [...online.map((x) => ({ slug: x.c.slug, site: x.c.name, errors: x.d?.metrics?.errors })), { slug: 'console', site: 'מרכז הניהול', errors: own?.errors }])}
</section>`;
}


/** The database key's expiry (S-01): a warning a month before, and for a key that never expires. */
function keyExpiry(at) {
  if (!at) return html`${badge('pending', 'ללא תפוגה')} <span class="muted small">מפתח ישן שלא פג לעולם: מומלץ להחליף אותו (למטה) במפתח לשנה.</span>`;
  const days = Math.floor((new Date(at) - Date.now()) / 86400000);
  const date = time.fmt(at.slice(0, 10));
  if (days < 0) return html`${badge('rejected', 'פג תוקף')} ${date}: האתר לא יכול לפתוח את מסד הנתונים. החליפו את המפתח עכשיו.`;
  if (days <= 30) return html`${badge('pending', `פג בעוד ${days} ימים`)} ${date}. החליפו את המפתח לפני כן.`;
  return html`תקף עד ${date}`;
}

/** An upper bound from the request-time buckets (src/request-stats.js): "עד 250 ms", or "מעל 5 ש׳" for the last. */
const msBound = (v) => (v == null ? 'מעל 5 ש׳' : `עד ${v} ms`);

/**
 * The site's own request times in the last 24 hours: the 95th percentile, then the median, the database's share of the
 * time and how many requests. The numbers that decide whether the database driver is worth replacing.
 */
function requestsCell(r) {
  if (!r) return '—';
  return html`<span title="95% מהבקשות הסתיימו תוך">95%: ${msBound(r.p95)}</span>
    <br><span class="muted small">חציון ${msBound(r.p50)} · מסד הנתונים ${r.dbShare}% מהזמן · ${num(r.requests)} בקשות</span>`;
}

/** Short version label, and whether it differs from the console's own code. */
function versionLabel(data) {
  const mine = (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7);
  const theirs = data?.version?.commit;
  if (!theirs) return '';
  return html`<code>${theirs}</code>${mine && theirs !== mine ? html` ${badge('pending', 'גרסה שונה')}` : ''}`;
}

function setupNotice() {
  const p = master.providers();
  if (p.turso && p.vercel && master.clientRepo()) return '';
  return html`<div class="flash flash-warning">${icon('alert', 18)} כדי ליצור אתרים חדשים מכאן חסרים חיבורים ל־Turso / Vercel.
    <a href="/master/settings">להגדרת החיבורים</a></div>`;
}


module.exports = {
  fullName, LOGO_TYPES, LOGO_MAX_BYTES, VERCEL_TOKENS_URL, isMainAdmin, ROLE_LABEL, isNew, loginButton, waitingCount, waitingBox,
  stateBadge, dot, statusData, LEVEL, levelDot, num, bytes, meterRow, accountCard, siteErrors, errorsCard, errorsCell,
  alertsCard, monitoringSection, keyExpiry, msBound, requestsCell, versionLabel, setupNotice,
};
