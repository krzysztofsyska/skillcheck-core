// ROADMAP R0 SC-010k (issue #1030): po zerwanym połączeniu albo odpowiedzi 5xx zapis i wycofanie delegacji harmonogramu
// mogą już być w bazie, więc kolejna nieudana próba nie może mówić, że nic nie zmieniono.
// Stan formularza niesie `unknown` przez każdy kolejny nieudany wynik, aż do potwierdzonego zapisu.
// Akcje, formularze, panel, lib/company-access.ts, lib/retention-scheduler.ts i lib/write-result.ts wykonywane naprawdę;
// prawdziwy klient Supabase z atrapą fetch. Atrapy: sesja i useActionState. Dane syntetyczne, nic nie jest usuwane.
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
const companyId = uuid(1), ownerId = uuid(3), requestKey = uuid(7), delegationId = uuid(9);
const RAW = 'synthetic raw database message';
const OWNER_ONLY = 'Ta czynność jest dostępna wyłącznie właścicielowi firmy.';
const TEMPORARY = 'Nic nie zmieniono z powodu chwilowego błędu. Spróbuj ponownie.';
const FAILED = 'Nie udało się potwierdzić zmiany. Odśwież monitor i spróbuj ponownie.';
const CHANGED = 'Konfiguracja lub dane zmieniły się albo warunki uruchomienia nie są spełnione. Odśwież monitor przed ponowieniem.';
const MISSING = 'Harmonogram retencji nie jest jeszcze dostępny w tym środowisku.';
const LATER = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const dir = 'app/dashboard/[companyId]/retention/', up = '../../../../';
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
const lifecycle = load('lib/erasure-lifecycle.ts', { './erasure-preview': preview });
const scheduler = load('lib/retention-scheduler.ts', { './erasure-preview': preview });
const libs = { [up + 'lib/erasure-preview']: preview, [up + 'lib/erasure-lifecycle']: lifecycle, [up + 'lib/retention-scheduler']: scheduler };

function formOf(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
const schedule = { revision: 1, delegation_id: uuid(4), policy_revision: 2, execution_mode: 'suggest_only', max_batch: 25, revoked: false, owner_current: true,
  authorization_enabled: false, production_ready: false, blockers: [], last_tick_at: null, suggestions: 0, authorized: 0, holds: 0, blocked: 0, lag_seconds: null };

const commands = {
  configureSchedule: {
    rpc: 'configure_retention_schedule',
    form: { confirmed: 'on', execution_mode: 'suggest_only', expected_revision: '1', policy_revision: '2', max_batch: '25', request_key: requestKey },
    payload: { target_company: companyId, expected_revision: 1, policy_revision: 2, execution_mode: 'suggest_only', max_batch: 25, request_key: requestKey },
    unknown: 'Nie wiemy, czy zasady harmonogramu zostały zapisane. Automatyczne zatwierdzanie mogło już zostać włączone albo wyłączone. Możesz ponowić zapis bez zmian w formularzu: jeśli poprzedni się udał, drugi nie powstanie. Możesz też to najpierw sprawdzić.',
    check: 'Zapamiętaj numer przy „Wersja delegacji” w części „Harmonogram retencji” i odśwież stronę: wyższy numer oznacza, że zapis się udał.',
    saved: { saved: 'Zapisano tryb propozycji. Każde usunięcie wymaga osobnej zgody właściciela.' },
    invalid: [
      ['brak potwierdzenia', { confirmed: '' }, 'Potwierdź zasady działania harmonogramu.'],
      ['zły tryb', { execution_mode: 'x' }, 'Wybierz sposób obsługi retencji.'],
      ['zły limit', { max_batch: '101' }, 'Podaj limit od 1 do 100 osób na przebieg.'],
      ['automat bez osobnej zgody', { execution_mode: 'automatic' }, 'Automatyczne zatwierdzanie wymaga osobnej zgody i wskazania wszystkich ośmiu kategorii danych.'],
    ],
    component: 'ScheduleConfiguration', props: { companyId, schedule, policy: { revision: 2, complete: true } },
  },
  revokeSchedule: {
    rpc: 'revoke_retention_schedule',
    form: { confirmed: 'on', expected_revision: '1', request_key: requestKey },
    payload: { target_company: companyId, expected_revision: 1, request_key: requestKey },
    unknown: 'Nie wiemy, czy delegacja została wycofana. Harmonogram może nadal działać według niej. Możesz ponowić wycofanie: jeśli poprzednie się udało, drugie nie powstanie. Możesz też to najpierw sprawdzić.',
    check: 'Odśwież stronę i sprawdź stan w części „Harmonogram retencji”: „Delegacja wycofana” oznacza, że wycofanie się udało.',
    saved: { saved: 'Wycofano delegację dla kolejnych działań harmonogramu. Rozpoczęte lub nieodwracalnie zatwierdzone usuwanie, również oczekujące na potwierdzenie rejestru, wymaga dokończenia; sprawdź listę żądań.' },
    invalid: [
      ['brak potwierdzenia', { confirmed: '' }, 'Potwierdź wycofanie delegacji.'],
      ['zła wersja', { expected_revision: '0' }, 'Odśwież monitor i spróbuj ponownie.'],
      ['zły klucz', { request_key: 'x' }, 'Odśwież monitor i spróbuj ponownie.'],
    ],
    component: 'ScheduleRevocation', props: { companyId, schedule },
  },
};

const unknownReplies = {
  'zerwane połączenie': lost,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '400 z pustym kodem': coded(400, ''),
  '08006': coded(503, '08006'),
  '200 bez wyniku': json(200, null),
  '200 z nieczytelnym wynikiem': json(200, 'wrong'),
};
// PT401, PT404, PT409 i PT422 zgłaszają funkcje w bazie; PGRST202 i 42883 to brak funkcji; reszta to typowe odmowy bazy
// i transakcje wycofane w całości (40001, 40P01).
const refusals = {
  PT401: [401, FAILED], PT404: [404, FAILED], PT409: [409, CHANGED], PT422: [422, FAILED], '42501': [403, FAILED], '23505': [409, FAILED],
  '55000': [400, FAILED], P0001: [400, FAILED], '57014': [500, FAILED], '40001': [500, FAILED], '40P01': [500, FAILED],
  PGRST202: [404, MISSING], '42883': [404, MISSING],
};
const readFailures = { '57014': coded(500, '57014'), 'bez kodu': json(500, { message: RAW }) };

/** Akcje na prawdziwym kliencie. `reads`: funkcja to odpowiedź HTTP, inna wartość to wiersz. Każde wywołanie RPC jest rejestrowane. */
function setup({ reads = {}, reply = json(200, delegationId), userId = ownerId } = {}) {
  const rows = { companies: { id: companyId, owner_id: ownerId }, company_members: { role: 'recruiter' }, ...reads };
  const calls = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.startsWith('/rest/v1/rpc/')) {
        calls.push([pathname.slice('/rest/v1/rpc/'.length), JSON.parse(init.body)]);
        return reply();
      }
      assert.equal(init?.method ?? 'GET', 'GET', pathname);
      const value = rows[pathname.slice('/rest/v1/'.length)];
      assert.notEqual(value, undefined, pathname);
      return typeof value === 'function' ? value() : json(200, value === null ? [] : [value])();
    } },
  });
  client.auth.getUser = async () => ({ data: { user: userId && { id: userId } }, error: null });
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  return { actions: load(dir + 'scheduler-actions.ts', { ...libs, [up + 'lib/company-access']: access }), calls };
}
async function run(name, { previous = {}, form = {}, ...options } = {}) {
  const { actions, calls } = setup(options);
  const result = await actions[name](companyId, previous, formOf({ ...commands[name].form, ...form }));
  assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
  return { result, calls };
}
const loadForms = (actions, react = {}) => load(dir + 'scheduler-forms.tsx', { ...libs, react: { ...React, ...react }, './scheduler-actions': actions,
  'next/navigation': { ...navigation, unstable_rethrow: navigation.unstable_rethrow, useRouter: () => ({ refresh() {} }) } });

for (const [name, command] of Object.entries(commands)) {
  const write = [[command.rpc, command.payload]];
  const unknownState = { error: `${command.unknown} ${command.check}`, unknown: true };
  const reminder = text => ({ error: `${text} ${LATER} ${command.check}`, unknown: true });
  // Liczy się pole `unknown`, nie treść poprzedniego komunikatu.
  const afterUnknown = [['po wyniku nieznanym', unknownState], ['po kolejnej nieudanej próbie', { error: 'inny komunikat', unknown: true }]];

  for (const [reply, answer] of Object.entries(unknownReplies)) for (const [label, previous] of [['pierwsza próba', {}], ...afterUnknown]) {
    test(`${name}: ${reply}, ${label}, to wynik nieznany, zapis wysłany raz`, async () => {
      assert.deepEqual(await run(name, { previous, reply: answer }), { result: unknownState, calls: write });
    });
  }

  for (const [code, [httpStatus, today]] of Object.entries(refusals)) {
    test(`${name}: odmowa ${code} bez wcześniejszego wyniku nieznanego — dotychczasowy tekst`, async () => {
      for (const previous of [{}, { error: FAILED }, command.saved]) {
        assert.deepEqual(await run(name, { previous, reply: coded(httpStatus, code) }), { result: { error: today }, calls: write });
      }
    });
    for (const [label, previous] of afterUnknown) test(`${name}: odmowa ${code}, ${label} — wcześniejsza próba mogła się udać`, async () => {
      assert.deepEqual(await run(name, { previous, reply: coded(httpStatus, code) }),
        { result: reminder(code === 'PGRST202' ? MISSING : RETRY_REFUSED), calls: write });
    });
  }

  for (const [label, form, text] of command.invalid) {
    test(`${name}: ${label}, pierwsza próba — bez zapisu, dotychczasowy tekst`, async () => {
      assert.deepEqual(await run(name, { form }), { result: { error: text }, calls: [] });
    });
    test(`${name}: ${label}, po wyniku nieznanym — bez zapisu, z przypomnieniem`, async () => {
      for (const [, previous] of afterUnknown) assert.deepEqual(await run(name, { form, previous }), { result: reminder(text), calls: [] });
    });
  }

  for (const table of ['companies', 'company_members']) for (const [code, failure] of Object.entries(readFailures)) {
    const reads = { [table]: failure };
    test(`${name}: błąd odczytu ${table} (${code}), pierwsza próba — bez zapisu, dotychczasowy tekst`, async () => {
      assert.deepEqual(await run(name, { reads }), { result: { error: TEMPORARY }, calls: [] });
    });
    test(`${name}: błąd odczytu ${table} (${code}), po wyniku nieznanym — nie mówi, że nic nie zmieniono`, async () => {
      for (const [, previous] of afterUnknown) assert.deepEqual(await run(name, { reads, previous }), { result: unknownState, calls: [] });
    });
  }

  test(`${name}: osoba niebędąca właścicielem — sama odmowa, ale formularz pamięta wynik nieznany`, async () => {
    assert.deepEqual(await run(name, { userId: uuid(5) }), { result: { error: OWNER_ONLY }, calls: [] });
    for (const [, previous] of afterUnknown) {
      assert.deepEqual(await run(name, { userId: uuid(5), previous }), { result: { error: OWNER_ONLY, unknown: true }, calls: [] });
    }
  });

  test(`${name}: wygasła sesja prowadzi do logowania także po wyniku nieznanym, bez zapisu`, async () => {
    const { actions, calls } = setup({ userId: null });
    await assert.rejects(actions[name](companyId, unknownState, formOf(command.form)), error => /^NEXT_REDIRECT;.*\/login;/.test(error.digest));
    assert.deepEqual(calls, []);
  });

  test(`${name}: sukces kasuje wynik nieznany, komunikat jak dotąd`, async () => {
    for (const previous of [{}, ...afterUnknown.map(([, state]) => state)]) {
      assert.deepEqual(await run(name, { previous }), { result: command.saved, calls: write });
    }
  });

  // Prawdziwy formularz: obsługa wysyłki z useSchedulerAction owija prawdziwą akcję.
  test(`${name}: formularz niesie wynik nieznany od utraty połączenia z serwerem aż do udanego zapisu, z tym samym kluczem`, async () => {
    const submits = [];
    let act;
    const forms = loadForms({ [name]: (...args) => act(...args) }, { useActionState(callback) { submits.push(callback); return [{}, () => {}, false]; } });
    renderToStaticMarkup(React.createElement(forms[command.component], command.props));
    const keys = [], all = [];
    const step = async (state, options, form = {}) => {
      const { actions, calls } = setup(options);
      act = options.offline ? lost : actions[name];
      const data = formOf({ ...command.form, ...form });
      const result = await submits[0](state, data);
      keys.push(data.get('request_key')); all.push(...calls);
      return result;
    };
    const [, badForm, badText] = command.invalid[0];
    let state = await step({}, { offline: true });
    assert.deepEqual(state, { error: `Nie otrzymano potwierdzenia. ${unknownState.error}`, unknown: true });
    state = await step(state, { reply: json(503, { message: RAW }) });
    assert.deepEqual(state, unknownState);
    state = await step(state, { reads: { companies: readFailures['57014'] } });
    assert.deepEqual(state, unknownState);
    state = await step(state, { reply: coded(409, 'PT409') });
    assert.deepEqual(state, reminder(RETRY_REFUSED));
    assert.equal(new Set(keys).size, 1, 'ta sama treść zachowuje klucz żądania, na którym stoi rada o ponowieniu');
    state = await step(state, {}, badForm);
    assert.deepEqual(state, reminder(badText));
    state = await step(state, {});
    assert.deepEqual(state, command.saved);
    assert.equal(all.length, 3, 'jeden zapis na wysłanie formularza');
    state = await step(state, { reply: coded(409, 'PT409') });
    assert.deepEqual(state, { error: CHANGED });
  });
}

test('miejsca wskazane w radach istnieją na ekranie właściciela', async () => {
  const screen = async change => {
    const data = { get_retention_schedule: { ...schedule, ...change }, get_candidate_retention_policy: null, get_retention_suggestions: [] };
    const panel = load(dir + 'scheduler-panel.tsx', { ...libs, 'next/navigation': navigation, 'next/link': { default: props => React.createElement('a', props) },
      [up + 'lib/polish-date-time']: polishDates, './scheduler-forms': { ScheduleConfiguration: () => null, ScheduleRevocation: () => null },
      [up + 'lib/company-access']: { companyAccess: async () => ({ client: { rpc: async name => ({ data: data[name], error: null }) }, company: { owner_id: ownerId }, user: { id: ownerId } }) } });
    return renderToStaticMarkup(await panel.default({ companyId }));
  };
  const active = await screen({});
  assert.match(active, /<h2 id="retention-monitor">Harmonogram retencji<\/h2>/);
  assert.match(active, /Wersja delegacji: 1\./);
  assert.doesNotMatch(active, /Delegacja wycofana/);
  assert.match(await screen({ revision: 2, revoked: true }), /<strong>Delegacja wycofana<\/strong>\. Wersja delegacji: 2\./);
});
