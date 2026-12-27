// ROADMAP R7 SC-019i (#914): chwilowy błąd usługi logowania po „Kup PRESELEKCJĘ” to ekran błędu z ponowieniem, a nie
// ścieżka gościa. Prawdziwe są klient logowania Supabase (jego błędy powstają z odpowiedzi HTTP), strona zakupu,
// wybór adresu, ekran błędu i next/navigation; atrapą jest sieć i odczyt tabel. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as buyPreselekcja from '../lib/buy-preselekcja.ts';

const company = 'aaaaaaaa-1111-4222-8333-444444444444';
const user = { id: 'user', aud: 'authenticated', email: 'kupujacy@przyklad.pl' };
const RAW = 'synthetic raw auth message';
const GUEST = '/register?next=%2Fkup%2Fpreselekcja';

function load(file, mocks = {}) {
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
  '503': { reply: json(503, { msg: RAW }) },
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
};
const signedOut = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session, refresh refused': { session: expired(), reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'unknown error': { reply: json(418, { msg: RAW }) },
};

// Klient z prawdziwym `auth`; każdy odczyt tabeli jest zapisywany w `calls`.
function setup({ session = live(), reply }) {
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const { auth } = createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: reply },
  });
  const calls = [];
  const client = { auth, from(table) {
    calls.push(table);
    return { select: () => ({ order: async () => ({ data: [{ id: company, owner_id: user.id }], error: null }) }) };
  } };
  const page = load('app/kup/preselekcja/page.tsx', {
    '../../../lib/supabase/server': { createClient: async () => client }, '../../../lib/buy-preselekcja': buyPreselekcja,
  }).default;
  return { calls, page };
}
const redirectsTo = target => error => {
  assert.equal(String(error?.digest).split(';')[2], target);
  return true;
};

for (const [state, options] of Object.entries(temporary)) test(`${state} is the error screen, not the visitor path`, async () => {
  const s = setup(options);
  await assert.rejects(s.page(), error => {
    assert.equal(error.digest, undefined, 'no redirect');
    assert.equal(error.message, 'Nie udało się sprawdzić logowania. Spróbuj ponownie.');
    const screen = renderToStaticMarkup(createElement(load('app/error.tsx').default, { error, reset() {} }));
    assert.match(screen, /<button>Spróbuj ponownie<\/button>/);
    assert.ok(!screen.includes(RAW), 'the raw error is not shown');
    return true;
  });
  assert.deepEqual(s.calls, [], 'no company list is read');
});

for (const [state, options] of Object.entries(signedOut)) test(`${state} still follows the visitor path`, async () => {
  const s = setup(options);
  await assert.rejects(s.page(), redirectsTo(GUEST));
  assert.deepEqual(s.calls, [], 'no company list is read');
});

test('a confirmed owner goes to the checkout as before', async () => {
  const s = setup({ reply: json(200, user) });
  await assert.rejects(s.page(), redirectsTo(`/dashboard/${company}/billing/checkout`));
  assert.deepEqual(s.calls, ['companies']);
});
