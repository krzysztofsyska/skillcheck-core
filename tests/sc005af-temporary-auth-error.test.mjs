// ROADMAP R0 SC-005af (#906): chwilowy błąd usługi logowania to nie brak sesji. Prawdziwe są klient logowania Supabase
// (jego błędy powstają z odpowiedzi HTTP), companyAccess, accessForSave, akcja zapisu stanowiska, strony /dashboard
// i /onboarding oraz next/navigation; atrapą jest sieć, odczyt tabel i next/cache. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as writeResult from '../lib/write-result.ts';
import * as nextPath from '../lib/safe-next-path.ts';

const company = 'aaaaaaaa-1111-4222-8333-444444444444';
const user = { id: 'user', aud: 'authenticated', email: 'rekruter@przyklad.pl' };
const RAW = 'synthetic raw auth message';
const TEMPORARY = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const AUTH_READ_FAILED = /^Nie udało się sprawdzić logowania\. Spróbuj ponownie\.$/;

function load(file, mocks) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const mod = new Module(path); mod.filename = path;
  const local = createRequire(path);
  mod.require = id => Object.hasOwn(mocks, id) ? mocks[id] : local(id);
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, path);
  return mod.exports;
}

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const now = () => Math.floor(Date.now() / 1000);
const live = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600, user });
const expired = () => ({ ...live(), expires_at: now() - 3600 });

const temporary = {
  'no connection': { reply: async () => { throw new TypeError(RAW); } },
  '500': { reply: json(500, { msg: RAW }) },
  '503': { reply: json(503, { msg: RAW }) },
  '503 without JSON': { reply: async () => new Response('<html>', { status: 503 }) },
  '507, outside the list of the Supabase client': { reply: json(507, { msg: RAW }) },
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
};
const signedOut = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session, refresh refused': { session: expired(), reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'invalid token': { reply: json(401, { error_code: 'bad_jwt', msg: RAW }) },
  'unknown refusal': { reply: json(418, { msg: RAW }) },
  'unreadable answer': { reply: async () => new Response('<html>', { status: 404 }) },
};

// Klient z prawdziwym `auth`; każdy odczyt tabeli, zapis i RPC jest rejestrowany.
function setup({ session = live(), reply }) {
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const { auth } = createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: reply },
  });
  const calls = [];
  const client = {
    auth,
    rpc: async name => { calls.push(name); return { data: null, error: null }; },
    from(table) {
      calls.push(table);
      const single = async () => ({ data: table === 'companies' ? { id: company, owner_id: 'owner' } : { role: 'recruiter' }, error: null });
      const query = { select: () => query, eq: () => query, order: () => query, limit: () => query, maybeSingle: single, single,
        insert: () => { calls.push('write'); return query; },
        then: (resolve, reject) => Promise.resolve({ data: [{ id: company, name: 'Firma testowa' }], error: null }).then(resolve, reject) };
      return query;
    },
  };
  const server = { createClient: async () => client };
  const access = load('lib/company-access.ts', { './supabase/server': server, 'next/headers': { headers: async () => new Headers() } });
  const page = file => load(file, {
    '../../lib/supabase/server': server, 'next/headers': { headers: async () => new Headers() },
    '../auth/actions': {}, '../components/submit-button': {}, '../../lib/safe-next-path': nextPath,
    '../../lib/auth-url': { TENANT_COMPANY_HEADER: 'x-skillcheck-tenant-company' },
  }).default({ searchParams: Promise.resolve({}) });
  return { calls, access, page };
}

const readers = {
  companyAccess: s => s.access.companyAccess(company),
  '/dashboard': s => s.page('app/dashboard/page.tsx'),
  '/onboarding': s => s.page('app/onboarding/page.tsx'),
};
const isLogin = error => /^NEXT_REDIRECT;\w+;\/login;/.test(String(error?.digest));

for (const [name, read] of Object.entries(readers)) {
  for (const [state, options] of Object.entries(temporary)) test(`${name}: ${state} is a failed read, not a login`, async () => {
    const s = setup(options);
    await assert.rejects(read(s), error => {
      assert.equal(error.digest, undefined, 'no redirect');
      assert.match(error.message, AUTH_READ_FAILED);
      assert.ok(!error.message.includes(RAW));
      return true;
    });
    assert.deepEqual(s.calls, [], 'no company data is read');
  });
  for (const [state, options] of Object.entries(signedOut)) test(`${name}: ${state} still leads to login`, async () => {
    const s = setup(options);
    await assert.rejects(read(s), isLogin);
    assert.deepEqual(s.calls, []);
  });
}

test('a confirmed user gets in as before', async () => {
  const s = setup({ reply: json(200, user) });
  assert.equal((await s.access.companyAccess(company)).canEdit, true);
  assert.ok(await s.page('app/dashboard/page.tsx'));
  await assert.rejects(s.page('app/onboarding/page.tsx'), error => String(error.digest).includes(';/dashboard;'));
});

const position = { title: 'Analityk', description: 'Raporty', tasks: 'Analiza', kpis: 'Terminowość', autonomy_level: '3',
  required_competencies: 'SQL', ...Object.fromEntries(positionFields.behaviorAreas.map(([key]) => [key, 'Standardowy'])) };
function savePosition(s) {
  const { savePosition: save } = load('app/dashboard/[companyId]/actions.ts', {
    'next/cache': { revalidatePath() {} }, '../../../lib/company-access': s.access,
    '../../../lib/action-access': load('lib/action-access.ts', {}), '../../../lib/position-fields': positionFields,
    '../../../lib/requirement-flags': requirementFlags, '../../../lib/write-result': writeResult,
  });
  const form = new FormData();
  for (const [key, value] of Object.entries(position)) form.set(key, value);
  return save(company, null, {}, form);
}
for (const [state, options] of Object.entries(temporary)) test(`form action: ${state} keeps the form and writes nothing`, async t => {
  t.mock.method(console, 'error', () => {});
  const s = setup(options);
  assert.deepEqual(await savePosition(s), { error: TEMPORARY });
  assert.deepEqual(s.calls, []);
});
for (const [state, options] of Object.entries(signedOut)) test(`form action: ${state} still leads to login`, async () => {
  const s = setup(options);
  await assert.rejects(savePosition(s), isLogin);
  assert.deepEqual(s.calls, []);
});
