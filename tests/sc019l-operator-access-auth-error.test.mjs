// ROADMAP R7 SC-019l (#929): chwilowy błąd usługi logowania przy wejściu do panelu operatora daje ekran błędu
// z ponowieniem, a nie stronę logowania ani „nie znaleziono”. Prawdziwe są klient Supabase (błędy powstają z odpowiedzi
// HTTP), salesOperator(), pricingOwner(), strona zgłoszeń i next/navigation; atrapą jest sieć i style. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const user = { id: 'operator', aud: 'authenticated', email: 'operator@przyklad.pl', email_confirmed_at: '2026-01-01T00:00:00Z' };
const RAW = 'synthetic raw auth message';
const SENTENCE = 'Nie udało się sprawdzić logowania. Spróbuj ponownie.';
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';
process.env.PRICING_OWNER_EMAILS = user.email;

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
const refused = {
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'unknown error': { reply: json(418, { msg: RAW }) },
};
const signedOut = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session, refresh refused': { session: expired(), reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  ...refused,
};

// Odpowiedzi usługi logowania daje `reply`, a gdy jest `second`, od drugiego pytania on; wywołania bazy są w `calls`.
function setup({ session = live(), reply, second, operator = true }) {
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const calls = [];
  let asked = 0;
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: async input => {
      const { pathname } = new URL(input);
      if (pathname.startsWith('/auth/')) return ++asked > 1 && second ? second() : reply();
      const name = pathname.replace('/rest/v1/rpc/', '');
      calls.push(name);
      return response(200, name === 'platform_operator_status' ? operator : []);
    } },
  });
  return { calls, server: { createClient: async () => client } };
}

const lib = '../../../lib/';
const shared = server => ({ 'server-only': {}, [`${lib}supabase/server`]: server, [`${lib}auth-read-error`]: load('lib/auth-read-error.ts') });
const salesAccess = server => load('app/operator/sales/access.ts', shared(server));

// `rpcs`: odczyty, które wolno wykonać operatorowi, razem ze sprawdzeniem roli.
const places = {
  salesOperator: { rpcs: ['platform_operator_status'], enter: server => salesAccess(server).salesOperator() },
  pricingOwner: { rpcs: ['platform_operator_status'], enter: server => load('app/operator/pricing/access.ts',
    { ...shared(server), '../sales/access': salesAccess(server) }).pricingOwner() },
  'leads page': { rpcs: ['platform_operator_status', 'list_sales_leads_inbox'], enter: async server => {
    const page = load('app/operator/leads/page.tsx', {
      ...shared(server), './leads.module.css': {}, [`${lib}sales-lead-reply`]: load('lib/sales-lead-reply.ts'),
    }).default;
    renderToStaticMarkup(await page());
  } },
};

async function enter(place, options) {
  const { calls, server } = setup(options);
  const error = await places[place].enter(server).then(() => null, thrown => thrown);
  return { calls, error };
}
const leadsToLogin = error => assert.match(String(error?.digest), /^NEXT_REDIRECT;[^;]+;\/login;/, String(error));

for (const [place, { rpcs }] of Object.entries(places)) {
  for (const [state, options] of Object.entries(temporary)) test(`${place}: ${state} asks to try again and reads nothing`, async () => {
    const { calls, error } = await enter(place, options);
    assert.equal(error?.message, SENTENCE);
    assert.equal(error.digest, undefined, 'neither a redirect nor not found');
    assert.deepEqual(calls, [], 'no RPC is called');
  });

  for (const [state, options] of Object.entries(signedOut)) test(`${place}: ${state} still leads to the login page`, async () => {
    const { calls, error } = await enter(place, options);
    leadsToLogin(error);
    assert.deepEqual(calls, [], 'no RPC is called');
  });

  test(`${place}: a person who is not an operator still gets not found`, async () => {
    const { calls, error } = await enter(place, { reply: json(200, user), operator: false });
    assert.equal(error?.digest, NOT_FOUND);
    assert.deepEqual(calls, ['platform_operator_status']);
  });

  test(`${place}: an operator enters as before`, async () => {
    const { calls, error } = await enter(place, { reply: json(200, user) });
    assert.equal(error, null);
    assert.deepEqual(calls, rpcs);
  });
}

// pricingOwner() pyta usługę logowania drugi raz, o adres e-mail właściciela.
for (const [state, options] of Object.entries(temporary)) test(`pricingOwner, second question: ${state} asks to try again`, async () => {
  const { error } = await enter('pricingOwner', { reply: json(200, user), second: options.reply });
  assert.equal(error?.message, SENTENCE);
  assert.equal(error.digest, undefined);
});

for (const [state, options] of Object.entries(refused)) test(`pricingOwner, second question: ${state} stays closed with not found`, async () => {
  const { error } = await enter('pricingOwner', { reply: json(200, user), second: options.reply });
  assert.equal(error?.digest, NOT_FOUND);
});

test('pricingOwner: an operator who is not on the owner list still gets not found', async () => {
  const { error } = await enter('pricingOwner', { reply: json(200, { ...user, email: 'ktos@przyklad.pl' }) });
  assert.equal(error?.digest, NOT_FOUND);
});
