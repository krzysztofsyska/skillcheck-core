// ROADMAP R0 SC-005au (issue #1054): zmiana hasła po zerwanym połączeniu albo 5xx mówi, że nie wiemy, czy hasło się zmieniło,
// i jak to sprawdzić; 429 i odmowy mówią, że nic nie zmieniły, a wynik nieznany jest przenoszony do ponowienia. Prawdziwe są
// klient logowania Supabase, akcja, strona i jej biblioteki; atrapą jest sieć i nagłówki. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const user = { id: 'user', aud: 'authenticated', email: 'rekruter@przyklad.pl', user_metadata: {} };
const RAW = 'synthetic raw auth message';
const PASSWORD = 'synthetic-Password-1054';
const root = fileURLToPath(new URL('../', import.meta.url));
const RESET = 'app/reset-password/page.tsx';
const UNKNOWN = /Nie wiemy, czy hasło zostało zmienione\./;
const CHECK = /Wcześniejsza próba mogła się jednak udać: wyloguj się i spróbuj zalogować się nowym hasłem\./;
const NOT_CHANGED = /Hasła nie zmieniono|Nie zmieniono hasła/;
const LENGTH = /12 znaków|takie samo hasło w obu/;
const passwords = { password: PASSWORD, confirmation: PASSWORD };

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
const sequence = replies => { let i = 0; return (url, init) => replies[Math.min(i++, replies.length - 1)](url, init); };
const confirmed = json(200, user);
const temporary = { reply: async () => { throw new TypeError(RAW); } };

// Odpowiedzi na zmianę hasła (PUT /user). Odczyt sesji (GET /user) zawsze potwierdza użytkownika, chyba że podano inaczej.
const unknownWrites = {
  'connection error': { reply: async () => { throw new TypeError(RAW); } },
  '503': { reply: json(503, { msg: RAW }) },
};
const refusals = {
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }), message: 'rate-limit' },
  'weak_password': { reply: json(422, { error_code: 'weak_password', msg: RAW }), message: 'weak' },
  'same_password': { reply: json(422, { error_code: 'same_password', msg: RAW }), message: 'same' },
  'session gone': { reply: json(403, { error_code: 'session_not_found', msg: RAW }), message: 'failed' },
  'unknown status': { reply: json(418, { msg: RAW }), message: 'failed' },
};

function setup(t, { read = confirmed, write = confirmed } = {}) {
  const logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, level, (...args) => { logged.push(args.map(String).join(' ')); });
  const stored = new Map([['session', JSON.stringify(live())]]);
  const writes = [];
  // Jak w produkcji: każde wywołanie akcji dostaje nowego klienta, a sesja jest w tym samym magazynie (cookies).
  const newClient = () => createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: async (url, init) => { if (init?.method === 'PUT') { writes.push('password'); return write(url, init); } return read(url, init); } },
  }).auth;
  const client = () => ({ auth: newClient(), rpc: async () => { throw new Error('not used'); }, from: () => ({ select: () => ({ limit: async () => ({ data: [], error: null }) }) }) });
  const mocks = {
    'lib/supabase/server.ts': { createClient: async () => client() }, 'next/headers': { headers: async () => new Headers() },
    'server-only': {}, 'next/link': { __esModule: true, default: 'a' },
  };
  const actions = load('app/auth/actions.ts', mocks);
  const submit = async fields => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const error = await actions.changePassword(form).then(() => assert.fail('no redirect'), e => e);
    const address = /^NEXT_REDIRECT;\w+;(.*);\d+;$/.exec(String(error?.digest))?.[1];
    assert.ok(address, `a redirect, not: ${error}`);
    assert.ok(!address.includes(PASSWORD) && !address.includes(RAW));
    assert.ok(!logged.some(line => line.includes(PASSWORD) || line.includes(RAW)));
    return address;
  };
  const page = async (searchParams = {}) => renderToStaticMarkup(await load(RESET, {
    ...mocks, 'app/auth/actions.ts': { changePassword: '/' },
    'app/components/submit-button.tsx': { SubmitButton: () => null },
    'app/components/marketing/site-footer.tsx': { SiteFooter: () => null },
  }).default({ searchParams: Promise.resolve(searchParams) }));
  return { writes, submit, page };
}
const query = address => Object.fromEntries(new URL(address, 'http://app.invalid').searchParams);

for (const [state, options] of Object.entries(unknownWrites)) {
  test(`changePassword: ${state} says the result is unknown, with one update`, async t => {
    const s = setup(t, { write: options.reply });
    const address = await s.submit(passwords);
    assert.equal(address, '/reset-password?message=unknown&unknown=1');
    assert.deepEqual(s.writes, ['password']);
    const html = await s.page(query(address));
    assert.match(html, UNKNOWN);
    assert.doesNotMatch(html, NOT_CHANGED);
    assert.match(html, /name="unknown" value="1"/);
    assert.match(html, /name="password"/);
    assert.ok(!html.includes(RAW) && !html.includes(PASSWORD));
  });
  test(`changePassword: ${state} after an unknown result still says it may have worked`, async t => {
    const s = setup(t, { write: sequence([options.reply, options.reply]) });
    await s.submit(passwords);
    const address = await s.submit({ ...passwords, unknown: '1' });
    assert.equal(address, '/reset-password?message=unknown&unknown=1');
    assert.deepEqual(s.writes, ['password', 'password']);
    const html = await s.page(query(address));
    assert.match(html, UNKNOWN);
    assert.doesNotMatch(html, NOT_CHANGED);
  });
}

for (const [state, options] of Object.entries(refusals)) {
  test(`changePassword: ${state} is a refusal, not an unknown result, and does not blame the length`, async t => {
    const s = setup(t, { write: options.reply });
    const address = await s.submit(passwords);
    assert.equal(address, `/reset-password?message=${options.message}`);
    assert.deepEqual(s.writes, ['password']);
    const html = await s.page(query(address));
    assert.doesNotMatch(html, UNKNOWN);
    assert.doesNotMatch(html, LENGTH);
    assert.doesNotMatch(html, /name="unknown"/);
    assert.ok(!html.includes(RAW));
  });
  test(`changePassword: ${state} after an unknown result keeps the reminder, and names this attempt only`, async t => {
    const s = setup(t, { write: sequence([unknownWrites['503'].reply, options.reply]) });
    await s.submit(passwords);
    const address = await s.submit({ ...passwords, unknown: '1' });
    assert.equal(address, `/reset-password?message=${options.message}&unknown=1`);
    assert.deepEqual(s.writes, ['password', 'password']);
    const html = await s.page(query(address));
    assert.match(html, CHECK);
    assert.doesNotMatch(html, NOT_CHANGED);
    assert.doesNotMatch(html, LENGTH);
    assert.match(html, /name="unknown" value="1"/);
  });
}

test('changePassword: a weak password after an unknown result still shows the rule, not the length', async t => {
  const s = setup(t, { write: sequence([unknownWrites['503'].reply, refusals.weak_password.reply]) });
  await s.submit(passwords);
  const html = await s.page(query(await s.submit({ ...passwords, unknown: '1' })));
  assert.match(html, /nie spełnia wymagań bezpieczeństwa/);
});

test('changePassword: a success after an unknown result goes to the dashboard', async t => {
  const s = setup(t, { write: sequence([unknownWrites['503'].reply, confirmed]) });
  await s.submit(passwords);
  assert.equal(await s.submit({ ...passwords, unknown: '1' }), '/dashboard?message=password-updated');
  assert.deepEqual(s.writes, ['password', 'password']);
});

test('changePassword: invalid input keeps its text, and the reminder stays after an unknown result', async t => {
  const s = setup(t);
  assert.equal(await s.submit({ password: 'krótkie', confirmation: 'krótkie' }), '/reset-password?message=invalid');
  const address = await s.submit({ password: 'krótkie', confirmation: 'krótkie', unknown: '1' });
  assert.equal(address, '/reset-password?message=invalid&unknown=1');
  assert.deepEqual(s.writes, []);
  const html = await s.page(query(address));
  assert.match(html, /Wpisz co najmniej 12 znaków i takie samo hasło w obu polach\./);
  assert.match(html, CHECK);
});

test('changePassword: only the exact value 1 carries the unknown result', async t => {
  const s = setup(t, { write: refusals['429'].reply });
  assert.equal(await s.submit({ ...passwords, unknown: 'yes' }), '/reset-password?message=rate-limit');
  assert.equal(await s.submit({ ...passwords, unknown: '0' }), '/reset-password?message=rate-limit');
});

test('changePassword: a temporary read error after an unknown result still says it may have worked', async t => {
  const s = setup(t, { read: temporary.reply });
  const address = await s.submit({ ...passwords, unknown: '1' });
  assert.equal(address, '/reset-password?message=temporary&unknown=1');
  assert.deepEqual(s.writes, []);
  const html = await s.page(query(address));
  assert.match(html, /Nie udało się sprawdzić logowania\./);
  assert.match(html, CHECK);
  assert.doesNotMatch(html, NOT_CHANGED);
  assert.ok(html.includes('href="/reset-password?message=temporary&amp;unknown=1"'));
});

test('/reset-password: a temporary read error after an unknown result does not say the password was not changed', async t => {
  const html = await setup(t, { read: temporary.reply }).page({ message: 'unknown', unknown: '1' });
  assert.match(html, /Nie udało się sprawdzić logowania\./);
  assert.match(html, CHECK);
  assert.doesNotMatch(html, NOT_CHANGED);
  assert.ok(html.includes('href="/reset-password?message=temporary&amp;unknown=1"'));
});

test('/reset-password: the unknown message shows the check and the form, and only exact unknown=1 adds the hidden field', async t => {
  const s = setup(t);
  const html = await s.page({ message: 'unknown', unknown: '1' });
  assert.match(html, UNKNOWN);
  assert.match(html, /poproś o nowy link do ustawienia hasła/);
  assert.match(html, /name="unknown" value="1"/);
  const other = await s.page({ message: 'failed', unknown: 'true' });
  assert.match(other, /Nie udało się zmienić hasła\. Spróbuj ponownie\./);
  assert.doesNotMatch(other, /name="unknown"|Wcześniejsza/);
});
