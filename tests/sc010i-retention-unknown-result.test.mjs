// ROADMAP R0 SC-010i (issue #1000): po zerwanym połączeniu albo odpowiedzi 5xx zasady przechowywania i potwierdzenie
// rekordów tej samej osoby mogą już być w bazie, więc bez kodu odmowy nie wolno pisać, że czynność się nie udała.
// Stan formularza niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu.
// Akcje, formularze, lib/company-access.ts, lib/erasure-preview.ts i lib/write-result.ts wykonywane naprawdę;
// prawdziwy klient Supabase z atrapą fetch. Atrapy: sesja i useActionState. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as preview from '../lib/erasure-preview.ts';
import * as polishDates from '../lib/polish-date-time.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1), candidateId = uuid(2), ownerId = uuid(3), otherId = uuid(4), requestKey = uuid(7);
const RAW = 'synthetic raw database message';
const OWNER_ONLY = 'Ta czynność jest dostępna wyłącznie właścicielowi firmy.';
const TEMPORARY = 'Nic nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
const FAILED = 'Nie udało się wykonać czynności. Odśwież stronę i spróbuj ponownie.';
const CHANGED = 'Dane zmieniły się. Odśwież stronę i ponów czynność.';
const MISSING = 'Podgląd retencji nie jest jeszcze dostępny w tym środowisku.';
const LATER = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const REPEAT = 'Możesz ponowić zapis bez zmiany formularza: jeśli poprzedni się udał, drugi nie powstanie. Możesz też to najpierw sprawdzić.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const dir = 'app/dashboard/[companyId]/candidates/[candidateId]/retention/';
function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}
const navigation = createRequire(import.meta.url)('next/navigation');

function formOf(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const commands = {
  saveRetentionPolicy: {
    rpc: 'configure_candidate_retention_policy',
    form: { revision: '3', request_key: requestKey, enabled_candidate: 'on', trigger_candidate: 'record_created', duration_candidate: '30', hold_candidate: '7' },
    payload: { target_company: companyId, expected_revision: 3, request_key: requestKey,
      policy_rules: [{ data_class: 'candidate', trigger_event: 'record_created', duration_days: 30, hold_review_days: 7 }] },
    unknown: 'Nie wiemy, czy zasady przechowywania zostały zapisane.',
    check: 'Zanotuj zmiany, odśwież stronę i sprawdź, czy widać je w części „Zasady przechowywania”.',
    saved: { saved: 'Zapisano zasady przechowywania. Nie usunięto żadnych danych.', revision: 4 },
    invalid: [
      ['brak kategorii', { enabled_candidate: '' }, 'Uzupełnij co najmniej jedną kategorię danych.'],
      ['zły okres', { duration_candidate: '0' }, 'Podaj okresy od 1 do 999999 dni.'],
      ['zła wersja', { revision: 'x' }, 'Odśwież stronę i spróbuj ponownie.'],
      ['zły klucz', { request_key: 'x' }, 'Ponów zapis formularza.'],
    ],
    component: 'PolicyForm', props: { companyId, candidateId, revision: 3, rules: [] },
  },
  confirmSubject: {
    rpc: 'confirm_erasure_subject',
    form: { revision: '3', request_key: requestKey, confirmed: 'on', candidate_ids: otherId },
    payload: { target_candidate: candidateId, candidate_ids: [candidateId, otherId], expected_revision: 3, request_key: requestKey },
    unknown: 'Nie wiemy, czy potwierdzenie zakresu osoby zostało zapisane.',
    check: 'Zanotuj wybrane rekordy, odśwież stronę i sprawdź listę „Wybrane dodatkowe rekordy”. Gdy potwierdzasz tylko bieżący rekord, przygotuj podgląd „Wszystkie potwierdzone rekordy osoby”: odpowiedź „Najpierw potwierdź rekordy tej samej osoby” oznacza, że nic nie zapisano.',
    saved: { saved: 'Zapisano potwierdzenie tożsamości rekordów. Nie połączono ani nie usunięto danych.', revision: 4 },
    invalid: [
      ['brak potwierdzenia', { confirmed: '' }, 'Potwierdź, że wybrane rekordy dotyczą tej samej osoby.'],
      ['zły rekord', { candidate_ids: 'x' }, 'Wybierz od 1 do 100 rekordów.'],
      ['zła wersja', { revision: 'x' }, 'Odśwież stronę i spróbuj ponownie.'],
      ['zły klucz', { request_key: 'x' }, 'Ponów zapis formularza.'],
    ],
    component: 'SubjectForm', props: { companyId, candidateId, revision: 3 },
  },
};

const unknownReplies = {
  'zerwane połączenie': lost,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '400 z pustym kodem': coded(400, ''),
  '08006': coded(503, '08006'),
  '200 bez wyniku': json(200, null),
};
// PT401, PT404, PT409 i PT422 zgłaszają funkcje w bazie; PGRST202 to brak funkcji; reszta to typowe odmowy bazy.
const refusals = {
  PT401: [401, FAILED], PT404: [404, FAILED], PT409: [409, CHANGED], PT422: [422, FAILED], '42501': [403, FAILED],
  '23505': [409, FAILED], '55000': [400, FAILED], P0001: [400, FAILED], '57014': [500, FAILED], PGRST202: [404, MISSING],
};
const readFailures = { '57014': coded(500, '57014'), 'bez kodu': json(500, { message: RAW }) };

/** Akcje na prawdziwym kliencie. `reads`: funkcja to odpowiedź HTTP, inna wartość to wiersz. Każdy zapis jest rejestrowany. */
function setup({ reads = {}, reply = json(200, uuid(20)), userId = ownerId } = {}) {
  const rows = { companies: { id: companyId, owner_id: ownerId }, company_members: { role: 'recruiter' }, candidates: { id: candidateId }, ...reads };
  const writes = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.startsWith('/rest/v1/rpc/')) { writes.push([pathname.slice('/rest/v1/rpc/'.length), JSON.parse(init.body)]); return reply(); }
      assert.equal(init?.method ?? 'GET', 'GET', pathname);
      const value = rows[pathname.slice('/rest/v1/'.length)];
      assert.notEqual(value, undefined, pathname);
      return typeof value === 'function' ? value() : json(200, value === null ? [] : [value])();
    } },
  });
  client.auth.getUser = async () => ({ data: { user: { id: userId } }, error: null });
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const actions = load(dir + 'actions.ts', { '../../../../../../lib/company-access': access, '../../../../../../lib/erasure-preview': preview });
  return { actions, writes };
}
async function run(name, { previous = {}, form = {}, ...options } = {}) {
  const { actions, writes } = setup(options);
  const result = await actions[name](companyId, candidateId, previous, formOf({ ...commands[name].form, ...form }));
  assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
  return { result, writes };
}

for (const [name, command] of Object.entries(commands)) {
  const write = [[command.rpc, command.payload]];
  const unknownState = { error: `${command.unknown} ${REPEAT} ${command.check}`, unknown: true };
  const reminder = text => ({ error: `${text} ${LATER} ${command.check}`, unknown: true });
  // Liczy się pole `unknown`, nie treść poprzedniego komunikatu.
  const afterUnknown = [['po wyniku nieznanym', unknownState], ['po kolejnej nieudanej próbie', { error: 'inny komunikat', unknown: true, revision: 3 }]];

  for (const [reply, answer] of Object.entries(unknownReplies)) for (const [label, previous] of [['pierwsza próba', {}], ...afterUnknown]) {
    test(`${name}: ${reply}, ${label}, to wynik nieznany, zapis wysłany raz`, async () => {
      assert.deepEqual(await run(name, { previous, reply: answer }), { result: unknownState, writes: write });
    });
  }

  for (const [code, [status, today]] of Object.entries(refusals)) {
    test(`${name}: odmowa ${code} bez wcześniejszego wyniku nieznanego — dotychczasowy tekst`, async () => {
      for (const previous of [{}, { error: FAILED }, command.saved]) {
        assert.deepEqual(await run(name, { previous, reply: coded(status, code) }), { result: { error: today }, writes: write });
      }
    });
    for (const [label, previous] of afterUnknown) test(`${name}: odmowa ${code}, ${label} — wcześniejsza próba mogła się udać`, async () => {
      assert.deepEqual(await run(name, { previous, reply: coded(status, code) }),
        { result: reminder(code === 'PGRST202' ? MISSING : RETRY_REFUSED), writes: write });
    });
  }

  for (const [label, form, text] of command.invalid) test(`${name}: ${label} — bez zapisu, po wyniku nieznanym z przypomnieniem`, async () => {
    assert.deepEqual(await run(name, { form }), { result: { error: text }, writes: [] });
    for (const [, previous] of afterUnknown) assert.deepEqual(await run(name, { form, previous }), { result: reminder(text), writes: [] });
  });

  for (const table of ['companies', 'company_members', 'candidates']) for (const [code, failure] of Object.entries(readFailures)) {
    test(`${name}: błąd odczytu ${table} (${code}) — bez zapisu, po wyniku nieznanym zostaje wynik nieznany`, async () => {
      const reads = { [table]: failure };
      assert.deepEqual(await run(name, { reads }), { result: { error: TEMPORARY }, writes: [] });
      for (const [, previous] of afterUnknown) assert.deepEqual(await run(name, { reads, previous }), { result: unknownState, writes: [] });
    });
  }

  for (const [label, options] of [['osoba niebędąca właścicielem', { userId: uuid(9) }], ['brak kandydata', { reads: { candidates: null } }]]) {
    test(`${name}: ${label} — sama odmowa, ale formularz pamięta wynik nieznany`, async () => {
      assert.deepEqual(await run(name, options), { result: { error: OWNER_ONLY }, writes: [] });
      for (const [, previous] of afterUnknown) assert.deepEqual(await run(name, { ...options, previous }), { result: { error: OWNER_ONLY, unknown: true }, writes: [] });
    });
  }

  test(`${name}: sukces kasuje wynik nieznany, komunikat jak dotąd`, async () => {
    for (const previous of [{}, ...afterUnknown.map(([, state]) => state)]) {
      assert.deepEqual(await run(name, { previous }), { result: command.saved, writes: write });
    }
  });

  // Prawdziwy formularz: obsługa wysyłki z useKeyedAction owija prawdziwą akcję.
  test(`${name}: formularz niesie wynik nieznany od utraty połączenia z serwerem aż do udanego zapisu`, async () => {
    let submit, act;
    const forms = load(dir + 'forms.tsx', {
      react: { ...React, useActionState(callback) { submit = callback; return [{}, () => {}, false]; } },
      'next/navigation': navigation, './actions': { [name]: (...args) => act(...args) },
      '../../../retention/forms': { ErasureAuthorization: () => null },
      '../../../../../../lib/erasure-preview': preview, '../../../../../../lib/polish-date-time': polishDates,
    });
    renderToStaticMarkup(React.createElement(forms[command.component], command.props));
    const keys = [], all = [];
    const step = async (state, options, form = {}) => {
      const { actions, writes } = setup(options);
      act = options.offline ? lost : actions[name];
      const data = formOf({ ...command.form, ...form });
      const result = await submit(state, data);
      keys.push(data.get('request_key')); all.push(...writes);
      return result;
    };
    const [, badForm, badText] = command.invalid[0];
    let state = await step({}, { offline: true });
    assert.deepEqual(state, { error: `Nie otrzymano potwierdzenia zapisu. ${unknownState.error}`, unknown: true, revision: undefined });
    state = await step(state, {}, badForm);
    assert.deepEqual(state, { ...reminder(badText), revision: undefined });
    state = await step(state, { reads: { candidates: readFailures['57014'] } });
    assert.deepEqual(state, { ...unknownState, revision: undefined });
    state = await step(state, { reply: coded(409, 'PT409') });
    assert.deepEqual(state, { ...reminder(RETRY_REFUSED), revision: undefined });
    assert.equal(keys[2], keys[3], 'ta sama treść zachowuje klucz żądania, na którym stoi rada o ponowieniu');
    state = await step(state, {});
    assert.deepEqual(state, command.saved);
    assert.equal(all.length, 2);
    state = await step(state, { reply: coded(409, 'PT409') });
    assert.deepEqual(state, { error: CHANGED, revision: 4 });
  });
}

test('miejsca wskazane w radach istnieją na ekranie, a podgląd niepotwierdzonej osoby odpowiada cytowanym tekstem', async () => {
  const actions = { saveRetentionPolicy() {}, confirmSubject() {}, previewErasure() {}, searchSubjectCandidates() {} };
  const forms = load(dir + 'forms.tsx', { 'next/navigation': navigation, './actions': actions,
    '../../../retention/forms': { ErasureAuthorization: () => null },
    '../../../../../../lib/erasure-preview': preview, '../../../../../../lib/polish-date-time': polishDates });
  const html = renderToStaticMarkup(React.createElement(forms.RetentionWorkspace, { companyId, candidateId, policyRevision: 1, resolutionRevision: 1,
    rules: commands.saveRetentionPolicy.payload.policy_rules, selectedIds: [candidateId, otherId] }));
  assert.match(html, /<h2>Zasady przechowywania<\/h2>/);
  assert.match(html, /name="duration_candidate"[^>]*value="30"/);
  assert.match(html, /<h3>Wybrane dodatkowe rekordy \(1\)<\/h3>/);
  assert.match(html, /<option value="confirmed_subject">Wszystkie potwierdzone rekordy osoby<\/option>/);
  const s = setup({ reply: json(200, { id: null, revision: 0, candidate_ids: [], owner_current: false }) });
  assert.deepEqual(await s.actions.previewErasure(companyId, candidateId, {}, formOf({ scope_kind: 'confirmed_subject' })),
    { error: 'Najpierw potwierdź rekordy tej samej osoby.' });
});

test('previewErasure tylko czyta: nieudane wywołanie zachowuje dotychczasowy tekst', async () => {
  for (const [reply, today] of [[lost, FAILED], [coded(404, 'PGRST202'), MISSING], [coded(409, 'PT409'), CHANGED]]) {
    const { actions } = setup({ reply });
    assert.deepEqual(await actions.previewErasure(companyId, candidateId, {}, formOf({ scope_kind: 'candidate_record' })), { error: today });
  }
});
