'use strict';
// Console: its own admins (a dedicated console only).
const { db, audit } = require('../../db');
const auth = require('../../auth');
const { passwordProblem } = require('../../passwords');
const mail = require('../../mail');
const time = require('../../time');
const config = require('../../config');
const passkeys = require('../../passkeys');
const { html, postForm, field, badge, icon, pageHead, passOnLink, newPasswordPage: passwordPage } = require('../../views/html');
const { validEmail } = require('../public');
const { mainAdminEmail } = require('../../bootstrap');
const { fullName, isMainAdmin } = require('./views');

module.exports = ({ app, requireAdmin, requireRecentAuth, dedicatedOnly, requireMain }) => {
  // ---------- The console's own admins ----------
  /** The console admins page; `notice` (optional) is shown above the list, e.g. a password link to pass on. */
  function adminsPage(req, notice = '') {
    const admins = db.prepare("SELECT * FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id").all();
    const main = mainAdminEmail();
    return html`
<div class="narrow">
  ${pageHead('מנהלי מרכז הניהול', { iconName: 'shield', sub: 'מי שמנהל את כל הלקוחות. מנהלי כל לקוח מנוהלים בדף הלקוח.' })}
  ${notice}
  <section class="card">
    <ul class="plain">${admins.map((a) => html`<li><b>${fullName(a)}</b> <span class="muted" dir="ltr">${a.email}</span>
      ${a.email === main ? badge('admin', 'מנהל/ת ראשי/ת (ADMIN_EMAIL)') : ''}
      ${!a.password_hash && !a.google_sub ? badge('pending', 'ללא סיסמה') : ''}
      ${!passkeys.enabled() ? '' : passkeys.has(a.id) ? badge('active', 'מפתח גישה') : badge('pending', 'בלי מפתח גישה')}
      ${a.id === req.user.id ? badge('active', 'את/ה') : ''}
      <div class="kv-inline">
        ${isMainAdmin(req.user) ? html`<a class="btn btn-light btn-sm" href="/master/admins/${a.id}/password">${icon('lock', 16)} סיסמה חדשה</a>` : ''}
        ${isMainAdmin(req.user) && a.id !== req.user.id && passkeys.has(a.id) ? postForm(req, `/master/admins/${a.id}/passkeys/remove`,
    html`<button class="btn btn-light btn-sm" data-confirm="להסיר את מפתחות הגישה של ${a.email}? (למשל אחרי שאיבד/ה את המכשיר)">הסרת מפתחות הגישה</button>`, 'class="inline"') : ''}
        ${a.id === req.user.id || a.email === main ? '' : postForm(req, `/master/admins/${a.id}/remove`,
    html`<button class="btn btn-light btn-sm" data-confirm="להסיר את ${a.email} ממנהלי המרכז?">הסרה</button>`, 'class="inline"')}
      </div></li>`)}</ul>
    ${main ? html`<p class="muted small">המנהל/ת הראשי/ת נקבע/ת במשתנה <code>ADMIN_EMAIL</code> של הפרויקט ב־Vercel, ותמיד נשאר/ת מנהל/ת.
      ${!config.smtp ? '' : 'בלי סיסמה אפשר להתחבר עם קוד חד־פעמי שנשלח למייל, או לבחור סיסמה ב"שכחתי סיסמה".'}</p>` : ''}
  </section>
  ${postForm(req, '/master/admins', html`
    <h2 class="section-title">${icon('userplus')} הוספת מנהל/ת למרכז</h2>
    ${field('דואר אלקטרוני', html`<input type="email" name="email" dir="ltr" required>`)}
    <div class="grid2">
      ${field('שם פרטי', html`<input name="first_name" maxlength="60" required>`)}
      ${field('שם משפחה', html`<input name="last_name" maxlength="60">`)}
    </div>
    <button class="btn btn-primary">הוספה ושליחת הזמנה</button>
    <p class="muted small">מנהל/ת המרכז יכול/ה לראות ולנהל את כל הלקוחות, מחיקת לקוח, החלפת מפתח מסד נתונים וסיסמאות: רק המנהל/ת הראשי/ת.</p>`, 'class="card"')}
</div>`;
  }

  app.get('/master/admins', requireAdmin, dedicatedOnly, (req, res) => res.page('מנהלי המרכז', adminsPage(req)));

  app.post('/master/admins', requireAdmin, dedicatedOnly, requireRecentAuth, async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const first = String(req.body.first_name || '').trim().slice(0, 60);
    const last = String(req.body.last_name || '').trim().slice(0, 60);
    if (!validEmail(email) || !first) {
      res.flash('error', 'יש למלא שם פרטי וכתובת דואר אלקטרוני תקינה');
      return res.redirect(303, '/master/admins');
    }
    let u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const now = time.stamp();
    if (u) {
      // An unproven password on this address may not be the owner's: it goes before the account gets console rights.
      if (u.role !== 'admin' || u.status !== 'active') auth.distrustUnverified(u);
      db.prepare("UPDATE users SET role = 'admin', status = 'active', updated_at = ? WHERE id = ?").run(now, u.id);
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
    } else {
      const id = db.prepare(`INSERT INTO users (first_name, last_name, id_number, phone, email, role, status, created_at, updated_at)
        VALUES (?, ?, ?, '', ?, 'admin', 'active', ?, ?)`).run(first, last, `master-${require('node:crypto').randomUUID()}`, email, now, now).lastInsertRowid;
      u = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id));
    }
    audit(req.user.id, 'master.admin_add', 'user', u.id, email);
    if (u.password_hash || u.google_sub) {
      res.flash('success', `${email} הוא/היא עכשיו מנהל/ת המרכז`);
      return res.redirect(303, '/master/admins');
    }
    const token = auth.createPasswordReset(u.id, auth.INVITE_TTL_MS);
    const sent = await mail.invitation(u, token, fullName(req.user)) && Boolean(config.smtp);
    if (sent) {
      auth.markResetDelivered(token);
      res.flash('success', `נשלח אל ${email} מייל עם קישור לבחירת סיסמה.`);
      return res.redirect(303, '/master/admins');
    }
    // No e-mail reached them: the link to pass on is shown on this page only, never put in a cookie (as a message
    // carried to the next page would be) or kept by the browser's cache.
    const link = `${config.baseUrl}/password/reset?token=${encodeURIComponent(token)}`;
    res.set('Cache-Control', 'no-store').page('מנהלי המרכז', adminsPage(req, passOnLink(`${email} נוסף/ה, אבל `
      + `${config.smtp ? 'שליחת המייל נכשלה' : 'לא הוגדר שרת דואר'}. העבירו את הקישור לבחירת סיסמה (תקף ל־7 ימים, מוצג רק כאן):`, link)));
  });

  // After a lost device: the main admin removes another console admin's passkeys (they then add a new one).
  app.post('/master/admins/:id/passkeys/remove', requireAdmin, dedicatedOnly, requireMain, requireRecentAuth, (req, res) => {
    const a = consoleAdmin(req.params.id);
    if (!a || a.id === req.user.id) return res.redirect(303, '/master/admins');
    const n = passkeys.removeAll(a.id, req.user.id);
    audit(req.user.id, 'master.admin_passkeys_remove', 'user', a.id, `${n}`);
    res.flash('success', `הוסרו ${n} מפתחות הגישה של ${a.email}. בכניסה הבאה יתבקש/תתבקש להוסיף מפתח חדש.`);
    res.redirect(303, '/master/admins');
  });

  app.post('/master/admins/:id/remove', requireAdmin, dedicatedOnly, requireRecentAuth, (req, res) => {
    const id = Number(req.params.id);
    const others = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active' AND id != ?").get(id).n;
    if (id === req.user.id || !others) {
      res.flash('error', 'אי אפשר להסיר את עצמך');
      return res.redirect(303, '/master/admins');
    }
    if (db.prepare('SELECT email FROM users WHERE id = ?').get(id)?.email === mainAdminEmail()) {
      res.flash('error', 'המנהל/ת הראשי/ת נקבע/ת ב־ADMIN_EMAIL ואי אפשר להסיר אותו/ה מכאן');
      return res.redirect(303, '/master/admins');
    }
    db.prepare("UPDATE users SET role = 'user', status = 'blocked', updated_at = ? WHERE id = ? AND role = 'admin'").run(time.stamp(), id);
    auth.destroyAllSessions(id);
    audit(req.user.id, 'master.admin_remove', 'user', id);
    res.flash('success', 'המנהל/ת הוסר/ה');
    res.redirect(303, '/master/admins');
  });

  // A console admin's password, set by the main admin (also their own, e.g. when they signed in with a code).
  const consoleAdmin = (id) => {
    const a = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'admin'").get(Number(id));
    return a && { id: a.id, firstName: a.first_name, lastName: a.last_name, email: a.email, raw: a };
  };
  const consolePasswordPage = (req, res, a, error) => res.status(error ? 400 : 200).page('סיסמה חדשה', passwordPage(req, {
    action: `/master/admins/${a.id}/password`, user: a, where: 'במרכז הניהול', back: '/master/admins', mailOn: Boolean(config.smtp), error,
  }));

  app.get('/master/admins/:id/password', requireAdmin, dedicatedOnly, requireMain, (req, res) => {
    const a = consoleAdmin(req.params.id);
    if (!a) return res.redirect('/master/admins');
    consolePasswordPage(req, res, a);
  });

  app.post('/master/admins/:id/password', requireAdmin, dedicatedOnly, requireMain, requireRecentAuth, async (req, res) => {
    const a = consoleAdmin(req.params.id);
    if (!a) return res.redirect(303, '/master/admins');
    const password = String(req.body.password || '');
    const problem = passwordProblem(password, a);
    if (problem) return consolePasswordPage(req, res, a, problem);
    // Off the main thread (~35 ms of CPU): other requests on the instance don't wait.
    const passwordHash = await auth.hashPasswordAsync(password);
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(passwordHash, time.stamp(), a.id);
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(a.id);
    // Everyone signed in with this account is signed out, except the person doing it on their own account.
    if (a.id === req.user.id) db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(a.id, req.session.token_hash);
    else auth.destroyAllSessions(a.id);
    audit(req.user.id, 'master.admin_password', 'user', a.id, a.email);
    const emailed = req.body.notify === '1' && a.id !== req.user.id ? Boolean(await mail.passwordSetByAdmin(a.raw)) && Boolean(config.smtp) : false;
    res.flash('success', a.id === req.user.id ? 'הסיסמה שלך עודכנה.'
      : `נקבעה סיסמה חדשה ל־${a.email}${emailed ? ', ונשלח מייל שהסיסמה הוחלפה' : ''}. העבירו לו/ה את הסיסמה החדשה.`);
    res.redirect(303, '/master/admins');
  });

};
