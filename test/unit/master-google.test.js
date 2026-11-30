'use strict';
// The console's shared Google sign-in for client sites (src/master.js): the site gets the console's Google app, and the
// main site, whose callback address Google knows, is told to pass sign-ins on to it (its GOOGLE_RELAY_ALLOWED) and
// rebuilt. Vercel's API is a stand-in that records every change.
process.env.APP_MODE = 'master';
require('../helpers');
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../../src/config');
const master = require('../../src/master');
const provision = require('../../src/provision');

const MAIN = 'https://main.example.org';
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });

/** A stand-in Vercel: the main site's project and a client's, their variables, and the deployments started. */
function fakeVercel(t, { allowed = 'https://other.example.org', allowedType = 'plain', mainFound = true } = {}) {
  const env = { prj_main: allowed === null ? [] : [{ key: 'GOOGLE_RELAY_ALLOWED', target: ['production'], type: allowedType, value: allowedType === 'plain' ? allowed : 'enc:xyz' }] };
  const set = []; // { project, vars }
  const deployed = []; // project ids
  const projects = { prj_main: { id: 'prj_main', name: 'car-rental', link: { repoId: 1 } }, prj_lap: { id: 'prj_lap', name: 'car-rental-lap', link: { repoId: 1 } } };
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    let m;
    if (method === 'GET' && (m = /^\/v13\/deployments\/(.+)$/.exec(u.pathname))) {
      return decodeURIComponent(m[1]) === 'main.example.org' && mainFound ? json(200, { projectId: 'prj_main' }) : json(404, { error: { message: 'not found' } });
    }
    if (method === 'GET' && (m = /^\/v9\/projects\/([^/]+)\/env$/.exec(u.pathname))) return json(200, { envs: env[m[1]] || [] });
    if (method === 'GET' && (m = /^\/v9\/projects\/([^/]+)\/domains$/.exec(u.pathname))) {
      return json(200, { domains: m[1] === 'prj_lap' ? [{ name: 'car-rental-lap.vercel.app' }, { name: 'old.example.org', redirect: 'x' }] : [] });
    }
    if (method === 'GET' && (m = /^\/v9\/projects\/([^/]+)$/.exec(u.pathname))) {
      const p = projects[decodeURIComponent(m[1])] || Object.values(projects).find((x) => x.name === decodeURIComponent(m[1]));
      return p ? json(200, p) : json(404, { error: { message: 'not found' } });
    }
    if (method === 'POST' && (m = /^\/v10\/projects\/([^/]+)\/env$/.exec(u.pathname))) {
      set.push({ project: m[1], vars: Object.fromEntries(body.map((v) => [v.key, { value: v.value, type: v.type }])) });
      return json(201, {});
    }
    if (method === 'POST' && u.pathname === '/v13/deployments') { deployed.push(body.project); return json(200, { id: 'dpl', url: 'x.vercel.app' }); }
    return json(500, { error: { message: `unexpected ${method} ${u.pathname}` } });
  });
  return { set, deployed, mainVars: () => set.filter((s) => s.project === 'prj_main') };
}

let saved;
beforeEach(() => {
  saved = { google: { ...config.google } };
  Object.assign(config.google, { clientId: 'cid', clientSecret: 'csecret', relayUrl: MAIN });
  process.env.VERCEL_TOKEN = 'v-token';
  process.env.CLIENT_REPO = 'owner/repo';
  master.add({ slug: 'lap', name: 'Lapidot', url: 'https://car-rental-lap.vercel.app/', vercel_project: 'car-rental-lap' });
});
afterEach(() => {
  Object.assign(config.google, saved.google);
  delete process.env.VERCEL_TOKEN;
  delete process.env.CLIENT_REPO;
  for (const c of master.list()) master.remove(c.slug);
});

test('copying Google settings to a site: its variables, the main site allows it and is rebuilt, the site is rebuilt', async (t) => {
  const v = fakeVercel(t);
  const r = await master.shareGoogle(master.get('lap'));
  assert.deepEqual(r, { relay: { site: MAIN, added: ['https://car-rental-lap.vercel.app'] } });

  const site = v.set.find((s) => s.project === 'prj_lap').vars;
  assert.deepEqual(site.GOOGLE_CLIENT_ID, { value: 'cid', type: 'plain' });
  assert.deepEqual(site.GOOGLE_CLIENT_SECRET, { value: 'csecret', type: 'sensitive' }, 'the secret stays a secret');
  assert.deepEqual(site.GOOGLE_RELAY_URL, { value: MAIN, type: 'plain' });
  // The main site keeps the sites it already allowed; a redirecting domain is not an address of the site.
  assert.deepEqual(v.mainVars().map((s) => s.vars.GOOGLE_RELAY_ALLOWED.value), ['https://other.example.org https://car-rental-lap.vercel.app']);
  assert.deepEqual(v.deployed.sort(), ['prj_lap', 'prj_main']);
});

test('a site the main site already allows: the main site is left alone, only the site is rebuilt', async (t) => {
  const v = fakeVercel(t, { allowed: 'https://car-rental-lap.vercel.app,https://other.example.org' });
  const r = await master.shareGoogle(master.get('lap'));
  assert.deepEqual(r.relay.added, []);
  assert.equal(v.mainVars().length, 0);
  assert.deepEqual(v.deployed, ['prj_lap']);
});

test('the main site has no list yet: it gets one with this site', async (t) => {
  const v = fakeVercel(t, { allowed: null });
  await master.shareGoogle(master.get('lap'));
  assert.equal(v.mainVars()[0].vars.GOOGLE_RELAY_ALLOWED.value, 'https://car-rental-lap.vercel.app');
});

test('the console signs in through its own address: no other site to change', async (t) => {
  config.google.relayUrl = '';
  const v = fakeVercel(t);
  const r = await master.shareGoogle(master.get('lap'));
  assert.deepEqual(r, { relay: null });
  assert.equal(v.mainVars().length, 0);
  assert.equal(v.set.find((s) => s.project === 'prj_lap').vars.GOOGLE_RELAY_URL.value, new URL(config.baseUrl).origin);
  assert.deepEqual(v.deployed, ['prj_lap']);
});

test('no Google sign-in on the console: nothing to copy', async (t) => {
  Object.assign(config.google, { clientId: '', clientSecret: '' });
  const v = fakeVercel(t);
  assert.equal(await master.shareGoogle(master.get('lap')), false);
  assert.equal(v.set.length + v.deployed.length, 0);
});

test('the main site\'s list is a secret, or its project is not found: a clear error, and the main site is not touched', async (t) => {
  const v = fakeVercel(t, { allowedType: 'sensitive' });
  await assert.rejects(master.allowGoogleRelay(['https://x.example.org']), /GOOGLE_RELAY_ALLOWED is not a plain variable/);
  assert.equal(v.mainVars().length, 0);
  t.mock.restoreAll();
  fakeVercel(t, { mainFound: false });
  await assert.rejects(master.allowGoogleRelay(['https://x.example.org']), /לא נמצא ב־Vercel הפרויקט של https:\/\/main\.example\.org/);
});

test('creating a site with shared Google sign-in allows it on the main site; a failure there does not fail the creation', async (t) => {
  process.env.TURSO_API_TOKEN = 't'; process.env.TURSO_ORG = 'org';
  t.after(() => { delete process.env.TURSO_API_TOKEN; delete process.env.TURSO_ORG; });
  t.mock.method(provision, 'createDatabase', async () => ({ name: 'car-rental-new', url: 'libsql://x', token: 'tok' }));
  const made = t.mock.method(provision, 'createDeployment', async (o, env, vars) => ({ project: 'car-rental-new', projectId: 'prj_lap', deploymentUrl: null, vars }));
  const v = fakeVercel(t);
  const r = await master.createClient({ slug: 'new', name: 'New', managerEmail: 'm@x.org', sharedGoogle: true }, null);
  assert.equal(made.mock.calls[0].arguments[2].GOOGLE_CLIENT_SECRET, 'csecret', 'the new site gets the Google app');
  assert.deepEqual(r.googleRelay, { site: MAIN, added: ['https://car-rental-lap.vercel.app'] });
  assert.deepEqual(v.deployed, ['prj_main']);

  // Without shared sign-in, the main site is not asked.
  master.remove('new');
  const plain = await master.createClient({ slug: 'new', name: 'New', managerEmail: 'm@x.org', sharedGoogle: false }, null);
  assert.equal(plain.googleRelay, null);

  // The main site can't be changed: the site is still created, and the reason comes back.
  master.remove('new');
  t.mock.method(console, 'warn', () => {});
  t.mock.restoreAll();
  t.mock.method(provision, 'createDatabase', async () => ({ name: 'car-rental-new', url: 'libsql://x', token: 'tok' }));
  t.mock.method(provision, 'createDeployment', async () => ({ project: 'car-rental-new', projectId: 'prj_lap', deploymentUrl: null }));
  fakeVercel(t, { mainFound: false });
  const warn = t.mock.method(console, 'warn', () => {});
  const failed = await master.createClient({ slug: 'new', name: 'New', managerEmail: 'm@x.org', sharedGoogle: true }, null);
  assert.ok(master.get('new'), 'the site is in the list');
  assert.match(failed.googleRelay.error, /לא נמצא ב־Vercel/);
  assert.match(warn.mock.calls[0].arguments[0], /allowing new on the Google sign-in site failed/);
});
