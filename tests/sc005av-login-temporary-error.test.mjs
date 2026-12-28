// ROADMAP R0 SC-005av (#1065): gdy usługa logowania nie odpowiada, strona logowania mówi o chwilowej niedostępności,
// a nie o błędnych danych. Prawdziwe są klient logowania Supabase, akcja, strona i next/navigation; atrapą jest sieć.
// Dane syntetyczne.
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
const EMAIL = 'nowa-osoba@przyklad.pl', PASSWORD = 'synthetic-Password-1065';
const NEXT = '/kup/preselekcja?pakiet=start';
const user = { id: 'user', aud: 'authenticated', email: EMAIL };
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

function setup(t, reply) {
  const logged = [], calls = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, level, (...args) => { logged.push(args.map(String).join(' ')); });
  const stored = new Map([]);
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

const TEMPORARY = 'Logowanie jest chwilowo niedostępne. Wpisane dane mogą być poprawne. Spróbuj ponownie za chwilę.';
const FAILED = 'Nie udało się zalogować. Sprawdź dane i potwierdzenie adresu e-mail lub spróbuj ponownie za chwilę.';
const fields = { email: EMAIL, password: PASSWORD, next: NEXT };

const temporary = {
  'connection error': async () => { throw new TypeError(RAW); },
  '500': json(500, { error_code: 'unexpected_failure', msg: RAW }),
  '503 with a page': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '429': json(429, { error_code: 'over_request_rate_limit', msg: RAW }),
};
for (const [name, reply] of Object.entries(temporary)) test(`login: ${name} does not blame the typed data and keeps next`, async t => {
  const s = setup(t, reply);
  const address = await s.submit('login', fields);
  assert.equal(address, `/login?message=temporary&next=${encodeURIComponent(NEXT)}`);
  assert.deepEqual(s.calls, ['/auth/v1/token'], 'one attempt');
  const html = await s.page('app/login/page.tsx', query(address));
  assert.ok(html.includes(TEMPORARY));
  assert.ok(!html.includes(FAILED));
});

test('login: a client that throws is reported the same way', async t => {
  const s = setup(t, json(200, {}));
  s.client.auth.signInWithPassword = async () => { throw new Error(RAW); };
  assert.equal(query(await s.submit('login', fields)).message, 'temporary');
});

test('login: wrong data, an unconfirmed address and other refusals share one text', async t => {
  const addresses = new Set();
  for (const [status, code] of [[400, 'invalid_credentials'], [400, 'email_not_confirmed'], [400, 'user_not_found'], [403, 'user_banned'], [422, 'validation_failed']])
    addresses.add(await setup(t, json(status, { error_code: code, msg: RAW })).submit('login', fields));
  assert.deepEqual([...addresses], [`/login?message=failed&next=${encodeURIComponent(NEXT)}`]);
  assert.ok((await setup(t, json(200, {})).page('app/login/page.tsx', { message: 'failed' })).includes(FAILED));
});

test('login: invalid input sends nothing; a correct login still follows next', async t => {
  const s = setup(t, json(200, { access_token: 'a.b.c', refresh_token: 'r', token_type: 'bearer', expires_in: 3600, user }));
  assert.equal(query(await s.submit('login', { ...fields, email: 'zly' })).message, 'invalid');
  assert.deepEqual(s.calls, []);
  assert.equal(await s.submit('login', fields), NEXT);
});
