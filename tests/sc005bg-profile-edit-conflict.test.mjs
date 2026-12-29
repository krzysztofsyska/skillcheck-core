// ROADMAP R0 SC-005bg (issue #1125): zapis profilu firmy nie nadpisuje po cichu zmiany z innego okna. Prawdziwy formularz
// wysyła prawdziwą akcję; prawdziwy klient Supabase z atrapą fetch. Role, inna firma i równoczesne zapisy na prawdziwej bazie:
// tests/sc005bg-profile-edit-conflict-database.test.mjs. Dane syntetyczne.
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
const company = 'aaaaaaaa-1111-4222-8333-444444444444';
const OLD = '2026-12-28T10:00:00.123456+00:00', NEW = '2026-12-28T10:05:00.654321+00:00', NEWEST = '2026-12-28T10:05:00.654322+00:00';
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/';
const navigation = createRequire(import.meta.url)('next/navigation');

const before = { industry: 'Handel', description: 'Stary opis', work_environment: null, company_values: ['Jakość'] };
const typed = { industry: ' IT ', description: 'Nowy\r\nopis', work_environment: '', company_values: 'Jakość\r\n\r\nSpokój' };
const input = { industry: 'IT', description: 'Nowy\r\nopis', work_environment: '', company_values: ['Jakość', 'Spokój'] };

const CHECK = 'Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Profil firmy, czy zmiany są zapisane.';
const UNKNOWN = `Nie wiemy, czy profil firmy został zapisany. Dane pozostały w formularzu. ${CHECK}`;
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const NOT_SAVED = 'Zmiany nie zostały zapisane.';
const FAILED = 'Nie udało się zapisać profilu.';
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${CHECK}`;
const changed = tail => `Profil firmy zmienił się po otwarciu tej strony. ${tail} Otwórz stronę firmy w nowej karcie, porównaj sekcję Profil firmy z tekstem wpisanym tutaj i w nowej karcie wprowadź swoje poprawki.`;
const unchecked = tail => `Nie udało się sprawdzić aktualnych danych profilu firmy. ${tail}`;

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });
// Tak odpowiada PostgREST, gdy zapis z prośbą o jeden wiersz nie trafił w żaden.
const zeroRows = json(406, { code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: RAW });
const row = (data, updated_at) => json(200, [{ ...data, updated_at }]);
const written = stamp => json(200, { company_id: company, updated_at: stamp });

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

// Jedno okno przeglądarki: formularz otwarty z danym profilem. Kolejne odpowiedzi bazy w `replies`, żądania w `requests`.
const { act } = TestRenderer;
async function openWindow(t, profile, { canEdit = true, broken = [] } = {}) {
  const requests = [], revalidated = [], replies = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target));
      assert.equal(url.pathname, '/rest/v1/company_profiles');
      requests.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(init.body) : null });
      return (replies.shift() ?? assert.fail('niepotrzebne żądanie'))();
    } },
  });
  const actions = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation,
    '../../../lib/action-access': realAccess, '../../../lib/company-access': { companyAccess: async () => ({ client, canEdit }) },
    '../../../lib/position-fields': positionFields, '../../../lib/requirement-flags': requirementFlags, '../../../lib/write-result': writeResult,
  });
  // Zerwane połączenie przeglądarki z serwerem: zapis mógł dojść, odpowiedź nie wraca.
  const saveProfile = async (...args) => { const result = await actions.saveProfile(...args); const error = broken.shift(); if (error) throw error; return result; };
  const { ProfileForm } = load(DIR + 'forms.tsx', {
    react: React, 'next/navigation': navigation, './actions': { ...actions, saveProfile },
    '../../components/submit-button': { SubmitButton: ({ children }) => React.createElement('button', { type: 'submit' }, children) },
    '../../../lib/position-fields': positionFields, '../../../lib/write-result': writeResult,
  });
  const element = value => React.createElement(ProfileForm, { companyId: company, profile: value });
  const stored = value => value && { company_id: company, website: null, size_band: null, created_at: OLD, ...value };
  let view;
  await act(async () => { view = TestRenderer.create(element(stored(profile))); });
  t.after(() => act(() => view.unmount()));
  const field = name => view.root.find(node => typeof node.type === 'string' && node.props.name === name);
  const values = () => Object.fromEntries(Object.keys(typed).map(name => [name, field(name).props.value ?? '']));
  const texts = role => view.root.findAllByProps({ role }).map(p => p.children.join(''));
  return {
    requests, revalidated, values,
    type: async data => { for (const [name, value] of Object.entries(data)) await act(async () => field(name).props.onChange({ target: { value } })); },
    save: async (...next) => {
      replies.push(...next);
      const data = new FormData();
      for (const [k, v] of Object.entries(values())) data.set(k, v);
      await act(async () => { React.startTransition(() => view.root.findByType('form').props.action(data)); });
      assert.equal(replies.length, 0, 'nieużyta odpowiedź bazy');
      return { alerts: texts('alert'), status: texts('status') };
    },
    refresh: value => act(async () => view.update(element(stored(value)))),
    writes: () => requests.filter(r => r.method !== 'GET').length,
  };
}
const SAVED = { alerts: [], status: ['Zapisano.'] };
const shows = text => ({ alerts: [text], status: [] });
const opened = { ...before, updated_at: OLD };

test('zapis: filtr firmy i wersji co do mikrosekundy; kolejna poprawka z tego samego okna idzie od wersji z odpowiedzi', async t => {
  const w = await openWindow(t, opened);
  await w.type(typed);
  assert.deepEqual(await w.save(written(NEW)), SAVED);
  assert.deepEqual(await w.save(written(NEWEST)), SAVED);
  assert.deepEqual(w.requests.map(r => [r.method, r.body, Object.fromEntries(r.url.searchParams)]), [OLD, NEW].map(stamp =>
    ['PATCH', input, { company_id: `eq.${company}`, updated_at: `eq.${stamp}`, select: 'updated_at' }]));
  assert.deepEqual(w.revalidated, Array(2).fill(`/dashboard/${company}`));
});

// Każde pole osobno: różnica w jednym wystarcza, żeby to był konflikt.
const others = { industry: 'Handel', description: null, work_environment: 'Biuro', company_values: ['Spokój', 'Jakość'] };
for (const [name, replies, first, after] of [
  ...Object.entries(others).map(([key, value]) => [`zmiana z innego okna (${key})`, [zeroRows, row({ ...input, [key]: value }, NEW)], changed(NOT_SAVED), later(changed(RETRY))]),
  ['prawo edycji odebrane w trakcie', [zeroRows, row(input, OLD)], READ_ONLY, READ_ONLY],
  ['błąd odczytu po zapisie bez wiersza', [zeroRows, rejected('57014', 500)], unchecked(NOT_SAVED), later(unchecked(RETRY))],
  ['profil niewidoczny', [zeroRows, json(200, [])], FAILED, later(RETRY)],
]) test(`${name}: prawdziwy powód, także po nieznanym wyniku, a tekst zostaje`, async t => {
  for (const lost of [false, true]) {
    const w = await openWindow(t, opened);
    await w.type(typed);
    if (lost) assert.deepEqual(await w.save(throws), shows(UNKNOWN));
    assert.deepEqual(await w.save(...replies), shows(lost ? after : first));
    assert.deepEqual(w.values(), typed);
    assert.equal(w.writes(), lost ? 2 : 1);
    assert.deepEqual(w.revalidated, []);
    assert.deepEqual(Object.fromEntries(w.requests.at(-1).url.searchParams), { select: 'industry,description,work_environment,company_values,updated_at', company_id: `eq.${company}` });
  }
});

test('tylko odczyt: odmowa bez żadnego żądania zapisu', async t => {
  const w = await openWindow(t, opened, { canEdit: false });
  await w.type(typed);
  assert.deepEqual(await w.save(), shows(READ_ONLY));
  assert.deepEqual(w.requests, []);
});

test('ponowienie po zerwanym połączeniu: te same dane są już w bazie, więc wynik to „Zapisano”, a dalej idzie nowa wersja', async t => {
  const w = await openWindow(t, opened, { broken: [new TypeError(RAW)] });
  await w.type(typed);
  assert.deepEqual(await w.save(written(NEW)), shows(UNKNOWN));
  assert.deepEqual(w.values(), typed);
  // Inny zapis końców wierszy i brak wartości zamiast pustego tekstu to te same dane.
  assert.deepEqual(await w.save(zeroRows, row({ ...input, description: 'Nowy\nopis', work_environment: null }, NEW)), SAVED);
  assert.deepEqual(await w.save(written(NEWEST)), SAVED);
  assert.deepEqual(w.requests.filter(r => r.method === 'PATCH').map(r => r.url.searchParams.get('updated_at')), [OLD, OLD, NEW].map(s => `eq.${s}`));
});

test('odświeżenie danych strony nie podmienia ani wersji, ani pól', async t => {
  const w = await openWindow(t, opened);
  await w.type({ industry: 'IT' });
  await w.refresh({ ...before, description: 'Opis z innego okna', updated_at: NEW });
  assert.deepEqual(w.values(), { industry: 'IT', description: 'Stary opis', work_environment: '', company_values: 'Jakość' });
  for (let i = 0; i < 2; i++) assert.deepEqual(await w.save(zeroRows, row({ ...before, description: 'Opis z innego okna' }, NEW)), shows(changed(NOT_SAVED)));
  assert.deepEqual(w.requests.filter(r => r.method === 'PATCH').map(r => r.url.searchParams.get('updated_at')), [`eq.${OLD}`, `eq.${OLD}`]);
});

test('strona otwarta bez profilu: nic nie jest wysyłane do zapisu, a profil utworzony w tym czasie nie ginie', async t => {
  const w = await openWindow(t, null);
  await w.type(typed);
  assert.deepEqual(await w.save(json(200, [])), shows(FAILED));
  assert.deepEqual(await w.save(row(before, NEW)), shows(changed(NOT_SAVED)));
  assert.deepEqual(w.values(), typed);
  assert.deepEqual(await w.save(row(input, NEW)), SAVED);
  assert.equal(w.writes(), 0);
  assert.deepEqual(await w.save(written(NEWEST)), SAVED);
  assert.equal(w.requests.at(-1).url.searchParams.get('updated_at'), `eq.${NEW}`);
});
