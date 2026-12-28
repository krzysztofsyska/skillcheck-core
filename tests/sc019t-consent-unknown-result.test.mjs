// ROADMAP R7 SC-019t (#1070): po nieznanym wyniku zmiany zgody na kontakt handlowy właściciel nie czyta „spróbuj ponownie”,
// bo jedyny przycisk na stronie może już oznaczać odwrotną czynność. Prawdziwe są klient Supabase, dostęp do firmy, akcje,
// strona i next/navigation; atrapą jest sieć, next/cache i nagłówki żądania. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const companyId = '20000000-0000-4000-8000-000000000001', DIR = 'app/dashboard/[companyId]/zgody/';
const user = { id: '10000000-0000-4000-8000-000000000001', aud: 'authenticated', email: 'wlasciciel@przyklad.pl' };
const RAW = 'synthetic raw database message';
const FAILED = 'Nie udało się zapisać decyzji o zgodzie. Odśwież stronę i spróbuj ponownie.';
const RETRY = 'Nic nie zmieniliśmy: nie udało się sprawdzić dostępu do firmy. Spróbuj ponownie.';
const ACTIVE = 'Zgoda jest aktywna.', INACTIVE = 'Nie masz aktywnej zgody na kontakt handlowy.';
const actions = {
  withdrawMarketingConsent: { rpc: 'marketing_consent_withdraw', args: { target_company: companyId }, saved: 'withdrawn', unknown: 'withdraw_unknown',
    text: 'Nie wiemy, czy wycofanie zgody zostało zapisane. Odśwież stronę i sprawdź niżej, czy zgoda jest aktywna. Jeśli nie masz aktywnej zgody, wycofanie się udało: nie klikaj „Wyrażam zgodę”, bo zgoda zostałaby udzielona ponownie. Jeśli zgoda nadal jest aktywna, wycofaj ją jeszcze raz.' },
  grantMarketingConsent: { rpc: 'marketing_consent_grant', args: { target_company: companyId, consent_version: 'marketing-1.0' }, saved: 'granted', unknown: 'grant_unknown',
    text: 'Nie wiemy, czy zgoda została zapisana. Odśwież stronę i sprawdź niżej, czy zgoda jest aktywna. Jeśli jest aktywna, zapis się udał: nie klikaj „Wycofaj zgodę”, bo zgoda zostałaby wycofana. Jeśli nie masz aktywnej zgody, a chcesz jej udzielić, wyraź ją jeszcze raz.' },
};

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
const refuse = (status, code, message = RAW) => json(status, { code, message, details: RAW, hint: null });
const offline = async () => { throw new TypeError(RAW); };

function server({ auth = json(200, user), company = json(200, { id: companyId, name: 'Firma', owner_id: user.id }), rpc, patch }) {
  const now = Math.floor(Date.now() / 1000), calls = [];
  const session = JSON.stringify({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user });
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => key === 'session' ? session : null, setItem() {}, removeItem() {} } },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(input);
      if (pathname.startsWith('/auth/')) return auth();
      if (pathname.endsWith('/companies')) return company();
      if (pathname.endsWith('/company_members')) return json(200, { role: 'viewer' })();
      calls.push({ name: pathname.replace('/rest/v1/rpc/', ''), args: JSON.parse(init.body) });
      return rpc();
    } },
  });
  patch?.(client, calls);
  const access = load('lib/company-access.ts', { './supabase/server': { createClient: async () => client }, 'next/headers': { headers: async () => new Headers() },
    './auth-read-error.ts': load('lib/auth-read-error.ts'), './login-return.ts': load('lib/login-return.ts') });
  const lib = '../../../../lib/';
  return { calls, mocks: { [`${lib}company-access`]: access, [`${lib}action-access`]: load('lib/action-access.ts'),
    [`${lib}marketing-consent`]: load('lib/marketing-consent.ts'), [`${lib}write-result`]: load('lib/write-result.ts') } };
}

async function submit(name, options) {
  const { calls, mocks } = server(options);
  const form = new FormData(); form.set('companyId', companyId);
  const digest = await load(`${DIR}actions.ts`, { 'next/cache': { revalidatePath() {} }, ...mocks })[name](form)
    .then(() => assert.fail('no redirect'), error => String(error?.digest ?? error));
  assert.ok(digest.startsWith('NEXT_REDIRECT;'), digest);
  const url = digest.split(';').slice(2, -2).join(';');
  assert.ok(!decodeURIComponent(url).includes(RAW));
  return { calls, url, status: new URL(url, 'http://panel.invalid').searchParams.get('status') };
}

async function open(status, event) {
  const state = event ? [{ event, consent_version: 'marketing-1.0', consent_text: 'Treść zgody', occurred_at: '2026-12-01T10:00:00Z' }] : [];
  const { mocks } = server({ rpc: json(200, state) });
  const page = load(`${DIR}page.tsx`, { './actions': { grantMarketingConsent: '/grant', withdrawMarketingConsent: '/withdraw' }, ...mocks }).default;
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status }) }));
  return { html, notice: /<p role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1] ?? null };
}

const unknownResults = {
  'no connection': { rpc: offline },
  '503 without a code': { rpc: json(503, { message: RAW }) },
  '502 with a page instead of JSON': { rpc: async () => new Response(`<html>${RAW}</html>`, { status: 502 }) },
  'lost database connection': { rpc: refuse(503, 'PGRST001') },
  'connection failure class 08': { rpc: refuse(503, '08006') },
  'server shutdown': { rpc: refuse(500, '57P01') },
  'the call throws': { rpc: offline, patch: (client, calls) => { client.rpc = async (name, args) => { calls.push({ name, args }); throw new Error(RAW); }; } },
};
const refusals = [[400, '22023'], [403, '42501'], [400, 'P0001'], [500, '57014'], [422, 'PT422'], [409, '40001'], [500, '40P01'], [404, 'PGRST202']];

for (const [name, action] of Object.entries(actions)) {
  const sent = [{ name: action.rpc, args: action.args }];
  for (const [state, options] of Object.entries(unknownResults)) test(`${name}: ${state} is an unknown result, sent once`, async () => {
    const { calls, status } = await submit(name, options);
    assert.deepEqual(calls, sent, 'one call, no automatic retry');
    assert.equal((await open(status, 'granted')).notice, action.text);
  });

  test(`${name}: refusals, no change and success keep today's result`, async () => {
    for (const [status, code] of refusals) {
      const result = await submit(name, { rpc: refuse(status, code) });
      assert.deepEqual(result.calls, sent);
      assert.equal((await open(result.status)).notice, FAILED, code);
    }
    assert.equal((await submit(name, { rpc: refuse(400, '22023', 'marketing_consent_not_active') })).status, 'unchanged');
    assert.equal((await submit(name, { rpc: json(200, '2026-12-28T10:00:00Z') })).status, action.saved);
  });

  test(`${name}: a failed access read says that nothing was changed and sends nothing`, async t => {
    t.mock.method(console, 'error', () => {});
    for (const options of [{ company: json(500, { message: RAW }) }, { auth: json(503, { message: RAW }) }]) {
      const { calls, status } = await submit(name, { ...options, rpc: offline });
      assert.deepEqual(calls, []);
      assert.equal((await open(status, 'granted')).notice, RETRY);
    }
  });

  test(`${name}: no session goes to the login page, a member who is not the owner is refused`, async () => {
    const gone = await submit(name, { auth: json(403, { code: 403, error_code: 'session_not_found', msg: 'gone' }), rpc: offline });
    assert.match(gone.url, /^\/login/);
    const member = await submit(name, { company: json(200, { id: companyId, name: 'Firma', owner_id: 'other' }), rpc: offline });
    assert.equal(member.status, 'failed');
    assert.deepEqual([...gone.calls, ...member.calls], []);
  });
}

test('below the notice the page shows the state and the button that the notice names', async () => {
  for (const { unknown, text } of Object.values(actions)) for (const [event, sentence, button] of [
    ['granted', ACTIVE, 'Wycofaj zgodę'], ['withdrawn', INACTIVE, 'Wyrażam zgodę'], [undefined, INACTIVE, 'Wyrażam zgodę'],
  ]) {
    const { html } = await open(unknown, event);
    assert.ok(html.indexOf(text) > 0 && html.indexOf(text) < html.indexOf(sentence));
    assert.ok(html.includes(`>${button}</button>`));
    assert.equal(html.split('<button').length, 2, 'one button');
  }
});

test('an unknown status in the address shows no notice', async () => {
  for (const status of ['constructor', 'unknown', undefined]) assert.equal((await open(status, 'granted')).notice, null);
});
