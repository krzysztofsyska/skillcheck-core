// ROADMAP R0 SC-005ba (issue #1089): wyszukiwanie na liście kandydatów. Strona, formularz, akcja i dopasowanie wykonywane
// naprawdę; prawdziwy klient Supabase z atrapą fetch, która stosuje filtr firmy, kolejność, limit i stronicowanie.
// Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import * as React from 'react';
import TestRenderer from 'react-test-renderer';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act } = TestRenderer;
const DIR = 'app/dashboard/[companyId]/candidates/';
const navigation = createRequire(import.meta.url)('next/navigation');
const uuid = (prefix, n) => `${prefix}${n.toString(16).padStart(7, '0')}-1111-4222-8333-444444444444`;
const company = uuid('a', 1), other = uuid('a', 2);
const FAILED = 'Nie udało się wyszukać kandydatów z powodu chwilowego błędu. Lista poniżej się nie zmieniła. Spróbuj ponownie.';
const EMPTY_BASE = 'W tej firmie nie ma jeszcze żadnych kandydatów.';
const NONE = text => `Nikt nie pasuje do wyszukiwania „${text}”. Sprawdź pisownię albo wpisz krótszy fragment.`;
const FOUND = (text, count) => `Wyniki wyszukiwania „${text}”. Liczba znalezionych kandydatów: ${count}`;

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}

// Id są przemieszane, więc kolejność id nie jest kolejnością dodania.
const person = (n, first_name, last_name, email = null, company_id = company) => ({
  id: uuid('c', (n * 7919) % 65536), company_id, first_name, last_name, email, phone: '+48 600 100 200',
  created_at: new Date(Date.UTC(2026, 0, 1) + n * 60000).toISOString(),
});

function world(rows, { cap = 1000 } = {}) {
  const state = { rows, requests: [], fail: false, access: null };
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target)), q = url.searchParams;
      state.requests.push({ url, method: init?.method ?? 'GET', body: init?.body ?? null });
      assert.ok(state.requests.length < 100, 'odczyt nie może się zapętlić');
      assert.equal(url.pathname, '/rest/v1/candidates');
      if (state.fail) return new Response(JSON.stringify({ code: '57014', message: 'synthetic' }), { status: 500 });
      const known = new Set(['select', 'company_id', 'id', 'order', 'limit', 'offset']);
      for (const key of q.keys()) assert.ok(known.has(key), `nieznany parametr ${key}`);
      let all = state.rows.filter(r => `eq.${r.company_id}` === q.get('company_id') && (!q.get('id') || r.id > q.get('id').replace(/^gt\./, '')));
      const count = all.length;
      const byId = (a, b) => (a.id < b.id ? -1 : 1);
      all.sort(q.get('order').startsWith('id') ? byId : (a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : byId(a, b)));
      const offset = Number(q.get('offset') ?? 0);
      all = all.slice(offset, offset + Math.min(Number(q.get('limit') ?? cap), cap));
      if (q.get('select') !== '*') all = all.map(r => Object.fromEntries(q.get('select').split(',').map(c => [c, r[c]])));
      return new Response(JSON.stringify(all), { status: 200, headers: { 'content-type': 'application/json', 'content-range': `${offset}-${offset + all.length}/${count}` } });
    } },
  });
  const companyAccess = async () => {
    if (state.access) return state.access();
    return { client, canEdit: false, company: { owner_id: 'x' }, user: { id: 'y' } };
  };
  const Link = { __esModule: true, default: ({ children, href }) => React.createElement('a', { href }, children) };
  const matching = load('lib/candidate-search.ts', {});
  const { searchCandidates } = load(DIR + 'search-actions.ts', {
    '../../../../lib/action-access': load('lib/action-access.ts', { 'next/navigation': navigation }),
    '../../../../lib/candidate-search': matching, '../../../../lib/company-access': { companyAccess },
  });
  state.search = searchCandidates;
  state.Page = load(DIR + 'page.tsx', {
    'next/link': Link, '../../../../lib/company-access': { companyAccess }, './forms': { CandidateForm: () => null },
    './search': load(DIR + 'search.tsx', {
      react: React, 'next/link': Link, 'next/navigation': navigation, '../../../../lib/candidate-search': matching,
      '../../../components/submit-button': { SubmitButton: ({ children }) => React.createElement('button', { type: 'submit' }, children) },
      './search-actions': { searchCandidates: (...args) => state.lost ? Promise.reject(new TypeError('Failed to fetch')) : searchCandidates(...args) },
    }),
  }).default;
  return state;
}
const names = result => result.rows.map(r => `${r.first_name} ${r.last_name}`);

async function open(t, state, page) {
  const element = await state.Page({ params: Promise.resolve({ companyId: company }), searchParams: Promise.resolve(page ? { page } : {}) });
  let view;
  await act(async () => { view = TestRenderer.create(element); });
  t.after(() => act(() => view.unmount()));
  const text = node => (typeof node === 'string' ? node : node.children.map(text).join(''));
  const button = label => view.root.findAllByType('button').find(b => text(b).includes(label));
  return {
    page: () => text(view.root),
    names: () => view.root.findAllByType('li').map(li => text(li.findByType('a'))),
    hrefs: () => view.root.findAllByType('a').map(a => a.props.href),
    role: role => view.root.findAll(n => typeof n.type === 'string' && n.props.role === role).map(text),
    input: () => view.root.findByType('input'),
    type: value => act(async () => view.root.findByType('input').props.onChange({ target: { value } })),
    submit: () => act(async () => { React.startTransition(() => view.root.findByType('form').props.action(new FormData())); }),
    button, click: label => act(async () => button(label).props.onClick()),
  };
}

// ---- dopasowanie przez akcję
const people = [
  person(1, 'Jan', 'Kowalski', 'jan.k@example.test'), person(2, 'Janina', 'Nowak', 'nina@example.test'),
  person(3, 'Żaneta', 'ŁĄCKA'), person(4, 'Jan Maria', 'Rokita-Kowalski', 'JMR@Example.test'),
  person(5, 'Adam', 'Nowak', 'adam_nowak@example.test'), person(6, 'Jan', 'Obcy', 'jan@example.test', other),
];
for (const [text, expected] of [
  ['kowal', ['Jan Maria Rokita-Kowalski', 'Jan Kowalski']], ['NOWAK', ['Adam Nowak', 'Janina Nowak']], ['anin', ['Janina Nowak']],
  ['żan', ['Żaneta ŁĄCKA']], ['łącka', ['Żaneta ŁĄCKA']], ['Łącka'.normalize('NFD'), ['Żaneta ŁĄCKA']],
  ['jmr@example', ['Jan Maria Rokita-Kowalski']], ['  Jan   Kowalski ', ['Jan Maria Rokita-Kowalski', 'Jan Kowalski']],
  ['kowalski jan', ['Jan Maria Rokita-Kowalski', 'Jan Kowalski']], ['Jan Nowak', ['Janina Nowak']], ['JanKowalski', []], ['Obcy', []], ['600 100', []], ['null', []],
]) test(`szukanie „${text}”`, async () => {
  const result = await world(people).search(company, text, 1);
  assert.deepEqual(names(result), expected);
  assert.equal(result.count, expected.length);
  assert.equal(result.total, 5);
});

test('znaki specjalne są zwykłym tekstem: każdy znajduje tylko osobę, która go ma', async () => {
  const special = ['%', '_', '\\', '*', ',', '(', ')', '"', "'", '.', ':', '[', '{', '&', '#', '$', '^', '|', '?', '+'];
  const rows = [person(0, 'Zwykła', 'Osoba'), ...special.map((c, i) => person(i + 1, `Os${c}oba`, `Nr${i}x`))];
  for (const [i, c] of special.entries()) for (const text of [c, `s${c}o`, `os${c}oba nr${i}x`])
    assert.deepEqual(names(await world(rows).search(company, text, 1)), [`Os${c}oba Nr${i}x`], text);
  assert.equal((await world(rows).search(company, 'last_name.ilike.*', 1)).count, 0);
});

test('szukany tekst nie trafia do żadnego adresu zapytania ani logu; odczyt filtruje firmę i nie pobiera telefonu', async t => {
  const logged = ['log', 'info', 'warn', 'error', 'debug'].map(name => t.mock.method(console, name, () => {}));
  const state = world(people);
  await state.search(company, 'Kowalski', 1);
  state.fail = true;
  assert.equal(await state.search(company, 'Kowalski', 1), null);
  state.access = async () => { throw new Error('awaria'); };
  assert.equal(await state.search(company, 'Kowalski', 1), null);
  assert.ok(state.requests.length >= 3);
  for (const { url, method, body } of state.requests) {
    assert.equal(method, 'GET');
    assert.equal(body, null);
    assert.equal(url.searchParams.get('company_id'), `eq.${company}`);
    assert.equal(url.searchParams.get('select'), 'id,first_name,last_name,email,created_at');
    assert.doesNotMatch(decodeURIComponent(url.href), /kowalski/i);
  }
  for (const log of logged) for (const call of log.mock.calls) assert.doesNotMatch(call.arguments.map(String).join(' '), /kowalski/i);
});

test('duża baza i niski limit wierszy API: wynik jest pełny, a błąd w środku odczytu to błąd, nie krótszy wynik', async () => {
  const rows = Array.from({ length: 2300 }, (_, n) => person(n, 'Osoba', n % 100 ? 'Inna' : 'Szukana'));
  for (const cap of [1000, 300]) {
    const state = world(rows, { cap });
    const result = await state.search(company, 'szukana', 1);
    assert.deepEqual([result.count, result.total, result.rows.length], [23, 2300, 23]);
  }
  const state = world(rows);
  const original = state.requests.push.bind(state.requests);
  state.requests.push = request => { state.fail = state.requests.length === 1; return original(request); };
  assert.equal(await state.search(company, 'szukana', 1), null);
});

test('numer strony spoza zakresu albo błędny daje istniejącą stronę', async () => {
  const state = world(Array.from({ length: 60 }, (_, n) => person(n, 'Osoba', `Nr${n}`)));
  for (const [page, expected] of [[1, 1], [3, 3], [99, 3], [0, 1], [-2, 1], [1.5, 1], [NaN, 1], ['x', 1]]) assert.equal((await state.search(company, 'osoba', page)).page, expected);
});

test('wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js', async () => {
  for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]]) {
    const state = world(people);
    state.access = async () => go();
    await assert.rejects(state.search(company, 'Jan', 1), error => digest.test(error.digest) && !/Jan/.test(error.digest));
  }
});

// ---- strona
const crowd = [...Array.from({ length: 60 }, (_, n) => person(n, 'Anna', `Testowa${n}`)), ...Array.from({ length: 10 }, (_, n) => person(100 + n, 'Piotr', `Inny${n}`))];

test('strona bez wyszukiwania działa jak dotąd', async t => {
  const view = await open(t, world(crowd), '2');
  assert.match(view.page(), /Liczba kandydatów: 70/);
  assert.equal(view.names().length, 25);
  assert.equal(view.names()[0], 'Anna Testowa44');
  assert.ok(view.hrefs().includes('?page=1') && view.hrefs().includes('?page=3'));
  assert.deepEqual([view.role('status'), view.role('alert')], [[], []]);
});

test('strona: wyniki, ich liczba i strony bez szukanego tekstu w adresach, a potem powrót do pełnej listy', async t => {
  const view = await open(t, world(crowd));
  assert.equal(view.input().props.name, undefined, 'pole nie ma nazwy, więc nie trafi do adresu przy zwykłym wysłaniu');
  await view.type('anna');
  await view.submit();
  assert.deepEqual(view.role('status'), [FOUND('anna', 60)]);
  assert.deepEqual([view.names().length, view.names()[0]], [25, 'Anna Testowa59']);
  assert.doesNotMatch(view.page(), /Liczba kandydatów: 70/);
  assert.equal(view.button('Poprzednia'), undefined);
  // Zmiana tekstu bez szukania nie zmienia tego, które wyniki przeglądamy.
  await view.type('piotr');
  await view.click('Następna');
  assert.deepEqual([view.names().length, view.names()[0]], [25, 'Anna Testowa34']);
  await view.click('Następna');
  assert.equal(view.names().length, 10);
  assert.match(view.page(), /Strona 3 z 3/);
  assert.equal(view.button('Następna'), undefined);
  assert.ok(view.hrefs().every(href => !/anna|piotr|\?/i.test(href)));
  await view.click('Poprzednia');
  assert.equal(view.names()[0], 'Anna Testowa34');
  await view.click('Pokaż wszystkich');
  assert.equal(view.input().props.value, '');
  assert.match(view.page(), /Liczba kandydatów: 70/);
  assert.deepEqual(view.role('status'), []);
});

test('strona: brak wyników, pusta baza i nieudany odczyt mówią co innego', async t => {
  const none = await open(t, world(crowd));
  await none.type('nikt%');
  await none.submit();
  assert.deepEqual([none.role('status'), none.role('alert'), none.names()], [[NONE('nikt%')], [], []]);
  const empty = await open(t, world([person(1, 'Jan', 'Obcy', null, other)]));
  await empty.type('jan');
  await empty.submit();
  assert.deepEqual([empty.role('status'), empty.role('alert')], [[EMPTY_BASE], []]);
  for (const key of ['fail', 'lost']) {
    const state = world(crowd), view = await open(t, state);
    state[key] = true;
    await view.type('anna');
    await view.submit();
    assert.deepEqual([view.role('status'), view.role('alert')], [[], [FAILED]]);
    assert.equal(view.input().props.value, 'anna');
    state[key] = false;
    await view.submit();
    assert.deepEqual([view.role('status'), view.role('alert')], [[FOUND('anna', 60)], []]);
    state[key] = true;
    await view.click('Następna');
    assert.deepEqual([view.role('status'), view.role('alert'), view.names()[0]], [[FOUND('anna', 60)], [FAILED], 'Anna Testowa59']);
  }
});

test('puste wyszukiwanie pokazuje zwykłą listę i nic nie czyta', async t => {
  const state = world(crowd), view = await open(t, state);
  const before = state.requests.length;
  await view.type('   ');
  await view.submit();
  assert.equal(state.requests.length, before);
  assert.match(view.page(), /Liczba kandydatów: 70/);
});
