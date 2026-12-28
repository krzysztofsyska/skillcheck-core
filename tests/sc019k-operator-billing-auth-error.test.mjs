// ROADMAP R7 SC-019k (#921): chwilowy błąd usługi logowania przy zapisie w panelu pakietów wraca do panelu ze zdaniem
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
const user = { id: 'operator', aud: 'authenticated', email: 'operator@przyklad.pl' };
const RAW = 'synthetic raw auth message';
const NOTICE = 'Nic nie zapisano: nie udało się sprawdzić logowania. Spróbuj ponownie.';
const search = 'Firma & Spółka';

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

// `keepsSearch`: formularz tej akcji przesyła tekst wyszukiwania (pole `q`).
const actions = {
  savePolicy: { fields: { plan: 'FREE', credits: '5' }, status: 'policy_saved',
    rpc: 'sc19_operator_set_package_policy', args: { target_plan: 'FREE', target_credits: 5 } },
  setAutoFree: { fields: { enabled: 'true' }, status: 'auto_free_saved',
    rpc: 'sc19_operator_set_auto_free', args: { enabled: true } },
  publishOffer: { fields: {}, status: 'offer_published', rpc: 'sc19_operator_publish_offer', args: {} },
  approveTrial: { keepsSearch: true, fields: { companyId, nip: '5260250995', proof: 'KRS 0000123456' }, status: 'trial_approved',
    rpc: 'sc19_operator_approve_trial', args: { target_company: companyId, supplied_nip: '5260250995', proof: 'KRS 0000123456' } },
  releaseTrialNip: { keepsSearch: true, fields: { companyId, nip: '5260250995', reason: 'KRS sprawdzony' }, status: 'nip_released',
    rpc: 'sc19_operator_release_trial_nip', args: { supplied_nip: '5260250995', release_reason: 'KRS sprawdzony', expected_company: companyId } },
  grantPaid: { keepsSearch: true, fields: { companyId, settlement: 'FV/1/2026' }, status: 'paid_granted',
    rpc: 'sc19_operator_grant_paid', args: { target_company: companyId, settlement_reference: 'FV/1/2026' } },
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
      return response(200, data[name] ?? null);
    } },
  });
  return { calls, server: { createClient: async () => client } };
}

const lib = '../../../lib/';
async function submit(options, action) {
  const { calls, server } = setup(options);
  const module = load('app/operator/billing/actions.ts', {
    'next/cache': { revalidatePath() {} }, [`${lib}supabase/server`]: server,
    [`${lib}sc19-operator`]: load('lib/sc19-operator.ts'), [`${lib}auth-read-error`]: load('lib/auth-read-error.ts'),
    [`${lib}write-result`]: load('lib/write-result.ts'),
  });
  const form = new FormData();
  const { fields, keepsSearch } = actions[action];
  for (const [key, value] of Object.entries({ confirm: 'yes', ...fields, ...(keepsSearch && { q: search }) })) form.set(key, value);
  const thrown = await module[action](form).then(() => assert.fail('no redirect'), error => error);
  assert.ok(String(thrown?.digest).startsWith('NEXT_REDIRECT;'), String(thrown));
  assert.ok(!thrown.digest.includes(RAW), 'the raw error is not in the address');
  return { calls, url: thrown.digest.split(';').slice(2, -2).join(';') };
}
const panel = (action, status) => `/operator/billing?${new URLSearchParams({ status, ...(actions[action].keepsSearch && { q: search }) })}`;

async function render(status) {
  const { server } = setup({ reply: json(200, user), data: {
    platform_operator_status: true, sc19_operator_package_policy: [], sc19_operator_companies: [],
  } });
  const page = load('app/operator/billing/page.tsx', {
    'server-only': {}, './actions': {}, './catalog-orders': {}, '../sales/sales.module.css': {},
    '../sales/access': load('app/operator/sales/access.ts', {
      'server-only': {}, [`${lib}supabase/server`]: server, [`${lib}auth-read-error`]: load('lib/auth-read-error.ts') }),
    [`${lib}sc19-operator`]: load('lib/sc19-operator.ts'), [`${lib}pricing/cv-pool`]: load('lib/pricing/cv-pool.ts'),
  }).default;
  return renderToStaticMarkup(await page({ searchParams: Promise.resolve({ status, q: search }) }));
}

test('every action that uses the shared helper is covered here', () => {
  const source = readFileSync(new URL('../app/operator/billing/actions.ts', import.meta.url), 'utf8');
  const exported = [...source.matchAll(/export async function (\w+)/g)].map(match => match[1]);
  assert.deepEqual(exported.sort(), Object.keys(actions).sort());
});

for (const action of Object.keys(actions)) {
  for (const [state, options] of Object.entries(temporary)) test(`${action}: ${state} returns to the panel and saves nothing`, async () => {
    const { calls, url } = await submit(options, action);
    assert.equal(url, panel(action, 'auth_retry'));
    assert.deepEqual(calls, [], 'no RPC is called');
  });

  for (const [state, options] of Object.entries(signedOut)) test(`${action}: ${state} still leads to the login page`, async () => {
    const { calls, url } = await submit(options, action);
    assert.equal(url, '/login');
    assert.deepEqual(calls, [], 'no RPC is called');
  });

  test(`${action}: a confirmed operator saves as before`, async () => {
    const { calls, url } = await submit({ reply: json(200, user) }, action);
    assert.equal(url, panel(action, actions[action].status));
    assert.deepEqual(calls, [{ name: actions[action].rpc, args: actions[action].args }]);
  });
}

test('the panel says that nothing was saved and keeps the search text', async () => {
  const html = await render('auth_retry');
  assert.match(html, new RegExp(`<p role="status"[^>]*>${NOTICE}</p>`));
  assert.ok(html.includes('value="Firma &amp; Spółka"'), 'the search box keeps its text');
});
