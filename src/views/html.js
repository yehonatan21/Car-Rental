'use strict';
// Tagged-template HTML with automatic escaping. Interpolated values are escaped unless wrapped in raw(),
// arrays are joined, and null/undefined/false render as nothing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../config');
const { brand, paletteCss } = require('../brand');

// Addresses of public/ files carry a hash of their content (/static/style.css?v=…): browsers keep these files for an
// hour, and without it a new version of the site could run with the previous style and script for that long.
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const assetHashes = new Map();
function asset(name) {
  let v = assetHashes.get(name);
  if (v === undefined) {
    try { v = crypto.createHash('sha1').update(fs.readFileSync(path.join(PUBLIC_DIR, name))).digest('hex').slice(0, 10); } catch { v = ''; }
    // In development the files change while the server runs: hash them again each time.
    if (config.production || config.onVercel) assetHashes.set(name, v);
  }
  return `/static/${name}${v ? `?v=${v}` : ''}`;
}

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(String(s));

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function render(v) {
  if (v == null || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return escape(v);
}

function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new Raw(out);
}

/** Tiny Markdown subset for the policy page: #/##/### headings, lists, > quotes, **bold**, paragraphs. */
function markdown(src, { top = 2 } = {}) {
  const inline = (t) => escape(t).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  const out = [];
  let list = null, para = [];
  const flush = () => {
    if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; }
    if (list) { out.push(`<ul>${list.map((li) => `<li>${inline(li)}</li>`).join('')}</ul>`); list = null; }
  };
  for (const line of String(src).split(/\r?\n/)) {
    const t = line.trim();
    let m;
    if (!t) flush();
    else if ((m = t.match(/^(#{1,3})\s+(.*)$/))) { flush(); const n = m[1].length + top - 1; out.push(`<h${n}>${inline(m[2])}</h${n}>`); }
    else if ((m = t.match(/^[-*]\s+(.*)$/))) { if (para.length) flush(); (list ||= []).push(m[1]); }
    else if ((m = t.match(/^>\s?(.*)$/))) { flush(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); }
    else { if (list) flush(); para.push(t); }
  }
  flush();
  return raw(out.join('\n'));
}

const USER_STATUS = {
  pending: 'ממתין לאישור',
  active: 'פעיל',
  license_update: 'ממתין לעדכון רישיון',
  blocked: 'חסום',
  rejected: 'נדחה',
};

const VEHICLE_STATUS = { available: 'זמין', service: 'בטיפול', disabled: 'מושבת' };

const badge = (kind, label) => html`<span class="badge badge-${kind}">${label}</span>`;

// Inline stroke icons (24-px grid, drawn with currentColor). Decorative: aria-hidden.
const ICON_PATHS = {
  car: '<path d="M5 17h14v-5l-2-5H7l-2 5v5z"/><path d="M5 12h14"/><circle cx="8" cy="17" r="2"/><circle cx="16" cy="17" r="2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c2 .7 3.5 2.4 3.5 5.2"/>',
  dashboard: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z"/>',
  logout: '<path d="M15 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3"/><path d="M10 8l-4 4 4 4M6 12h10"/>',
  login: '<path d="M9 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h3"/><path d="M14 8l4 4-4 4M18 12H8"/>',
  userplus: '<circle cx="10" cy="8" r="4"/><path d="M3 21c0-4 3.5-6 7-6 1.5 0 3 .4 4.2 1"/><path d="M19 15v6M16 18h6"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  shield: '<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.5"/>',
  id: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="11" r="2.2"/><path d="M5.5 16c.6-1.6 2-2.4 3.5-2.4s2.9.8 3.5 2.4M14.5 10h4M14.5 13.5h3"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  wrench: '<path d="M14.5 6.5a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3z"/><path d="M14.5 6.5l3-3a4 4 0 0 0-5 5"/>',
  arrow: '<path d="M15 6l-6 6 6 6"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
};
const icon = (name, size = 20) => raw(`<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`);

/** Navigation: [href, label, icon]; the first ones also form the phone tab bar. */
function navLinks(user) {
  if (config.master) {
    // The master console: clients, not bookings.
    if (!user) return [['/login', 'התחברות', 'login']];
    return [['/master', 'לקוחות', 'dashboard'], ['/master/metrics', 'ניטור', 'chart'], ['/master/clients/new', 'לקוח חדש', 'plus'], ['/master/admins', 'מנהלי המרכז', 'shield'],
      ['/master/settings', 'הגדרות', 'settings']];
  }
  if (!user) return [['/login', 'התחברות', 'login'], ['/register', 'הרשמה', 'userplus'], ['/policy', 'נהלים', 'file']];
  if (user.role === 'admin') {
    return [['/admin', 'לוח בקרה', 'dashboard'], ['/admin/bookings', 'הזמנות', 'list'], ['/calendar', 'יומן', 'calendar'],
      ['/admin/users', 'משתמשים', 'users'], ['/admin/vehicle', 'רכב', 'car'], ['/admin/settings', 'הגדרות', 'settings'],
      // The console inside this site (MASTER_CONSOLE): for the main admin only.
      ...(config.masterConsole && user.email === require('../bootstrap').mainAdminEmail() ? [['/master', 'מרכז ניהול', 'shield']] : []),
      ['/me', 'אזור אישי', 'user']];
  }
  return [['/calendar', 'יומן הרכב', 'calendar'], ['/bookings/new', 'הזמנה חדשה', 'plus'], ['/me/bookings', 'ההזמנות שלי', 'list'],
    ['/me', 'אזור אישי', 'user'], ['/policy', 'נהלים', 'file']];
}

/** Is this nav link the current section? (exact page, or a sub-page of an admin section) */
function isCurrent(req, href) {
  if (req.path === href) return true;
  if (href === '/master') return config.master ? /^\/master\/clients\/(?!new$)/.test(req.path) : req.path.startsWith('/master/');
  return href !== '/admin' && href.startsWith('/admin/') && req.path.startsWith(href + '/');
}

/** The page around `body`. bare: no navigation (a notice shown instead of the whole site). */
function layout(req, title, body, { bare = false } = {}) {
  const user = bare ? null : req.user;
  const links = bare ? [] : navLinks(user);
  const flash = req.flash;
  // Managers see how many booking requests wait, on "הזמנות" (bookings) in the menu and the phone tab bar.
  const waiting = user?.role === 'admin' && !config.master
    ? require('../db').db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status = 'pending' AND end_at > ?").get(require('../time').now()).n : 0;
  const count = (href) => (href === '/admin/bookings' && waiting ? html`<span class="nav-badge" aria-label="${waiting} ממתינות לאישור">${waiting > 99 ? '99+' : waiting}</span>` : '');
  const link = ([href, label, ic]) => html`<a href="${href}" ${isCurrent(req, href) ? raw('aria-current="page"') : ''}>${icon(ic)}<span>${label}</span>${count(href)}</a>`;
  const logout = user ? html`<form method="post" action="/logout">${csrfField(req)}<button class="linklike">${icon('logout')}<span>יציאה</span></button></form>` : '';
  const tabs = links.slice(0, 4);
  const b = brand();
  const rest = links.slice(4);
  return html`<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${b.color}">
${b.logoFile ? html`<link rel="icon" href="/brand/logo?v=${b.logoFile}">` : html`<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">`}
<link rel="apple-touch-icon" href="${b.logoFile ? `/brand/logo?v=${b.logoFile}` : `/icons/maskable-180.png?v=${b.color.replace('#', '')}`}">
${raw(require('../routes/pwa').headTags())}
<title>${title} · ${b.name}</title>
<link rel="preload" href="/static/fonts/rubik-hebrew-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset('style.css')}">
${b.customColor ? html`<style>${raw(paletteCss(b.color))}</style>` : ''}
</head>
<body class="${user ? 'signed-in' : 'signed-out'}">
<a class="skip" href="#main">דילוג לתוכן</a>
<header class="topbar">
  <a class="brand" href="/">${b.logoFile ? html`<img class="brand-logo" src="/brand/logo?v=${b.logoFile}" alt="">`
    : html`<span class="brand-mark">${icon('car', 22)}</span>`}<span>${b.name}</span></a>
  <nav class="nav-desktop" aria-label="ניווט ראשי">
    ${links.map(link)}
  </nav>
  ${user ? html`<div class="user-chip" title="${user.email}"><span class="avatar" aria-hidden="true">${(user.first_name || '?').slice(0, 1)}</span>
    <span class="who"><b>${user.first_name} ${user.last_name}</b><small>${config.master ? 'מרכז הניהול' : user.role === 'admin' ? 'מנהל/ת' : 'משתמש/ת'}</small></span></div>` : ''}
  <div class="desktop-logout">${logout}</div>
  ${bare ? '' : html`<details class="menu">
    <summary aria-label="תפריט">${icon('more', 24)}</summary>
    <nav aria-label="תפריט נוסף">${(user ? rest : links).map(link)}${logout}</nav>
  </details>`}
</header>
${config.ephemeral ? html`<div class="demo-banner" role="note">סביבת הדגמה: הנתונים (משתמשים, הזמנות וקבצים) זמניים ונמחקים מעת לעת.</div>` : ''}
<main class="container" id="main">
  ${flash ? html`<div class="flash flash-${flash.type}" role="status">${flash.text}</div>` : ''}
  ${user?.role === 'admin' && user.admin_level === 'viewer' && req.path.startsWith('/admin') ? html`<div class="flash flash-warning small" role="note">יש לך הרשאת צפייה בלבד: אפשר לראות הכול, אבל לא לשנות.</div>` : ''}
  ${body}
</main>
<footer class="page-footer"><a href="/accessibility">הצהרת נגישות</a>${config.master ? '' : html` · <a href="/policy">נהלי השאלת הרכב</a> · <a href="/privacy">מדיניות פרטיות</a>`}</footer>
${user ? html`<nav class="tabbar" aria-label="ניווט מהיר">${tabs.map(link)}</nav>` : ''}
<script src="${asset('app.js')}" defer></script>
${config.vercelAnalytics ? raw('<script defer src="/_vercel/insights/script.js"></script>') : ''}
</body>
</html>`.toString();
}

/**
 * A list's filters in a box that phones can fold away (app.js folds it on narrow screens when no filter is on), so
 * the list itself comes first. `active`: how many filters are on, shown on the box's title.
 */
const filterBox = (active, form) => html`<details class="filter-box" open ${active ? raw('data-active') : ''}>
  <summary>${icon('search', 18)} סינון וחיפוש${active ? html` <span class="nav-badge">${active}</span>` : ''}</summary>
  ${form}
</details>`;

/** Page title row: heading, optional subtitle and actions. */
const pageHead = (title, { sub, actions, iconName } = {}) => html`
<div class="page-head">
  <div class="page-title">${iconName ? html`<span class="title-icon">${icon(iconName, 22)}</span>` : ''}<div><h1>${title}</h1>${sub ? html`<p class="muted">${sub}</p>` : ''}</div></div>
  ${actions ? html`<div class="page-actions">${actions}</div>` : ''}
</div>`;

/**
 * Tabs for the sections of one page: items are [id, label, icon]. The server shows the panel of ?tab=… (the first one
 * otherwise), so the tabs work with no JavaScript at all; app.js only switches between them without reloading, and
 * opens the right one for an old "#section" address. Panels: tabPanel(id, active, content).
 */
const activeTab = (req, items) => (items.some(([id]) => id === req.query.tab) ? req.query.tab : items[0][0]);
const pageTabs = (items, label, active) => html`<nav class="page-tabs" role="tablist" aria-label="${label}" data-tabs>${items.map(([id, text, ic]) =>
  html`<a href="?tab=${id}" role="tab" data-tab="${id}" aria-controls="${id}" aria-selected="${String(id === active)}" tabindex="${id === active ? 0 : -1}">${ic ? icon(ic, 18) : ''}<span>${text}</span></a>`)}</nav>`;
const tabPanel = (id, active, content) => html`<div class="tab-panel" id="${id}" role="tabpanel" ${id === active ? '' : raw('hidden')}>${content}</div>`;

/**
 * "Set a new password" for someone else: a client site's manager on a user's card, and the console's main admin.
 * user: { firstName, lastName, email }. The password is shown (so it can be passed on); "suggest" fills a strong one.
 */
function newPasswordPage(req, { action, user, where, back, mailOn, error }) {
  return html`
<div class="narrow">
  <p><a class="back" href="${back}">${icon('arrow', 16)} חזרה</a></p>
  ${pageHead('סיסמה חדשה', { iconName: 'lock', sub: html`עבור <b>${user.firstName} ${user.lastName}</b> (<span dir="ltr">${user.email}</span>)${where ? html` ${where}` : ''}` })}
  ${error ? html`<div class="flash flash-error" role="alert">${error}</div>` : ''}
  ${postForm(req, action, html`
    ${field('הסיסמה החדשה', html`<span class="password-row"><input type="text" name="password" minlength="8" maxlength="200" required dir="ltr"
      autocomplete="off" spellcheck="false" autocapitalize="off" data-password-target>
      <button type="button" class="btn btn-light btn-sm" data-generate-password>הצעת סיסמה</button></span>`,
    'לפחות 8 תווים, לא סיסמה נפוצה. הסיסמה מוצגת כדי שתוכלו להעביר אותה.')}
    <label class="check"><input type="checkbox" name="notify" value="1" ${mailOn ? 'checked' : raw('disabled')}>
      <span>שליחת מייל שהסיסמה הוחלפה (הסיסמה עצמה לא נשלחת)${mailOn ? '' : ' – אין שליחת מיילים באתר הזה'}</span></label>
    <p class="muted small">${icon('alert', 16)} כל החיבורים הפעילים של ${user.firstName || 'המשתמש/ת'} ינותקו, וקישורי איפוס שנשלחו קודם יבוטלו.
      את הסיסמה החדשה מעבירים בעצמכם.</p>
    <button class="btn btn-primary btn-block">${icon('lock')} הגדרת הסיסמה</button>`, 'class="card"')}
</div>`;
}

const csrfField = (req) => req.session ? html`<input type="hidden" name="_csrf" value="${req.session.csrf}">` : '';

/** A POST form with the CSRF token already included. */
const postForm = (req, action, inner, attrs = '') =>
  html`<form method="post" action="${action}" ${raw(attrs)}>${csrfField(req)}${inner}</form>`;

/** Inline single-button POST form, optionally asking for confirmation. */
const actionButton = (req, action, label, { cls = '', confirm, note } = {}) => postForm(req, action, html`
  ${note ? html`<input name="note" maxlength="1000" placeholder="הערה (אופציונלי)" class="inline-note">` : ''}
  <button class="btn ${cls}" ${confirm ? html`data-confirm="${confirm}"` : ''}>${label}</button>`, 'class="inline"');

/**
 * Approve / reject buttons for a pending booking request, usable from any admin page (dashboard, lists, calendar):
 * `back` is where to return afterwards (a local path). With `note`, the rejection can carry a reason.
 */
const decisionButtons = (req, b, back, { note = false, size = 'btn-sm' } = {}) => html`<div class="decision">
  ${postForm(req, `/admin/bookings/${b.id}/approve`, html`<input type="hidden" name="back" value="${back}">
    <button class="btn btn-primary ${size}">${icon('check', 16)} אישור</button>`, 'class="inline"')}
  ${postForm(req, `/admin/bookings/${b.id}/reject`, html`<input type="hidden" name="back" value="${back}">
    ${note ? html`<input name="note" placeholder="סיבת הדחייה (אופציונלי)" class="inline-note" maxlength="500">` : ''}
    <button class="btn btn-light btn-danger-text ${size}" data-confirm="לדחות את הבקשה? המשתמש/ת יקבל/תקבל הודעה.">${icon('x', 16)} דחייה</button>`, 'class="inline"')}
</div>`;

/** A form error about particular fields, by their name attribute: fieldError(['first_name', 'last_name'], 'יש למלא…'). */
const fieldError = (fields, text) => ({ fields: [].concat(fields), text });

/**
 * The errors at the top of a form: an alert that app.js focuses, so screen readers read it. An error made with
 * fieldError() names its fields: app.js marks them aria-invalid and points them (aria-describedby) at the message.
 * Takes a list, or one error (a string or a fieldError).
 */
function errorSummary(errors) {
  const list = [].concat(errors || []).filter(Boolean);
  if (!list.length) return '';
  const item = (e, i) => (e && e.fields ? html`<li id="form-error-${i}" data-fields="${e.fields.join(' ')}">${e.text}</li>` : html`<li>${e}</li>`);
  return html`<div class="flash flash-error" role="alert" tabindex="-1" data-error-summary>${list.length === 1
    ? html`<ul class="plain">${item(list[0], 0)}</ul>` : html`<ul>${list.map(item)}</ul>`}</div>`;
}

/** Page n of a list, from ?page= and the total: { page, pages, limit, offset, total }. */
function pageOf(req, total, limit = 50) {
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  return { page, pages, limit, offset: (page - 1) * limit, total };
}

/** "הקודם · עמוד 2 מתוך 5 · הבא", keeping the list's other filters in the links. */
function pager(req, p) {
  if (p.pages <= 1) return '';
  const link = (n) => {
    const q = new URLSearchParams(Object.entries(req.query).filter(([, v]) => typeof v === 'string'));
    q.set('page', String(n));
    return `?${q}`;
  };
  return html`<nav class="pager" aria-label="עמודי הרשימה">
  ${p.page > 1 ? html`<a class="btn btn-light btn-sm" href="${link(p.page - 1)}" rel="prev">הקודם</a>` : ''}
  <span>עמוד ${p.page} מתוך ${p.pages} · ${p.total} רשומות</span>
  ${p.page < p.pages ? html`<a class="btn btn-light btn-sm" href="${link(p.page + 1)}" rel="next">הבא</a>` : ''}
</nav>`;
}

function field(label, input, hint) {
  return html`<label class="field"><span>${label}</span>${input}${hint ? html`<small>${hint}</small>` : ''}</label>`;
}

const uploadLimitLabel = () => `${Math.round(config.uploadMaxBytes / 1048576)}MB`;

/**
 * A photo/PDF file input. data-max-bytes lets app.js shrink large photos in the browser and refuse files that are
 * still too big, so they are not cut off by the hosting platform's request size limit with a bare error page.
 */
const fileInput = (name, { required = true } = {}) =>
  html`<input type="file" name="${name}" accept="image/*,application/pdf" data-max-bytes="${config.uploadMaxBytes}" ${required ? raw('required') : ''}>`;
const licenseInput = (opts) => fileInput('license', opts);

/**
 * A password link to pass on by hand (no e-mail reached the person), with the message saying why. It goes in the page
 * itself, never in the message carried to the next page (a cookie); the page sending it must not be cached.
 */
const passOnLink = (text, link) => html`<div class="flash flash-warning" role="status">${text}
  <code dir="ltr" class="select-all">${link}</code></div>`;

module.exports = {
  filterBox, passOnLink,
  html, raw, escape, markdown, layout, csrfField, postForm, actionButton, decisionButtons, field, fieldError, errorSummary, pageOf, pager, badge, icon, pageHead, pageTabs, tabPanel, activeTab, asset, newPasswordPage, USER_STATUS, VEHICLE_STATUS,
  licenseInput, fileInput, uploadLimitLabel,
};
