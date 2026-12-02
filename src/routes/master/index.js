'use strict';
// The master console (APP_MODE=master): one place to create and manage every client's site. Each client keeps its
// own deployment, database and managers; from here the console's admins see all of them, create new ones, sign in to
// any of them as a manager, invite each client's managers, change names and colours, suspend, rebuild and delete.
// One file per area (release plan R5.3); the guards every area uses are made here.
const config = require('../../config');
const master = require('../../master');
const passkeys = require('../../passkeys');
const { html } = require('../../views/html');
const { mainAdminEmail } = require('../../bootstrap');
const { isMainAdmin } = require('./views');

const areas = ['clients', 'client', 'admins', 'settings'].map((name) => require(`./${name}`));

module.exports = ({ app, requireAdmin: requireSiteAdmin, requireRecentAuth, logoUpload }) => {
  // "Sign in as manager" is a form post that ends on the client's site (its one-time sign-in link). Browsers apply the
  // page's CSP form-action to where a form's redirects lead too, so the console's pages allow its own clients' sites.
  app.use('/master', (req, res, next) => {
    const csp = res.get('Content-Security-Policy');
    if (csp) {
      const origins = [...new Set(master.list().map((c) => { try { return new URL(c.url).origin; } catch { return null; } }).filter(Boolean))];
      if (origins.length) res.set('Content-Security-Policy', csp.replace("form-action 'self'", `form-action 'self' ${origins.join(' ')}`));
    }
    next();
  });
  // Inside a regular site (MASTER_CONSOLE=true) the console belongs to the site's main admin (ADMIN_EMAIL) alone; the
  // site's other managers run only their own site. A dedicated console (APP_MODE=master) is for all its admins.
  const onlyMainAdmin = (req, res, next) => {
    const main = mainAdminEmail();
    if (main && req.user.email === main) return next();
    res.status(403).page('אין הרשאה', html`<div class="narrow"><section class="card"><h1>אין הרשאה לעמוד זה</h1>
      <p>מרכז הניהול זמין רק למנהל/ת הראשי/ת של האתר.</p></section></div>`);
  };
  // The console requires a passkey of its admins (src/passkeys.js, CONSOLE_PASSKEY): without one they are sent to add
  // it first. Their password and e-mailed code alone never open the console.
  const passkeyFirst = (req, res, next) => {
    if (!passkeys.consoleRequires() || passkeys.has(req.user.id)) return next();
    res.flash('warning', 'מרכז הניהול דורש מפתח גישה. הוסיפו מפתח גישה למכשיר שלכם, ואז המשיכו.');
    res.redirect(req.method === 'GET' ? 302 : 303, '/me/security#passkeys');
  };
  const requireAdmin = config.master ? [requireSiteAdmin, passkeyFirst] : [requireSiteAdmin, onlyMainAdmin, passkeyFirst];
  // The console's own admins exist only in a dedicated console; inside a site its managers are managed as usual.
  const dedicatedOnly = (req, res, next) => (config.master ? next() : res.redirect(req.method === 'GET' ? 302 : 303, '/admin/users?role=admin'));
  const backTo = (c, hash = '') => `/master/clients/${encodeURIComponent(c.slug)}${hash}`;
  /** Loads the client of :slug, or goes back to the list. */
  const withClient = (fn) => async (req, res) => {
    const c = master.get(req.params.slug);
    if (!c) {
      res.flash('error', 'הלקוח לא נמצא');
      return res.redirect(req.method === 'GET' ? 302 : 303, '/master');
    }
    return fn(req, res, c);
  };
  /** A console action on a client: errors from the site or the hosting services become a message on its page. */
  // Sensitive actions on a client: confirming identity first (requireRecentAuth); deleting a client, replacing its
  // database key and setting its users' passwords also only by the console's main admin.
  const mainOnly = (req, res, next) => requireMain(req, res, next); // (requireMain is defined further down)
  const SENSITIVE_CLIENT = {
    managers: [requireRecentAuth], 'users/:id/password': [mainOnly, requireRecentAuth],
    'rotate-db-key': [mainOnly, requireRecentAuth], delete: [mainOnly, requireRecentAuth],
    // Sends the Google app's secret to the site and changes which sites the main site passes sign-ins on to.
    'share-google': [requireRecentAuth],
  };
  const clientAction = (name, fn, ...middleware) => app.post(`/master/clients/:slug/${name}`, requireAdmin, ...(SENSITIVE_CLIENT[name] || []), ...middleware, withClient(async (req, res, c) => {
    try {
      await fn(req, res, c);
    } catch (err) {
      // Mistakes in the code itself still go to the error page; anything else is a message to the admin.
      if (err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError) throw err;
      console.warn(`[master] ${name} for ${c.slug} failed:`, err.message);
      res.flash('error', err.message);
      res.redirect(303, backTo(c));
    }
  }));
  const requireMain = (req, res, next) => (isMainAdmin(req.user) ? next()
    : res.status(403).page('אין הרשאה', html`<div class="narrow"><section class="card"><h1>רק המנהל/ת הראשי/ת</h1>
      <p>הפעולה הזו (מחיקת לקוח, החלפת מפתח מסד נתונים, סיסמה למשתמשים אחרים) שמורה למנהל/ת הראשי/ת של מרכז הניהול (<span dir="ltr">${mainAdminEmail()}</span>).</p></section></div>`));

  for (const register of areas) {
    register({ app, requireAdmin, requireRecentAuth, logoUpload, dedicatedOnly, backTo, withClient, clientAction, requireMain });
  }
};
