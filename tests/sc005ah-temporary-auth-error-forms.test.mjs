// ROADMAP R0 SC-005ah (#913): chwilowy błąd usługi logowania przy zakładaniu firmy i zmianie hasła mówi, że nic nie
// zapisano, i pozwala ponowić. Prawdziwe są klient logowania Supabase, akcje, strony, ich biblioteki i next/navigation;
// atrapą jest sieć, odczyt tabel i nagłówki. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const company = 'aaaaaaaa-1111-4222-8333-444444444444';
const user = { id: 'user', aud: 'authenticated', email: 'rekruter@przyklad.pl', user_metadata: {} };
const RAW = 'synthetic raw auth message';
const PASSWORD = 'synthetic-Password-913';
const NEXT = '/kup/preselekcja?pakiet=start';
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
const now = () => Math.floor(Date.now() / 1000);
const live = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600, user });
const expired = () => ({ ...live(), expires_at: now() - 3600 });

const temporary = {
  'connection error': { reply: async () => { throw new TypeError(RAW); } },
  '503': { reply: json(503, { msg: RAW }) },
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
};
const signedOut = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session': { session: expired(), reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'unknown error': { reply: json(418, { msg: RAW }) },
};
const confirmed = { reply: json(200, user) };

function setup(t, { session = live(), reply }) {
  const logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, level, (...args) => { logged.push(args.map(String).join(' ')); });
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const writes = [];
  const { auth } = createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: async (url, init) => { if (init?.method === 'PUT') writes.push('password'); return reply(url, init); } },
  });
  const client = {
    auth,
    rpc: async name => { writes.push(name); return { data: company, error: null }; },
    from: () => ({ select: () => ({ limit: async () => ({ data: [], error: null }) }) }),
  };
  const mocks = {
    'lib/supabase/server.ts': { createClient: async () => client }, 'next/headers': { headers: async () => new Headers() },
    'server-only': {}, 'next/link': { __esModule: true, default: 'a' },
  };
  const actions = load('app/auth/actions.ts', mocks);
  const submit = async (action, fields) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const error = await actions[action](form).then(() => assert.fail('no redirect'), e => e);
    const address = /^NEXT_REDIRECT;\w+;(.*);\d+;$/.exec(String(error?.digest))?.[1];
    assert.ok(address, `a redirect, not: ${error}`);
    assert.ok(!address.includes(PASSWORD) && !address.includes(RAW));
    assert.ok(!logged.some(line => line.includes(PASSWORD)));
    return address;
  };
  const page = async (file, searchParams = {}) => renderToStaticMarkup(await load(file, {
    ...mocks, 'app/auth/actions.ts': { createCompany: '/', changePassword: '/', logout: '/' },
    'app/components/marketing/site-footer.tsx': { SiteFooter: () => null },
  }).default({ searchParams: Promise.resolve(searchParams) }));
  return { writes, submit, page };
}
const query = address => Object.fromEntries(new URL(address, 'http://app.invalid').searchParams);
const redirectsTo = address => error => String(error?.digest).includes(`;${address};`);

const COMPANY = 'app/onboarding/page.tsx';
const RESET = 'app/reset-password/page.tsx';
const NOT_SAVED = /Nie zapisano firmy z powodu chwilowego błędu\./;
const NOT_CHANGED = /Nie zmieniono hasła z powodu chwilowego błędu\./;
const passwords = { password: PASSWORD, confirmation: PASSWORD };

for (const [state, options] of Object.entries(temporary)) {
  test(`createCompany: ${state} creates nothing, says so and keeps next`, async t => {
    const s = setup(t, options);
    const address = await s.submit('createCompany', { name: 'Firma', next: NEXT });
    assert.equal(address, `/onboarding?message=temporary&next=${encodeURIComponent(NEXT)}`);
    assert.deepEqual(s.writes, []);
    // Usługa nadal nie odpowiada: to samo zdanie i ponowienie pod tym samym adresem.
    const still = await s.page(COMPANY, query(address));
    assert.match(still, NOT_SAVED);
    assert.ok(still.includes(`href="${address.replaceAll('&', '&amp;')}"`));
    assert.doesNotMatch(still, /<form/);
    assert.ok(!still.includes(RAW));
    // Usługa wróciła: zdanie i formularz z zachowanym next.
    const back = await setup(t, confirmed).page(COMPANY, query(address));
    assert.match(back, NOT_SAVED);
    assert.match(back, /name="name"/);
    assert.ok(back.includes(`name="next" value="${NEXT}"`));
  });
  test(`changePassword: ${state} changes nothing and says so`, async t => {
    const s = setup(t, options);
    const address = await s.submit('changePassword', passwords);
    assert.equal(address, '/reset-password?message=temporary');
    assert.deepEqual(s.writes, []);
    const still = await s.page(RESET, query(address));
    assert.match(still, NOT_CHANGED);
    assert.ok(still.includes(`href="${address}"`));
    const back = await setup(t, confirmed).page(RESET, query(address));
    assert.match(back, NOT_CHANGED);
    assert.match(back, /name="password"/);
  });
  test(`/reset-password: ${state} offers a retry, not an expired link`, async t => {
    const html = await setup(t, options).page(RESET);
    assert.match(html, /Nie udało się sprawdzić logowania\./);
    assert.match(html, /href="\/reset-password"[^>]*>Spróbuj ponownie</);
    assert.doesNotMatch(html, /<form|Nie zmieniono hasła/);
    assert.ok(!html.includes(RAW));
  });
}

for (const [state, options] of Object.entries(signedOut)) {
  test(`createCompany: ${state} still leads to login`, async t => {
    const s = setup(t, options);
    assert.equal(await s.submit('createCompany', { name: 'Firma', next: NEXT }), `/login?next=${encodeURIComponent(NEXT)}`);
    assert.deepEqual(s.writes, []);
    // Dopisek w adresie nie daje dostępu.
    await assert.rejects(setup(t, options).page(COMPANY, { message: 'temporary' }), redirectsTo('/login'));
  });
  test(`changePassword: ${state} still says the link has expired`, async t => {
    const s = setup(t, options);
    assert.equal(await s.submit('changePassword', passwords), '/forgot-password?message=expired');
    assert.deepEqual(s.writes, []);
  });
  test(`/reset-password: ${state} still says the link has expired`, async t => {
    await assert.rejects(setup(t, options).page(RESET, { message: 'temporary' }), redirectsTo('/forgot-password?message=expired'));
  });
}

test('createCompany: a confirmed user creates the company', async t => {
  const s = setup(t, confirmed);
  assert.equal(await s.submit('createCompany', { name: 'Firma' }), `/dashboard/${company}`);
  assert.deepEqual(s.writes, ['ensure_initial_company']);
});
test('changePassword: a confirmed user changes the password', async t => {
  const s = setup(t, confirmed);
  assert.equal(await s.submit('changePassword', passwords), '/dashboard?message=password-updated');
  assert.deepEqual(s.writes, ['password']);
});
test('/reset-password: a confirmed user gets the form; other messages stay as they were', async t => {
  const s = setup(t, confirmed);
  const html = await s.page(RESET);
  assert.match(html, /name="password"/);
  assert.doesNotMatch(html, /role="alert"/);
  assert.match(await s.page(RESET, { message: 'invalid' }), /Wpisz co najmniej 12 znaków/);
  assert.match(await s.page(COMPANY, { message: 'invalid' }), /Sprawdź nazwę i spróbuj ponownie/);
});
