// ROADMAP R9 SC-021b (#931): chwilowy błąd usługi logowania przy zapisie w panelu kosztów AI wraca do panelu ze zdaniem
// „nic nie zapisano”, a nie na stronę logowania. Prawdziwe są klient Supabase (błędy powstają z odpowiedzi HTTP), akcje,
// strona panelu i next/navigation; atrapą jest sieć, next/cache i style. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const companyId = '20000000-0000-4000-8000-000000000001';
const requestKey = '30000000-0000-4000-8000-000000000001';
const user = { id: 'operator', aud: 'authenticated', email: 'operator@przyklad.pl' };
const RAW = 'synthetic raw auth message';
const NOTICE = 'Nic nie zapisano: nie udało się sprawdzić logowania. Spróbuj ponownie.';
const filters = { from: '2026-10', to: '2026-11', view: 'model', margin: 'package' };
const back = new URLSearchParams(filters).toString();

function load(file, mocks = {}) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const mod = new Module(path); mod.filename = path;
  const local = createRequire(path);
  mod.require = id => Object.hasOwn(mocks, id) ? mocks[id] : local(id);
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, path);
  return mod.exports;
}

const response = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const json = (status, body) => async () => response(status, body);
const now = () => Math.floor(Date.now() / 1000);
const live = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600, user });
const expired = () => ({ ...live(), expires_at: now() - 3600 });

const temporary = {
  'no connection': { reply: async () => { throw new TypeError(RAW); } },
  '503': { reply: json(503, { msg: RAW }) },
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
};
const signedOut = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session, refresh refused': { session: expired(), reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'unknown error': { reply: json(418, { msg: RAW }) },
};

const actions = {
  addFxRate: { fields: { base: 'USD', rate: '4,0512', validFrom: '2026-11-02', note: 'NBP tabela A' }, status: 'fx_saved',
    rpc: 'sc021_operator_add_fx_rate', args: { request_key: requestKey, base_currency: 'USD', rate_micros: 4051200,
      valid_from: '2026-11-02T00:00:00Z', source_note: 'NBP tabela A', placeholder: false } },
  addOtherCost: { fields: { month: '2026-11', companyId, category: 'sms', amount: '3,50' }, status: 'cost_saved',
    rpc: 'sc021_operator_add_other_cost', args: { request_key: requestKey, period_month: '2026-11-01', target_company: companyId,
      package_code: null, category: 'sms', amount_minor: 350, note: null, supersedes: null } },
};

// Odpowiedzi usługi logowania daje `reply`; każde wywołanie bazy jest zapisywane w `calls`.
function setup({ session = live(), reply, data = {} }) {
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const calls = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(input);
      if (pathname.startsWith('/auth/')) return reply();
      const name = pathname.replace('/rest/v1/rpc/', '');
      calls.push({ name, args: JSON.parse(init.body) });
      return response(200, data[name] ?? []);
    } },
  });
  return { calls, server: { createClient: async () => client } };
}

const lib = '../../../lib/';
const dashboard = load('lib/ai-cost-dashboard.ts');
async function submit(options, action, query = back) {
  const { calls, server } = setup(options);
  const module = load('app/operator/ai-costs/actions.ts', {
    'next/cache': { revalidatePath() {} }, [`${lib}supabase/server`]: server,
    [`${lib}ai-cost-dashboard`]: dashboard, [`${lib}auth-read-error`]: load('lib/auth-read-error.ts'),
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ confirm: 'yes', requestKey, back: query, ...actions[action].fields })) form.set(key, value);
  const thrown = await module[action](form).then(() => assert.fail('no redirect'), error => error);
  assert.ok(String(thrown?.digest).startsWith('NEXT_REDIRECT;'), String(thrown));
  assert.ok(!thrown.digest.includes(RAW), 'the raw error is not in the address');
  return { calls, url: thrown.digest.split(';').slice(2, -2).join(';') };
}
const panel = status => `/operator/ai-costs?${new URLSearchParams({ ...filters, status })}`;

async function render(params) {
  const { server } = setup({ reply: json(200, user), data: { platform_operator_status: true } });
  const voice = load('lib/voice/cost-cap-operator.ts');
  const page = load('app/operator/ai-costs/page.tsx', {
    'server-only': {}, './actions': {}, './ai-costs.module.css': {}, '../sales/sales.module.css': {},
    './voice-cost-cap': { VoiceCostCapSection: () => null }, [`${lib}voice/cost-cap-operator`]: voice,
    '../sales/access': load('app/operator/sales/access.ts', { 'server-only': {}, [`${lib}supabase/server`]: server,
      [`${lib}auth-read-error`]: load('lib/auth-read-error.ts') }),
    [`${lib}ai-cost-dashboard`]: dashboard,
  }).default;
  return renderToStaticMarkup(await page({ searchParams: Promise.resolve(params) }));
}

test('every action that uses the shared helper is covered here', () => {
  const source = readFileSync(new URL('../app/operator/ai-costs/actions.ts', import.meta.url), 'utf8');
  const exported = [...source.matchAll(/export async function (\w+)/g)].map(match => match[1]);
  assert.deepEqual(exported.sort(), Object.keys(actions).sort());
});

for (const action of Object.keys(actions)) {
  for (const [state, options] of Object.entries(temporary)) test(`${action}: ${state} returns to the panel and saves nothing`, async () => {
    const { calls, url } = await submit(options, action);
    assert.equal(url, panel('auth_retry'));
    assert.deepEqual(calls, [], 'no RPC is called');
  });

  for (const [state, options] of Object.entries(signedOut)) test(`${action}: ${state} still leads to the login page`, async () => {
    const { calls, url } = await submit(options, action);
    assert.equal(url, '/login');
    assert.deepEqual(calls, [], 'no RPC is called');
  });

  test(`${action}: a confirmed operator saves as before`, async () => {
    const { calls, url } = await submit({ reply: json(200, user) }, action);
    assert.equal(url, panel(actions[action].status));
    assert.deepEqual(calls, [{ name: actions[action].rpc, args: actions[action].args }]);
  });
}

test('a return value outside the allowed pattern is dropped on a temporary error', async () => {
  const { calls, url } = await submit(temporary['503'], 'addFxRate', 'https://przyklad.pl/?from=2026-10');
  assert.equal(url, '/operator/ai-costs?status=auth_retry');
  assert.deepEqual(calls, []);
});

test('the panel says that nothing was saved and keeps the period and filters', async () => {
  const html = await render({ ...filters, status: 'auth_retry' });
  assert.match(html, new RegExp(`<p role="status"[^>]*>${NOTICE}</p>`));
  assert.ok(!html.includes(dashboard.AI_COST_NOTICES.fx_saved) && !html.includes(dashboard.AI_COST_NOTICES.cost_saved), 'no success notice');
  assert.ok(html.includes(`name="back" value="${back.replaceAll('&', '&amp;')}"`), 'the next save returns to the same view');
});
