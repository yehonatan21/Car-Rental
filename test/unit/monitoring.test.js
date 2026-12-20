'use strict';
// The console's monitoring of the hosting accounts (src/monitoring.js), with Turso's and Vercel's APIs replaced: full
// answers, sparse ones (fields missing), failures, and the verdict for each number.
process.env.APP_MODE = 'master';
require('../helpers');
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const monitoring = require('../../src/monitoring');

const json = (data, status = 200) => new Response(data == null ? '' : JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const KEYS = { TURSO_API_TOKEN: 't', TURSO_ORG: 'org', VERCEL_TOKEN: 'v', VERCEL_LIMITS: undefined, MAIL_DAILY_LIMIT: undefined };

function setEnv(over = {}) {
  for (const [k, v] of Object.entries({ ...KEYS, ...over })) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}
afterEach(() => { for (const k of Object.keys(KEYS)) delete process.env[k]; });

/** fetch answering by path: routes { 'substring': data | Response | Error }. */
function route(t, routes) {
  return t.mock.method(globalThis, 'fetch', async (url) => {
    const hit = Object.entries(routes).find(([k]) => String(url).includes(k));
    if (!hit) throw new Error(`unexpected ${url}`);
    const v = typeof hit[1] === 'function' ? hit[1](url) : hit[1];
    if (v instanceof Error) throw v;
    return v instanceof Response ? v : json(v);
  });
}

test('verdicts: no limit, under 80%, from 80% and from 95%', () => {
  assert.equal(monitoring.level(5, null), 'ok');
  assert.equal(monitoring.level(79, 100), 'ok');
  assert.equal(monitoring.level(80, 100), 'warn');
  assert.equal(monitoring.level(95, 100), 'bad');
  assert.deepEqual(monitoring.meter(5, 0), { used: 5, limit: 0, pct: null, level: 'ok' });
  assert.equal(monitoring.meter(1, 3).pct, 33.3);
});

test('limits: Vercel\'s Hobby plan unless overridden, and the mailbox\'s daily limit', () => {
  setEnv();
  assert.deepEqual(monitoring.vercelLimits(), monitoring.HOBBY);
  assert.equal(monitoring.mailDailyLimit(), 500);
  setEnv({ VERCEL_LIMITS: '{"requests": 5}', MAIL_DAILY_LIMIT: '2000' });
  assert.equal(monitoring.vercelLimits().requests, 5);
  assert.equal(monitoring.vercelLimits().gbHours, monitoring.HOBBY.gbHours);
  assert.equal(monitoring.mailDailyLimit(), 2000);
  setEnv({ VERCEL_LIMITS: 'not json' });
  assert.deepEqual(monitoring.vercelLimits(), monitoring.HOBBY, 'a mistyped override falls back to the plan');
});

test('both accounts, with every field the APIs give', async (t) => {
  setEnv({ VERCEL_LIMITS: '{"requests": 100}' });
  route(t, {
    '/databases/db-a/usage': { database: { usage: { rows_read: 10 } } },
    '/databases/db-b/usage': () => new Response('nope', { status: 500 }),
    '/subscription': { subscription: { plan: 'scaler', overages: false, current_billing_period_start: '2026-12-01', current_billing_period_end: '2026-12-31' } },
    '/plans': { plans: [{ name: 'free', quotas: {} }, { name: 'scaler', quotas: { rowsRead: 100, rowsWritten: 100, storage: 1000, databases: 10 } }] },
    '/invoices': { credit_balance: '3.10', invoices: [{ status: 'paid' }, { status: 'void' }, { status: 'open' }, {}] },
    '/organizations/org/usage': { organization: { usage: { rows_read: 85, rows_written: 96, storage_bytes: 10, databases: 1 } } },
    '/v1/organizations': [{ slug: 'other', blocked_writes: true }, { slug: 'org', plan_id: 'ignored', blocked_reads: true, blocked_writes: false, payment_failing_since: { Valid: true }, overages: true }],
    '/v2/user': { user: { billing: { plan: 'hobby', status: 'active' }, softBlock: { reason: 'fair use' } } },
    '/v2/usage': {
      data: [
        { request_hit_count: 60, request_miss_count: '20', function_invocation_successful_count: 8, function_invocation_error_count: 1, function_invocation_timeout_count: 1,
          bandwidth_outgoing_bytes: 5, function_execution_successful_gb_hours: 0.0014, breakdown: { requests: [{ name: 'a', percent: 50 }, { name: 'b' }] } },
        { request_hit_count: 'x', breakdown: { requests: [{ name: 'a', percent: 100 }] } },
        { request_miss_count: 10 },
      ],
    },
  });
  const a = await monitoring.accounts({ fresh: true, databases: ['db-b', 'db-a', 'db-a', null] });
  assert.equal(a.turso.ok, true);
  const tu = a.turso.data;
  assert.equal(tu.plan, 'scaler', 'the subscription\'s plan before the organization\'s');
  assert.equal(tu.balance, '3.10');
  assert.equal(tu.unpaidInvoices, 1, 'paid, void and those without a status do not count');
  assert.deepEqual(tu.blocked, { reads: true, writes: false });
  assert.equal(tu.paymentFailing, true);
  assert.equal(tu.overages, false, 'the subscription says no, whatever the organization says');
  assert.equal(tu.meters.rowsRead.level, 'warn');
  assert.equal(tu.meters.rowsWritten.level, 'bad');
  assert.deepEqual(Object.keys(tu.perDb), ['db-a'], 'a database whose usage failed is left out, not the whole account');
  assert.equal(a.vercel.ok, true);
  const ve = a.vercel.data;
  assert.equal(ve.plan, 'hobby');
  assert.equal(ve.blocked, true);
  assert.equal(ve.blockReason, 'fair use');
  assert.equal(ve.meters.requests.used, 90);
  assert.equal(ve.meters.requests.level, 'warn', '90% of the overridden limit');
  assert.equal(ve.errors, 2);
  assert.equal(ve.errorRate, 20);
  assert.deepEqual(ve.perProject, { a: 40, b: 0 });
  assert.equal(ve.meters.gbHours.used, 0.001);

  // Cached for the same databases; asked again for others.
  const again = await monitoring.accounts({ databases: ['db-a', 'db-b'] });
  assert.equal(again, a);
  const calls = globalThis.fetch.mock.callCount();
  await monitoring.accounts({ databases: ['db-c'] });
  assert.ok(globalThis.fetch.mock.callCount() > calls);
});

test('sparse answers: missing fields read as nothing, not as errors', async (t) => {
  setEnv();
  route(t, {
    '/subscription': null, '/plans': {}, '/invoices': {}, '/organizations/org/usage': {}, '/v1/organizations': [{ name: 'org', plan_id: 'starter', overages: true }],
    '/v2/user': {}, '/v2/usage': {},
  });
  const a = await monitoring.accounts({ fresh: true });
  const tu = a.turso.data;
  assert.equal(tu.plan, 'starter', 'from the organization when the subscription is empty');
  assert.deepEqual(tu.period, { start: null, end: null });
  assert.equal(tu.balance, null);
  assert.equal(tu.unpaidInvoices, 0);
  assert.equal(tu.paymentFailing, false);
  assert.equal(tu.overages, true);
  assert.deepEqual(tu.meters.rowsRead, { used: 0, limit: undefined, pct: null, level: 'ok' });
  const ve = a.vercel.data;
  assert.equal(ve.plan, null);
  assert.equal(ve.status, null);
  assert.equal(ve.blocked, false);
  assert.equal(ve.blockReason, null);
  assert.equal(ve.errorRate, 0, 'no invocations: no division by zero');

  route(t, { '/v2/user': {}, '/v2/usage': {}, '/subscription': {}, '/plans': {}, '/invoices': {}, '/usage': {}, '/v1/organizations': {} });
  assert.equal((await monitoring.accounts({ fresh: true })).turso.data.plan, null);
});

test('a failing API or a missing key is an error on its card, never a broken page', async (t) => {
  setEnv({ VERCEL_TOKEN: undefined });
  route(t, { 'turso': () => new Response(JSON.stringify({ error: 'bad token' }), { status: 401 }) });
  const a = await monitoring.accounts({ fresh: true });
  assert.equal(a.turso.ok, false);
  assert.match(a.turso.error, /401: bad token/);
  assert.deepEqual(a.vercel, { ok: false, error: 'not_configured' });
});

test('a site\'s checks: answering, slow, jobs, errors, e-mail and the database key', () => {
  const ago = (min) => require('../../src/time').stamp(new Date(Date.now() - min * 60000)); // the app's own time zone
  const keyIn = (d) => new Date(Date.now() + d * 86400000).toISOString();
  assert.deepEqual(monitoring.siteChecks({ online: false }, 0), [{ level: 'bad', key: 'online', text: 'לא עונה' }]);
  const by = (st, ms) => Object.fromEntries(monitoring.siteChecks(st, ms).map((k) => [k.key, k]));
  assert.equal(by({ online: true, data: {} }, 100).response.level, 'ok');
  assert.equal(by({ online: true, data: {} }, 2000).response.level, 'warn');
  assert.equal(by({ online: true, data: {} }, 4000).response.level, 'bad');
  assert.deepEqual(Object.keys(by({ online: true, data: {} }, 1)), ['response'], 'an older site without metrics');
  const site = (m, storage) => ({ online: true, data: { metrics: m, storage } });
  assert.equal(by(site({ jobs: { lastRun: null } }), 1).jobs.text, 'אף פעם');
  assert.equal(by(site({ jobs: { lastRun: null } }), 1).jobs.level, 'bad');
  assert.equal(by(site({ jobs: { lastRun: ago(60) } }), 1).jobs.level, 'warn');
  assert.equal(by(site({ errors: { new24h: 1, kinds24h: 2 } }), 1).errors.level, 'warn');
  assert.equal(by(site({ errors: { new24h: 0, kinds24h: 0 } }), 1).errors.text, 'אין');
  assert.equal(by(site({ mail: { failed: 0, today: { failed: 1, recipients: 3 } } }), 1).mail.level, 'warn');
  assert.equal(by(site({ mail: { failed: 0, today: { failed: 0, recipients: 3 } } }), 1).mail.level, 'ok');
  assert.equal(by(site({}, { kind: 'file' }), 1).key, undefined, 'a local database has no key');
  assert.equal(by(site({}, { kind: 'hosted' }), 1).key.level, 'warn');
  assert.equal(by(site({}, { kind: 'hosted', keyExpiresAt: keyIn(-1) }), 1).key.level, 'bad');
  assert.equal(by(site({}, { kind: 'hosted', keyExpiresAt: keyIn(10) }), 1).key.level, 'warn');
  assert.equal(by(site({}, { kind: 'hosted', keyExpiresAt: keyIn(100) }), 1).key.level, 'ok');
});
