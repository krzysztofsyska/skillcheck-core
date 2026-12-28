// ROADMAP R0 SC-005ay (issue #1081): poprawka imienia, nazwiska, e-maila i telefonu na karcie kandydata. Akcja i formularz
// wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Role, inna firma, zapis z nieaktualnej karty i wstrzymanie
// do usunięcia na prawdziwej bazie: tests/sc005ay-candidate-edit-database.test.mjs. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import TestRenderer from 'react-test-renderer';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as candidateFields from '../lib/candidate-fields.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as writeResult from '../lib/write-result.ts';
import * as applicationWithdrawal from '../lib/application-withdrawal.ts';
import * as recruitmentStatus from '../lib/recruitment-status.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const company = 'aaaaaaaa-1111-4222-8333-444444444444', candidate = 'bbbbbbbb-1111-4222-8333-444444444444';
const OLD = '2026-12-28T10:00:00.123456+00:00', NEW = '2026-12-28T10:05:00.654321+00:00';
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/candidates/';
const navigation = createRequire(import.meta.url)('next/navigation');

const before = { first_name: 'Kandydat', last_name: 'Zpliku', email: null, phone: null };
const input = { first_name: 'Anna', last_name: 'Testowa', email: 'anna@example.test', phone: '+48 600 100 200' };
const typed = { ...input, first_name: ' Anna ' };

const UNKNOWN = 'Nie wiemy, czy zmiany danych kandydata zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego kandydata, czy dane są już zmienione.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const FAILED = 'Nie udało się zapisać zmian. Dane pozostały w formularzu.';
const NOT_SAVED = 'Zmiany nie zostały zapisane.';
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${UNKNOWN}`;
const gone = tail => `Tego kandydata nie można teraz edytować: trwa usuwanie jego danych albo nie jest już dostępny. ${tail}`;
const changed = tail => `Dane tego kandydata zmieniły się po otwarciu tej strony. ${tail} Odśwież stronę, sprawdź aktualne dane i wprowadź poprawkę jeszcze raz.`;
const unchecked = tail => `Nie udało się sprawdzić aktualnych danych kandydata. ${tail}`;
const afterLost = { error: UNKNOWN, unknown: true };

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });
const throws = async () => { throw new TypeError(RAW); };
const zeroRows = json(200, []);
const row = (data, updated_at) => json(200, [{ ...data, updated_at }]);
const form = values => { const data = new FormData(); for (const [k, v] of Object.entries(values)) data.set(k, v); return data; };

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
const realAccess = load('lib/action-access.ts', { 'next/navigation': navigation });

async function run({ state = {}, write = row({}, NEW), read = () => assert.fail('niepotrzebny odczyt'), canEdit = true, access, values = typed, stamp = OLD } = {}) {
  const requests = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target)), method = init?.method ?? 'GET';
      requests.push({ method, url, body: init?.body ? JSON.parse(init.body) : null });
      assert.equal(url.pathname, '/rest/v1/candidates');
      return method === 'GET' ? read() : write();
    } },
  });
  const actions = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation,
    '../../../../lib/action-access': realAccess,
    '../../../../lib/company-access': { companyAccess: access ?? (async () => ({ client, canEdit })) },
    '../../../../lib/candidate-fields': candidateFields, '../../../../lib/screening-closed': screeningClosed, '../../../../lib/write-result': writeResult,
  });
  const result = await actions.updateCandidate(company, candidate, stamp, state, form(values));
  return { result, requests, revalidated, writes: requests.filter(r => r.method !== 'GET').length };
}
const paths = [`/dashboard/${company}/candidates`, `/dashboard/${company}/candidates/${candidate}`];

test('zapis: tylko cztery pola, filtr firmy, kandydata i wersji wiersza, bez danych osobowych w adresie zapytania', async () => {
  const { result, requests, revalidated } = await run();
  assert.deepEqual(result, { saved: true, updatedAt: NEW });
  assert.equal(requests.length, 1);
  const [{ method, url, body }] = requests;
  assert.equal(method, 'PATCH');
  assert.deepEqual(body, input);
  assert.deepEqual(Object.fromEntries(url.searchParams), { company_id: `eq.${company}`, id: `eq.${candidate}`, updated_at: `eq.${OLD}`, select: 'updated_at' });
  assert.deepEqual(revalidated, paths);
});

test('odczyt po zapisie bez wiersza też nie ma danych osobowych w adresie i filtruje firmę', async () => {
  const { requests } = await run({ write: zeroRows, read: row(before, NEW) });
  assert.deepEqual(Object.fromEntries(requests[1].url.searchParams), { select: 'first_name,last_name,email,phone,updated_at', company_id: `eq.${company}`, id: `eq.${candidate}` });
});

test('puste pola kontaktu zapisują się jako null', async () => {
  const { requests } = await run({ values: { ...typed, email: ' ', phone: '' } });
  assert.deepEqual(requests[0].body, { ...input, email: null, phone: null });
});

for (const [name, write] of Object.entries({
  'zerwane połączenie': throws, '503 z JSON bez kodu': json(503, { message: RAW }), '400 z pustym kodem': rejected('', 400),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503, headers: { 'content-type': 'text/html' } }),
  '08006': rejected('08006', 503), '40003': rejected('40003', 500), '204 bez treści': async () => new Response(null, { status: 204 }),
})) test(`${name}: wynik nieznany, zapis wysłany raz`, async () => {
  for (const state of [{}, afterLost]) {
    const { result, writes, revalidated } = await run({ write, state });
    assert.deepEqual(result, afterLost);
    assert.equal(writes, 1);
    assert.deepEqual(revalidated, []);
  }
});

// [nazwa, opcje, tekst pierwszej próby, tekst po nieznanym wyniku, liczba zapisów]
for (const [name, options, first, after, sent] of [
  ...[['42501', 403], ['23514', 400], ['22007', 400], ['57014', 500], ['40001', 500], ['40P01', 500]]
    .map(([code, status]) => [`odmowa ${code}`, { write: rejected(code, status) }, FAILED, later(RETRY), 1]),
  ...[['PT409', 409], ['PT404', 404]].map(([code, status]) => [`strażnik usuwania ${code}`, { write: rejected(code, status) }, gone(NOT_SAVED), gone(RETRY), 1]),
  ['kandydat wstrzymany do usunięcia albo niewidoczny', { write: zeroRows, read: zeroRows }, gone(NOT_SAVED), gone(RETRY), 1],
  ['zmiana z innego okna', { write: zeroRows, read: row({ ...input, phone: null }, NEW) }, changed(NOT_SAVED), later(changed(RETRY)), 1],
  ['prawo edycji odebrane w trakcie', { write: zeroRows, read: row(input, OLD) }, READ_ONLY, READ_ONLY, 1],
  ['błąd odczytu po zapisie bez wiersza', { write: zeroRows, read: rejected('57014', 500) }, unchecked(NOT_SAVED), later(unchecked(RETRY)), 1],
  ['błędne dane', { values: { ...typed, email: 'anna@' } }, 'Podaj poprawny adres e-mail albo pozostaw pole puste.', later('Podaj poprawny adres e-mail albo pozostaw pole puste.'), 0],
  ['tylko odczyt', { canEdit: false }, READ_ONLY, READ_ONLY, 0],
  ['błąd sprawdzenia dostępu', { access: async () => { throw new Error(RAW); } }, ACCESS_FAILED, UNKNOWN, 0],
]) test(`${name}: prawdziwy powód, także po nieznanym wyniku`, async t => {
  t.mock.method(console, 'error', () => {});
  for (const [state, expected] of [[{}, { error: first }], [afterLost, { error: after, unknown: true }]]) {
    const { result, writes, revalidated } = await run({ ...options, state });
    assert.deepEqual(result, expected);
    assert.equal(writes, sent);
    assert.deepEqual(revalidated, []);
  }
});

test('ponowienie po zgubionej odpowiedzi: te same dane są już w bazie, więc wynik to zapisane z nową wersją', async () => {
  for (const contact of [{}, { email: null, phone: null }]) {
    const { result, revalidated } = await run({ state: afterLost, values: { ...typed, ...(contact.email === null && { email: '', phone: '' }) }, write: zeroRows, read: row({ ...input, ...contact }, NEW) });
    assert.deepEqual(result, { saved: true, updatedAt: NEW });
    assert.deepEqual(revalidated, paths);
  }
});

test('wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js', async () => {
  for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
    await assert.rejects(run({ access: async () => go() }), error => digest.test(error.digest));
});

// ---- formularz
const { act } = TestRenderer;
async function mount(t, updateCandidate) {
  const none = () => assert.fail('inna akcja');
  const { CandidateDetailsForm } = load(DIR + 'forms.tsx', {
    react: React, 'next/navigation': navigation, './actions': { addCandidate: none, assignCandidate: none, updateCandidate },
    '../../../components/submit-button': { SubmitButton: ({ children }) => React.createElement('button', { type: 'submit' }, children) },
    '../../../../lib/write-result': writeResult,
  });
  const props = (data, updated_at) => ({ candidate: { id: candidate, company_id: company, ...data, updated_at } });
  let view;
  await act(async () => { view = TestRenderer.create(React.createElement(CandidateDetailsForm, props(before, OLD))); });
  t.after(() => act(() => view.unmount()));
  const values = () => Object.fromEntries(view.root.findAllByType('input').map(i => [i.props.name, i.props.value]));
  return {
    values,
    type: async data => { for (const [name, value] of Object.entries(data)) await act(async () => view.root.findByProps({ name }).props.onChange({ target: { value } })); },
    submit: () => act(async () => { React.startTransition(() => view.root.findByType('form').props.action(form(values()))); }),
    refresh: (data, stamp) => act(async () => view.update(React.createElement(CandidateDetailsForm, props(data, stamp)))),
    text: role => view.root.findAllByProps({ role }).map(p => p.children.join('')),
    form: () => view.root.findByType('form'),
  };
}

test('formularz: obecne dane, a po nieznanym wyniku wpisane dane i pamięć zostają aż do zapisu', async t => {
  const calls = [];
  const replies = [async () => { throw new TypeError(RAW); }, async () => ({ error: READ_ONLY, unknown: true }), async () => ({ saved: true, updatedAt: NEW }), async () => ({ error: FAILED })];
  const view = await mount(t, async (...args) => { calls.push(args); return replies.shift()(); });
  assert.deepEqual(view.values(), { first_name: 'Kandydat', last_name: 'Zpliku', email: '', phone: '' });
  await view.type(input);
  await view.submit();
  assert.deepEqual(view.text('alert'), [UNKNOWN]);
  assert.deepEqual(view.values(), input);
  let prevented = false;
  view.form().props.onReset({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented, 'React nie czyści pól po akcji');
  await view.submit();
  await view.submit();
  assert.deepEqual(view.text('status'), ['Dane kandydata są zapisane.']);
  assert.deepEqual(view.text('alert'), []);
  await view.submit();
  assert.deepEqual(view.text('alert'), [FAILED]);
  assert.deepEqual(view.values(), input);
  assert.deepEqual(calls.map(([c, k, stamp, state]) => [c, k, stamp, state]), [
    [company, candidate, OLD, {}], [company, candidate, OLD, afterLost],
    [company, candidate, OLD, { error: READ_ONLY, unknown: true }], [company, candidate, NEW, { saved: true, updatedAt: NEW }],
  ]);
});

test('odświeżenie karty w trakcie poprawki nie podmienia wersji, od której zaczęła się poprawka', async t => {
  const stamps = [];
  const view = await mount(t, async (_c, _k, stamp) => { stamps.push(stamp); return { error: FAILED }; });
  await view.type({ phone: '+48 600 100 200' });
  await view.refresh({ ...before, last_name: 'Zinnegookna' }, NEW);
  await view.submit();
  assert.deepEqual(stamps, [OLD]);
  assert.equal(view.values().last_name, 'Zpliku');
  assert.equal(view.values().phone, '+48 600 100 200');
});

// ---- karta kandydata
test('karta: formularz dla właściciela i rekrutera, brak dla roli tylko do odczytu', async () => {
  const stored = { id: candidate, company_id: company, ...before, updated_at: OLD, competency_access_cancelled_at: null };
  for (const canEdit of [true, false]) {
    const shown = [];
    const chain = data => { const q = { then: (ok, no) => Promise.resolve({ data, error: null }).then(ok, no), maybeSingle: async () => ({ data: stored, error: null }) };
      for (const name of ['select', 'eq', 'gt', 'in', 'order', 'limit', 'range']) q[name] = () => q; return q; };
    const up = '../../../../../lib/';
    const Page = load(DIR + '[candidateId]/page.tsx', {
      'next/link': { __esModule: true, default: ({ children, href }) => React.createElement('a', { href }, children) }, 'next/navigation': navigation,
      [up + 'company-access']: { companyAccess: async () => ({ client: { from: () => chain([]) }, canEdit, company: { owner_id: 'x' }, user: { id: 'y' } }) },
      [up + 'application-withdrawal']: applicationWithdrawal, [up + 'screening-closed']: screeningClosed, [up + 'recruitment-status']: recruitmentStatus,
      '../forms': { AssignmentForm: () => null, CandidateDetailsForm: props => { shown.push(props); return null; } },
    }).default;
    renderToStaticMarkup(await Page({ params: Promise.resolve({ companyId: company, candidateId: candidate }) }));
    assert.deepEqual(shown, canEdit ? [{ candidate: { id: candidate, company_id: company, ...before, updated_at: OLD } }] : []);
  }
});
