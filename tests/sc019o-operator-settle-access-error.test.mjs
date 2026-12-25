// ROADMAP R7 SC-019o (issue #936): gdy przy potwierdzaniu wpłaty chwilowo nie da się sprawdzić dostępu operatora, wraca on
// do panelu i czyta, że nic nie zapisano, zamiast ekranu błędu wczytywania strony. Prawdziwe są klient Supabase (błędy
// powstają z odpowiedzi HTTP), salesOperator(), akcja, lista zamówień i next/navigation; atrapą jest sieć i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const RAW = 'synthetic raw message';
const NOTICE = 'Nie zapisano wpłaty, bo przez chwilę nie dało się sprawdzić dostępu. Możesz potwierdzić ją jeszcze raz.';
const user = { id: 'operator', aud: 'authenticated', email: 'operator@example.invalid' };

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
const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const dropped = async () => { throw new TypeError(RAW); };
const signedIn = json(200, user), operator = json(200, true);
const catalog = { '../../../lib/sc19-catalog-orders': load('lib/sc19-catalog-orders.ts') };

// `login` i `role` to odpowiedzi usługi logowania i platform_operator_status; `calls` to pozostałe wywołania bazy.
async function settle({ login = signedIn, role = operator, session = true }) {
  const calls = [];
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const stored = session ? JSON.stringify({ access_token: 'synthetic', refresh_token: 'synthetic', token_type: 'bearer', expires_in: 3600, expires_at, user }) : null;
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => key === 'session' ? stored : null, setItem() {}, removeItem() {} } },
    global: { fetch: async input => {
      const { pathname } = new URL(input);
      if (pathname.startsWith('/auth/')) return login();
      const name = pathname.replace('/rest/v1/rpc/', '');
      if (name === 'platform_operator_status') return role();
      calls.push(name);
      return new Response(null, { status: 204 });
    } },
  });
  const { settleCatalogOrder } = load('app/operator/billing/catalog-order-actions.ts', {
    ...catalog, 'next/cache': { revalidatePath() {} }, '../../../lib/action-access': load('lib/action-access.ts'),
    '../sales/access': load('app/operator/sales/access.ts', {
      'server-only': {}, '../../../lib/supabase/server': { createClient: async () => client },
      '../../../lib/auth-read-error': load('lib/auth-read-error.ts'),
    }),
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ orderId: 'cccccccc-1111-4222-8333-444444444444', settlement: 'FV/12/2026', amountMinor: '30000', confirm: 'yes' })) form.set(key, value);
  const thrown = await settleCatalogOrder(form).then(() => assert.fail('no redirect'), error => error);
  assert.ok(!String(thrown.digest).includes(RAW), 'the raw error is not in the address');
  return { calls, digest: String(thrown.digest ?? thrown) };
}
const target = digest => digest.startsWith('NEXT_REDIRECT;') ? digest.split(';').slice(2, -2).join(';') : digest;

for (const [name, options] of Object.entries({
  'login: no connection': { login: dropped },
  'login: 503': { login: json(503, { msg: RAW }) },
  'login: 429': { login: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
  'operator check: no connection': { role: dropped },
  'operator check: 500': { role: json(500, { code: 'XX000', message: RAW }) },
})) test(`${name}: back to the panel, nothing is sent`, async () => {
  const { calls, digest } = await settle(options);
  assert.equal(target(digest), '/operator/billing?catalogStatus=access_retry');
  assert.deepEqual(calls, []);
});

for (const [name, options, expected] of [
  ['no session', { session: false }, '/login'],
  ['revoked session', { login: json(403, { error_code: 'session_not_found', msg: RAW }) }, '/login'],
  ['not an operator', { role: json(200, false) }, 'NEXT_HTTP_ERROR_FALLBACK;404'],
]) test(`${name}: as before, nothing is sent`, async () => {
  const { calls, digest } = await settle(options);
  assert.equal(target(digest), expected);
  assert.deepEqual(calls, []);
});

test('an operator saves the payment as before', async () => {
  const { calls, digest } = await settle({});
  assert.equal(target(digest), '/operator/billing?catalogStatus=paid');
  assert.deepEqual(calls, ['sc19_settle_catalog_order']);
});

test('the panel says that nothing was saved, also when the order list cannot be read', async () => {
  const component = load('app/operator/billing/catalog-orders.tsx', {
    ...catalog, '../../../lib/pricing/cv-pool': load('lib/pricing/cv-pool.ts'), './catalog-order-actions': { settleCatalogOrder() {} },
  }).default;
  for (const reply of [{ data: [], error: null }, { data: null, error: { message: RAW } }]) {
    const html = renderToStaticMarkup(await component({ client: { rpc: async () => reply }, status: 'access_retry' }));
    assert.ok(html.includes(`<p role="status">${NOTICE}</p>`), html);
    assert.ok(!html.includes(RAW));
  }
});
