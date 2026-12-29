// ROADMAP R0 SC-005be (issue #1107): zapis stanowiska nie nadpisuje po cichu zmiany z innego okna. Akcja, formularz i strona
// wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Role, inna firma i równoczesne zapisy na prawdziwej bazie:
// tests/sc005be-position-edit-conflict-database.test.mjs. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import * as React from 'react';
import TestRenderer from 'react-test-renderer';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as writeResult from '../lib/write-result.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const company = 'aaaaaaaa-1111-4222-8333-444444444444', position = 'bbbbbbbb-1111-4222-8333-444444444444';
const OLD = '2026-12-28T10:00:00.123456+00:00', NEW = '2026-12-28T10:05:00.654321+00:00';
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/';
const navigation = createRequire(import.meta.url)('next/navigation');

const behaviors = level => positionFields.behaviorAreas.map(([, label]) => `${label}: ${level}`);
const before = { title: 'Analityk', description: null, tasks: ['Analiza'], kpis: ['Terminowość'], autonomy_level: 3, required_competencies: ['SQL'], required_behaviors: behaviors('Standardowy') };
const input = { ...before, title: 'Analityk danych', description: 'Raporty', tasks: ['Analiza', 'Raport'] };
const typed = { title: ' Analityk danych ', description: 'Raporty', tasks: 'Analiza\nRaport', kpis: 'Terminowość', autonomy_level: '3', required_competencies: 'SQL',
  ...Object.fromEntries(positionFields.behaviorAreas.map(([key]) => [key, 'Standardowy'])) };

const UNKNOWN = 'Nie wiemy, czy zmiany stanowiska zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego stanowiska, czy zmiany są zapisane.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const NOT_SAVED = 'Zmiany nie zostały zapisane.';
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${UNKNOWN}`;
const gone = tail => `Tego stanowiska nie można teraz edytować: nie jest już dostępne. ${tail}`;
const changed = tail => `To stanowisko zmieniło się po otwarciu tej strony. ${tail} Otwórz to stanowisko w nowej karcie, porównaj je z tekstem wpisanym tutaj i w nowej karcie wprowadź swoje poprawki.`;
const unchecked = tail => `Nie udało się sprawdzić aktualnych danych stanowiska. ${tail}`;
const afterLost = { error: UNKNOWN, unknown: true };
const savedUrl = stamp => `/dashboard/${company}/positions/${position}?saved=1&v=${encodeURIComponent(stamp)}`;

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });
// Tak odpowiada PostgREST, gdy zapis z prośbą o jeden wiersz nie trafił w żaden.
const zeroRows = json(406, { code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'Cannot coerce the result to a single JSON object' });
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
const redirectUrl = error => { assert.match(String(error.digest), /^NEXT_REDIRECT;/, error); return error.digest.split(';').slice(2, -2).join(';'); };

// SC-005bd: przed zapisem akcja czyta stanowisko (first) i, gdy coś się zmienia, aktualne analizy CV (tu: brak).
async function run({ first = row(before, OLD), state = {}, write = json(200, { id: position, updated_at: NEW }), read = () => assert.fail('niepotrzebny odczyt'), canEdit = true, values = typed, opened = { id: position, updatedAt: OLD } } = {}) {
  const requests = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target)), method = init?.method ?? 'GET';
      requests.push({ method, url, body: init?.body ? JSON.parse(init.body) : null });
      if (url.pathname === '/rest/v1/screening_analysis_versions') { assert.equal(method, 'GET'); return json(200, [])(); }
      assert.equal(url.pathname, '/rest/v1/positions');
      if (method !== 'GET') return write();
      return requests.length === 1 ? first() : read();
    } },
  });
  const actions = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation,
    '../../../lib/action-access': realAccess, '../../../lib/company-access': { companyAccess: async () => ({ client, canEdit }) },
    '../../../lib/position-fields': positionFields, '../../../lib/requirement-flags': requirementFlags, '../../../lib/write-result': writeResult,
  });
  let result;
  try { result = await actions.savePosition(company, opened, state, form(values)); } catch (error) { result = { redirect: redirectUrl(error) }; }
  return { result, requests, revalidated, writes: requests.filter(r => r.method !== 'GET').length };
}

test('zapis: filtr firmy, stanowiska i wersji co do mikrosekundy, a po zapisie strona dostaje nową wersję', async () => {
  const { result, requests, revalidated } = await run();
  assert.deepEqual(result, { redirect: savedUrl(NEW) });
  assert.equal(requests.length, 3);
  const { method, url, body } = requests[2];
  assert.equal(method, 'PATCH');
  assert.deepEqual(body, input);
  assert.deepEqual(Object.fromEntries(url.searchParams), { company_id: `eq.${company}`, id: `eq.${position}`, updated_at: `eq.${OLD}`, select: 'id,updated_at' });
  assert.deepEqual(revalidated, [`/dashboard/${company}`]);
});

test('nowe stanowisko: bez zmian, także gdy baza odpowie zerem wierszy', async () => {
  const { result, requests } = await run({ opened: null, write: json(201, { id: position, updated_at: NEW }) });
  assert.deepEqual(result, { redirect: `/dashboard/${company}/positions/${position}?saved=1` });
  assert.deepEqual(requests.map(r => [r.method, r.body]), [['POST', { ...input, company_id: company }]]);
  const empty = await run({ opened: null, write: zeroRows });
  assert.equal(empty.result.unknown, true);
  assert.equal(empty.requests.length, 1);
});

test('odczyt po zapisie bez wiersza filtruje firmę i stanowisko', async () => {
  const { requests } = await run({ write: zeroRows, read: row(before, NEW) });
  assert.equal(requests.length, 4);
  for (const { url } of [requests[0], requests[3]]) assert.deepEqual(Object.fromEntries(url.searchParams), {
    select: 'title,description,tasks,kpis,autonomy_level,required_competencies,required_behaviors,updated_at', company_id: `eq.${company}`, id: `eq.${position}` });
});

// Każde pole osobno: różnica w jednym wystarcza, żeby to był konflikt.
const others = { title: 'Inny', description: null, tasks: ['Raport', 'Analiza'], kpis: [], autonomy_level: 4, required_competencies: ['SQL', 'Python'], required_behaviors: behaviors('Wysoki') };
for (const [name, options, first, after, sent] of [
  ...Object.entries(others).map(([key, value]) => [`zmiana z innego okna (${key})`, { write: zeroRows, read: row({ ...input, [key]: value }, NEW) }, changed(NOT_SAVED), later(changed(RETRY)), 1]),
  ['stanowisko niewidoczne', { write: zeroRows, read: json(200, []) }, gone(NOT_SAVED), gone(RETRY), 1],
  ['prawo edycji odebrane w trakcie', { write: zeroRows, read: row(input, OLD) }, READ_ONLY, READ_ONLY, 1],
  ['błąd odczytu po zapisie bez wiersza', { write: zeroRows, read: rejected('57014', 500) }, unchecked(NOT_SAVED), later(unchecked(RETRY)), 1],
  ['tylko odczyt', { canEdit: false }, READ_ONLY, READ_ONLY, 0],
]) test(`${name}: prawdziwy powód, także po nieznanym wyniku`, async () => {
  for (const [state, expected] of [[{}, { error: first }], [afterLost, { error: after, unknown: true }]]) {
    const { result, writes, revalidated } = await run({ ...options, state });
    assert.deepEqual(result, expected);
    assert.equal(writes, sent);
    assert.deepEqual(revalidated, []);
  }
});

test('ponowienie po zgubionej odpowiedzi: te same dane są już w bazie, więc wynik to zapisane z nową wersją', async () => {
  for (const description of ['Raporty', null]) {
    const { result, writes, revalidated } = await run({ state: afterLost, values: { ...typed, description: description ?? '' }, write: zeroRows, read: row({ ...input, description }, NEW) });
    assert.deepEqual(result, { redirect: savedUrl(NEW) });
    assert.equal(writes, 1);
    assert.deepEqual(revalidated, [`/dashboard/${company}`]);
  }
});

// ---- formularz
const { act } = TestRenderer;
const stored = (data, updated_at) => ({ id: position, company_id: company, status: 'active', created_at: OLD, ...data, updated_at });
function formsModule(savePosition) {
  const none = () => assert.fail('inna akcja');
  return load(DIR + 'forms.tsx', {
    react: React, 'next/navigation': navigation, './actions': { savePosition, saveProfile: none, createRecruitment: none },
    '../../components/submit-button': { SubmitButton: ({ children }) => React.createElement('button', { type: 'submit' }, children) },
    '../../../lib/position-fields': positionFields, '../../../lib/write-result': writeResult,
  });
}
async function mount(t, element) {
  let view;
  await act(async () => { view = TestRenderer.create(element); });
  t.after(() => act(() => view.unmount()));
  const field = name => view.root.find(node => typeof node.type === 'string' && node.props.name === name);
  const values = () => Object.fromEntries(Object.keys(typed).map(name => [name, field(name).props.value]));
  return {
    values,
    type: async data => { for (const [name, value] of Object.entries(data)) await act(async () => field(name).props.onChange({ target: { value } })); },
    submit: () => act(async () => { React.startTransition(() => view.root.findByType('form').props.action(form(values()))); }),
    render: next => act(async () => view.update(next)),
    alerts: () => view.root.findAllByProps({ role: 'alert' }).map(p => p.children.join('')),
  };
}

test('formularz: po konflikcie tekst zostaje, a ponowienie i odświeżenie strony nie podmieniają wersji ani pól', async t => {
  const calls = [];
  const { PositionForm } = formsModule(async (...args) => { calls.push(args.slice(0, 2)); return { error: changed(NOT_SAVED) }; });
  const element = (data, stamp) => React.createElement(PositionForm, { companyId: company, position: stored(data, stamp) });
  const view = await mount(t, element(before, OLD));
  await view.type({ title: 'Mój tytuł' });
  await view.submit();
  assert.deepEqual(view.alerts(), [changed(NOT_SAVED)]);
  // Na przykład oznaczenie wymagania na tej samej stronie odświeża jej dane.
  await view.render(element({ ...before, tasks: ['Zadanie z innego okna'] }, NEW));
  assert.equal(view.values().title, 'Mój tytuł');
  assert.equal(view.values().tasks, 'Analiza');
  await view.submit();
  assert.deepEqual(calls, Array(2).fill([company, { id: position, updatedAt: OLD }]));
});

test('formularz: zerwane połączenie przy edycji to wynik nieznany z tekstem w polach, a przekierowanie idzie dalej', async t => {
  const states = [];
  const replies = [async () => { throw new TypeError(RAW); }, async () => ({ error: READ_ONLY, unknown: true })];
  const { PositionForm } = formsModule(async (_company, _opened, state) => { states.push(state); return replies.shift()(); });
  const view = await mount(t, React.createElement(PositionForm, { companyId: company, position: stored(before, OLD) }));
  await view.type({ tasks: 'Moje zadanie' });
  await view.submit();
  assert.deepEqual(view.alerts(), [UNKNOWN]);
  assert.equal(view.values().tasks, 'Moje zadanie');
  await view.submit();
  assert.deepEqual(states, [{}, afterLost]);

  let reducer;
  const captured = load(DIR + 'forms.tsx', { react: { ...React, useActionState: action => { reducer = action; return [{}, () => {}]; } }, 'next/navigation': navigation,
    './actions': { savePosition: async () => navigation.redirect(savedUrl(NEW)) }, '../../components/submit-button': { SubmitButton: () => null },
    '../../../lib/position-fields': positionFields, '../../../lib/write-result': writeResult });
  await mount(t, React.createElement(captured.PositionForm, { companyId: company, position: stored(before, OLD) }));
  await assert.rejects(reducer({}, form(typed)), error => redirectUrl(error) === savedUrl(NEW));
});

test('formularz nowego stanowiska wysyła akcję bez wersji', async t => {
  const calls = [];
  const { PositionForm } = formsModule(async (...args) => { calls.push(args.slice(0, 3)); return {}; });
  const view = await mount(t, React.createElement(PositionForm, { companyId: company }));
  await view.submit();
  assert.deepEqual(calls, [[company, null, {}]]);
});

// ---- strona: po własnym zapisie formularz zaczyna od nowej wersji, więc kolejna poprawka nie jest fałszywym konfliktem
test('strona: po udanym zapisie kolejna poprawka idzie od nowej wersji, a zwykłe odświeżenie nie czyści formularza', async t => {
  const calls = [];
  const { PositionForm } = formsModule(async (_company, opened) => { calls.push(opened.updatedAt); return {}; });
  let current = stored(before, OLD);
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: current, error: null }) };
  const up = '../../../../../lib/';
  const Page = load(DIR + 'positions/[positionId]/page.tsx', {
    'next/link': { __esModule: true, default: ({ children }) => React.createElement('a', {}, children) }, 'next/navigation': navigation,
    [up + 'company-access']: { companyAccess: async () => ({ client: { from: () => query }, company: { name: 'Firma' }, canEdit: true }) },
    [up + 'candidate-report']: { loadRequirementFlags: async () => [] }, [up + 'requirement-flags']: requirementFlags,
    '../../forms': { PositionForm }, './requirement-marks': { RequirementMarks: () => null },
  }).default;
  const page = searchParams => Page({ params: Promise.resolve({ companyId: company, positionId: position }), searchParams: Promise.resolve(searchParams) });
  const view = await mount(t, await page({}));
  await view.type({ title: 'Wpisany' });
  current = stored(input, NEW);
  await view.render(await page({}));
  await view.submit();
  assert.equal(view.values().title, 'Wpisany');
  await view.render(await page({ saved: '1', v: NEW }));
  assert.equal(view.values().title, input.title);
  await view.submit();
  assert.deepEqual(calls, [OLD, NEW]);
});
