// ROADMAP R0 SC-005aw (#1066): gdy przy rejestracji albo zapisie firmy zerwie się połączenie, ekran mówi, że wyniku nie
// znamy, i co zrobić, zamiast „nie udało się”. Prawdziwe są klient Supabase, akcje, strony i next/navigation; atrapą
// jest sieć. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const RAW = 'synthetic raw provider message';
const EMAIL = 'nowa-osoba@przyklad.pl', PASSWORD = 'synthetic-Password-1066';
const NEXT = '/kup/preselekcja?pakiet=start';
const user = { id: 'user', aud: 'authenticated', email: EMAIL, user_metadata: {} };
const company = 'aaaaaaaa-1111-4222-8333-444444444444';
process.env.NEXT_PUBLIC_SITE_URL = 'http://localhost:3000';
const root = fileURLToPath(new URL('../', import.meta.url));

// Ładuje plik aplikacji razem z jego plikami lokalnymi; `mocks` podmienia moduły po ścieżce od katalogu repo albo nazwie.
function load(file, mocks) {
  const cache = new Map();
  const open = path => {
    if (cache.has(path)) return cache.get(path).exports;
    const mod = new Module(path); mod.filename = path; cache.set(path, mod);
    const local = createRequire(path);
    mod.require = id => {
      if (!id.startsWith('.')) return Object.hasOwn(mocks, id) ? mocks[id] : local(id);
      const target = resolve(dirname(path), id);
      const found = [target, `${target}.ts`, `${target}.tsx`].find(name => /\.tsx?$/.test(name) && existsSync(name));
      const key = (found ?? target).slice(root.length);
      return Object.hasOwn(mocks, key) ? mocks[key] : found ? open(found) : local(id);
    };
    mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText, path);
    return mod.exports;
  };
  return open(resolve(root, file));
}

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(t, reply, session = null) {
  const logged = [], calls = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, level, (...args) => { logged.push(args.map(String).join(' ')); });
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, flowType: 'pkce',
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: async (url, init) => {
      const { pathname } = new URL(url);
      if (pathname === '/auth/v1/user') return json(200, user)();
      if (pathname.startsWith('/rest/v1/companies')) return json(200, [])();
      calls.push(pathname);
      return reply();
    } },
  });
  const mocks = {
    'lib/supabase/server.ts': { createClient: async () => client }, 'next/headers': { headers: async () => new Headers({ origin: 'http://localhost:3000' }) },
    'server-only': {}, 'next/link': { __esModule: true, default: 'a' },
  };
  const actions = load('app/auth/actions.ts', mocks);
  const submit = async (action, fields) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const error = await actions[action](form).then(() => assert.fail('no redirect'), e => e);
    const address = /^NEXT_REDIRECT;\w+;(.*);\d+;$/.exec(String(error?.digest))?.[1];
    assert.ok(address, `a redirect, not: ${error}`);
    for (const text of [address, ...logged]) for (const secret of [PASSWORD, RAW, EMAIL]) assert.ok(!text.includes(secret));
    return address;
  };
  const page = async (file, searchParams) => renderToStaticMarkup(await load(file, {
    ...mocks, 'app/auth/actions.ts': { login: '/', register: '/', createCompany: '/', logout: '/' },
    'app/components/marketing/site-footer.tsx': { SiteFooter: () => null }, 'app/components/login-password.tsx': { LoginPassword: () => null },
  }).default({ searchParams: Promise.resolve(searchParams) }));
  return { client, calls, submit, page };
}
const query = address => Object.fromEntries(new URL(address, 'http://app.invalid').searchParams);
const live = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600, user });
const { LEGAL_ACCEPTANCE_FIELD, LEGAL_ACCEPTANCE_VALUE } = load('lib/legal.ts', {});

const ACCOUNT = 'Nie wiemy, czy konto zostało utworzone. Sprawdź za kilka minut skrzynkę e-mail. Jeśli jest w niej link potwierdzający, otwórz go, a potem zaloguj się hasłem. Jeśli wiadomości nie ma, spróbuj się zalogować albo wyślij formularz jeszcze raz.';
const COMPANY = 'Nie wiemy, czy firma została zapisana. Wpisz nazwę i wyślij formularz jeszcze raz. Jeśli firma już istnieje, otworzymy ją i nie powstanie druga.';
const account = { email: EMAIL, password: PASSWORD, next: NEXT, [LEGAL_ACCEPTANCE_FIELD]: LEGAL_ACCEPTANCE_VALUE };
const firm = { name: 'Firma Testowa', next: NEXT };
const kept = `&next=${encodeURIComponent(NEXT)}`;

const lost = {
  'connection error': async () => { throw new TypeError(RAW); },
  '500 without a known code': json(500, { msg: RAW, message: RAW }),
  '503 with a page': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
};
for (const [name, reply] of Object.entries(lost)) {
  test(`register: ${name} is an unknown result, sent once, next kept`, async t => {
    const s = setup(t, reply);
    const address = await s.submit('register', account);
    assert.equal(address, `/register?message=unknown${kept}`);
    assert.deepEqual(s.calls, ['/auth/v1/signup']);
    const html = await s.page('app/register/page.tsx', query(address));
    assert.ok(html.includes(ACCOUNT));
    assert.doesNotMatch(html, /Nie udało się utworzyć konta/);
  });

  test(`createCompany: ${name} is an unknown result, sent once, next kept`, async t => {
    const s = setup(t, reply, live());
    const address = await s.submit('createCompany', firm);
    assert.equal(address, `/onboarding?message=unknown${kept}`);
    assert.deepEqual(s.calls, ['/rest/v1/rpc/ensure_initial_company']);
    const html = await s.page('app/onboarding/page.tsx', query(address));
    assert.ok(html.includes(COMPANY));
    assert.doesNotMatch(html, /Sprawdź nazwę/);
  });
}

test('a client that throws is an unknown result too', async t => {
  const s = setup(t, json(200, {}), live());
  s.client.auth.signUp = async () => { throw new Error(RAW); };
  assert.equal(query(await s.submit('register', account)).message, 'unknown');
  s.client.rpc = async () => { throw new Error(RAW); };
  assert.equal(query(await s.submit('createCompany', firm)).message, 'unknown');
});

test('register: every refusal, an existing account and 429 included, keeps one text', async t => {
  const addresses = new Set();
  for (const [status, code] of [[422, 'user_already_exists'], [422, 'weak_password'], [422, 'signup_disabled'], [400, 'email_address_invalid'],
    [429, 'over_email_send_rate_limit'], [429, 'over_request_rate_limit']])
    addresses.add(await setup(t, json(status, { error_code: code, msg: RAW })).submit('register', account));
  assert.deepEqual([...addresses], [`/register?message=failed${kept}`]);
  assert.match(await setup(t, json(200, {})).page('app/register/page.tsx', { message: 'failed' }), /Nie udało się utworzyć konta\./);
});

test('createCompany: a refusal from the database keeps today\'s text', async t => {
  for (const [status, code] of [[403, '42501'], [400, '22023'], [400, '23514'], [400, 'P0001'], [500, 'XX000'], [500, '57014'], [409, '40001'], [404, 'PGRST202'], [401, 'PGRST301']]) {
    const s = setup(t, json(status, { code, message: RAW, details: null, hint: null }), live());
    assert.equal(await s.submit('createCompany', firm), `/onboarding?message=failed${kept}`, code);
    assert.equal(s.calls.length, 1, code);
  }
  assert.match(await setup(t, json(200, {}), live()).page('app/onboarding/page.tsx', { message: 'failed' }), /Nie udało się zapisać firmy\. Sprawdź nazwę/);
});

test('success is unchanged', async t => {
  const signedUp = setup(t, json(200, user));
  assert.equal(await signedUp.submit('register', account), `/login?message=confirm${kept}`);
  assert.deepEqual(signedUp.calls, ['/auth/v1/signup']);
  const saved = setup(t, json(200, company), live());
  assert.equal(await saved.submit('createCompany', { name: 'Firma Testowa' }), `/dashboard/${company}`);
  assert.deepEqual(saved.calls, ['/rest/v1/rpc/ensure_initial_company']);
});
