'use strict';
// Creating client sites at Turso and Vercel (src/provision.js), with the services replaced by a fake fetch: the checks
// on a new client's options, and what happens when a service answers with less than expected.
require('../helpers');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const provision = require('../../src/provision');

const ENV = { TURSO_API_TOKEN: 't', TURSO_ORG: 'org', VERCEL_TOKEN: 'v' };
const json = (data, status = 200) => new Response(data == null ? '' : JSON.stringify(data), { status });
/** A fetch answering by "METHOD path-substring"; records every call. */
function fake(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body && JSON.parse(init.body) });
    const hit = Object.entries(routes).find(([k]) => { const [m, p] = k.split(' '); return m === init.method && String(url).includes(p); });
    if (!hit) throw new Error(`unexpected ${init.method} ${url}`);
    const v = typeof hit[1] === 'function' ? hit[1](url, init) : hit[1];
    return v instanceof Response ? v : json(v);
  };
  return { fetchImpl, calls };
}

test('a new client\'s options: each problem named', () => {
  assert.deepEqual(provision.validate({ slug: 'ok-1', name: 'x', adminEmail: 'a@b.co' }), []);
  const problems = provision.validate({ slug: undefined, name: '  ', adminEmail: 'nope', adminPassword: 'short', color: 'red', repo: 'no-slash' });
  assert.equal(problems.length, 6);
  assert.deepEqual(provision.validate({ slug: 'a', name: 'x' }, { adminEmail: false }), [], 'from the console: no admin e-mail needed');
  assert.match(provision.validate({ slug: 'a', name: 'x', adminEmail: 'bad' }, { adminEmail: false })[0], /--admin-email/, 'but one that is given must be valid');
  assert.equal(provision.validate({ slug: '-bad', name: 'x', adminEmail: 'a@b.co' }).length, 1);
  assert.deepEqual(provision.validate({ slug: 'a' }), ['--name is required', '--admin-email: a valid e-mail address'], 'nothing given');
});

test('Turso: no address or no key in its answers is an error, not a broken site', async () => {
  let f = fake({ 'POST /databases': { database: {} } });
  await assert.rejects(provision.createDatabase({ slug: 'a' }, ENV, f.fetchImpl), /did not return the database address for car-rental-a/);
  f = fake({ 'POST /auth/tokens': {}, 'POST /databases': { database: { Hostname: 'h' } } });
  await assert.rejects(provision.createDatabase({ slug: 'a' }, ENV, f.fetchImpl), /did not return a database token/);
  f = fake({ 'GET /databases/n': { database: {} } });
  await assert.rejects(provision.rotateDatabaseKey('n', ENV, f.fetchImpl), /did not return the database address for n/);
  f = fake({ 'GET /databases': {} });
  assert.deepEqual(await provision.checkTurso(ENV, f.fetchImpl), { databases: 0 });
});

test('a new database key is tried at TURSO_DB_BASE when set', async () => {
  const f = fake({
    'GET /databases/n': { database: { Hostname: 'n-org.turso.io' } }, 'POST /auth/rotate': {}, 'POST /auth/tokens': { jwt: 'k' },
    'POST /v2/pipeline': {},
  });
  assert.equal(await provision.rotateDatabaseKey('n', { ...ENV, TURSO_DB_BASE: 'http://127.0.0.1:9' }, f.fetchImpl), 'k');
  assert.ok(f.calls.some((c) => c.url === 'http://127.0.0.1:9/n-org.turso.io/v2/pipeline'));
  const g = fake({
    'GET /databases/n': { database: { Hostname: 'n-org.turso.io' } }, 'POST /auth/rotate': {}, 'POST /auth/tokens': { jwt: 'k2' },
    'POST /v2/pipeline': {},
  });
  assert.equal(await provision.rotateDatabaseKey('n', ENV, g.fetchImpl), 'k2');
  assert.ok(g.calls.some((c) => c.url === 'https://n-org.turso.io/v2/pipeline'), 'the database\'s own address by default');
});

test('a service\'s refusal names the reason whatever shape it comes in, or the HTTP status text when there is none', async () => {
  const refused = (res) => provision.checkVercel(ENV, fake({ 'GET /v9/projects': res }).fetchImpl);
  await assert.rejects(refused(json({ error: { message: 'token expired' } }, 403)), /→ 403: token expired$/);
  await assert.rejects(refused(json({ error: 'not allowed' }, 403)), /→ 403: not allowed$/);
  await assert.rejects(refused(json({ message: 'slow down' }, 429)), /→ 429: slow down$/);
  await assert.rejects(refused(new Response('upstream broke', { status: 500 })), /→ 500: upstream broke$/);
  await assert.rejects(refused(new Response('', { status: 502, statusText: 'Bad Gateway' })), /→ 502: Bad Gateway$/);
  await assert.rejects(refused(json({ error: { code: 'forbidden' } }, 403)), /→ 403: \{"code":"forbidden"\}$/);
});

test('Vercel: a project that is gone, an empty answer, and a deployment from the repository by name', async () => {
  let f = fake({ 'GET /v9/projects/x': json({ error: 'nope' }, 404) });
  assert.equal(await provision.getProject('x', ENV, f.fetchImpl), null);
  f = fake({ 'POST /v11/projects': {} });
  await assert.rejects(provision.ensureProject('p', 'o/r', ENV, f.fetchImpl), /did not return the project p/);
  f = fake({ 'GET /v9/projects': {} });
  assert.deepEqual(await provision.checkVercel(ENV, f.fetchImpl), { projects: 0 });

  f = fake({ 'POST /v13/deployments': {} });
  assert.deepEqual(await provision.deploy({ id: 'prj', name: 'p' }, { repo: 'owner/name' }, ENV, f.fetchImpl), { id: null, url: null });
  assert.deepEqual(f.calls[0].body.gitSource, { type: 'github', org: 'owner', repo: 'name', ref: 'main' });
  f = fake({ 'POST /v13/deployments': {} });
  await provision.deploy({ id: 'prj', name: 'p' }, {}, ENV, f.fetchImpl);
  assert.deepEqual(f.calls[0].body.gitSource, { type: 'github', org: '', ref: 'main' }, 'no repository: Vercel says what is missing');
  f = fake({ 'POST /v13/deployments': { id: 'd', url: 'p-x.vercel.app' } });
  const r = await provision.deploy({ id: 'prj', name: 'p' }, { repo: 'me/car', branch: 'dev' },
    { ...ENV, VERCEL_GIT_REPO_OWNER: 'me', VERCEL_GIT_REPO_SLUG: 'car', VERCEL_GIT_REPO_ID: 'not-a-number' }, f.fetchImpl);
  assert.deepEqual(r, { id: 'd', url: 'https://p-x.vercel.app' });
  assert.deepEqual(f.calls[0].body.gitSource, { type: 'github', repoId: 'not-a-number', ref: 'dev' }, 'the console\'s own repository, by id');
});

test('Vercel: a project\'s variables and domains, with sparse answers', async () => {
  let f = fake({ 'GET /env': {} });
  assert.equal(await provision.plainEnv('prj', 'GOOGLE_RELAY_ALLOWED', ENV, f.fetchImpl), '');
  f = fake({ 'GET /env': { envs: [{ key: 'GOOGLE_RELAY_ALLOWED', target: 'preview', value: 'x', type: 'plain' }, { key: 'GOOGLE_RELAY_ALLOWED', value: 'y' }] } });
  assert.equal(await provision.plainEnv('prj', 'GOOGLE_RELAY_ALLOWED', ENV, f.fetchImpl), '', 'only a Production variable counts');
  f = fake({ 'GET /env': { envs: [{ key: 'A', target: ['production'], type: 'plain', value: 5 }] } });
  await assert.rejects(provision.plainEnv('prj', 'A', ENV, f.fetchImpl), /not a plain variable/);
  f = fake({ 'GET /domains': json(null, 404) });
  assert.deepEqual(await provision.projectDomains('prj', ENV, f.fetchImpl), []);
});

test('an instance\'s variables: a contact e-mail only when given', () => {
  const base = provision.instanceVars({ name: ' א ' }, ENV, { cronSecret: 'c' });
  assert.equal(base.CONTACT_EMAIL, undefined);
  assert.equal(base.APP_NAME, 'א');
  assert.equal(provision.instanceVars({ name: 'א', contactEmail: 'info@x.test' }, ENV, { cronSecret: 'c' }).CONTACT_EMAIL, 'info@x.test');
});
