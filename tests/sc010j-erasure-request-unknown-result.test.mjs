// ROADMAP R0 SC-010j (issue #1017): po zerwanym połączeniu albo odpowiedzi 5xx zatwierdzenie i anulowanie żądania usunięcia
// mogą już być w bazie, a dane wstrzymane, więc kolejna nieudana próba nie może mówić, że nic nie zmieniono.
// Stan formularza niesie `unknown` przez każdy kolejny nieudany wynik, aż do potwierdzonego zapisu.
// Akcje, formularze, lib/company-access.ts, lib/erasure-*.ts i lib/write-result.ts wykonywane naprawdę;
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
const companyId = uuid(1), candidateId = uuid(2), ownerId = uuid(3), requestKey = uuid(7), ticketId = uuid(8), requestId = uuid(9);
const RAW = 'synthetic raw database message';
const OWNER_ONLY = 'Ta czynność jest dostępna wyłącznie właścicielowi firmy.';
const TEMPORARY = 'Nic nie zmieniono z powodu chwilowego błędu. Spróbuj ponownie.';
const FAILED = 'Nie udało się wykonać czynności. Sprawdź status przed ponowieniem.';
const CHANGED = 'Dane lub uprawnienia zmieniły się albo podgląd wygasł. Odśwież status i przygotuj nowy podgląd.';
const MISSING = 'Obsługa żądań nie jest jeszcze dostępna w tym środowisku.';
const LATER = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const SENT = 'Wniosek wysłano, ale nie udało się potwierdzić jego stanu. Dane mogą nadal być wstrzymane. Odśwież listę żądań.';
const UNCONFIRMED = 'Nie udało się potwierdzić anulowania. Sprawdź status żądania.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const dir = 'app/dashboard/[companyId]/retention/', candidateDir = 'app/dashboard/[companyId]/candidates/[candidateId]/retention/';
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

const lifecycle = load('lib/erasure-lifecycle.ts', { './erasure-preview': preview });

const status = { request_id: requestId, status: 'authorized', phase: 'local_frozen', generation: 1, scope_kind: 'candidate_record', candidate_count: 1,
  created_at: '2026-10-01T10:00:00Z', cancelled_at: null, execution_enabled: false, blockers: [], can_cancel: true };
const cancelled = { ...status, status: 'cancelled', phase: 'cancelled', generation: 2, cancelled_at: '2026-10-01T10:05:00Z', can_cancel: false };
const ticket = { preview_ticket_id: ticketId, scope_kind: 'candidate_record', candidate_count: 1, counts: {}, blockers: [], policy_revision: 1, resolution_revision: null,
  manifest_hash: 'h', schema_signature: 's', generated_at: '2026-10-01T10:00:00Z', expires_at: '2099-10-01T10:05:00Z' };

const commands = {
  authorizeErasure: {
    rpc: 'request_candidate_erasure', reads: [],
    form: { confirmed: 'on', preview_ticket_id: ticketId, request_key: requestKey },
    payload: { preview_ticket_id: ticketId, request_key: requestKey },
    unknown: 'Nie wiemy, czy żądanie zostało zatwierdzone. Dane mogą już być wstrzymane. Dopóki podgląd jest ważny, możesz ponowić zatwierdzenie bez zmian: jeśli poprzednie się udało, drugie żądanie nie powstanie. Możesz też to najpierw sprawdzić.',
    check: 'Otwórz „Status i anulowanie żądań” i sprawdź, czy na liście „Żądania usunięcia danych” jest nowe żądanie (godzina przy „Utworzono”). Jeśli go nie ma, przygotuj nowy podgląd i zatwierdź go ponownie.',
    saved: { requestId, saved: 'Zatwierdzono żądanie i wstrzymano zmiany danych. Nie wykonano usunięcia.' },
    invalid: [
      ['brak potwierdzenia', { confirmed: '' }, 'Potwierdź zakres i wstrzymanie zmian.'],
      ['zły podgląd', { preview_ticket_id: 'x' }, 'Nieprawidłowe żądanie. Przygotuj nowy podgląd.'],
      ['zły klucz', { request_key: 'x' }, 'Nieprawidłowe żądanie. Przygotuj nowy podgląd.'],
    ],
    // useActionState w ErasureAuthorization: najpierw podgląd, potem zatwierdzenie.
    component: 'ErasureAuthorization', hook: 1, props: { companyId, candidateId },
  },
  cancelErasure: {
    rpc: 'cancel_candidate_erasure', reads: [['get_erasure_status', { target_request: requestId }]],
    form: { confirmed: 'on', request_id: requestId, generation: '1', request_key: requestKey },
    payload: { target_request: requestId, expected_generation: 1, request_key: requestKey },
    unknown: 'Nie wiemy, czy wniosek o anulowanie został przyjęty. Dane mogą nadal być wstrzymane. Możesz ponowić anulowanie bez zmian: jeśli poprzedni wniosek się udał, drugi nie powstanie. Możesz też to najpierw sprawdzić.',
    check: 'Odśwież stronę i sprawdź stan tego żądania: „Anulowane” albo „Anulowanie oczekuje na potwierdzenie — dane wstrzymane” oznacza, że wniosek przyjęto.',
    saved: { requestId, saved: 'Potwierdzono anulowanie żądania. Nie przywrócono niezależnie cofniętych zgód ani anulowanych zaproszeń.' },
    invalid: [
      ['brak potwierdzenia', { confirmed: '' }, 'Potwierdź anulowanie żądania.'],
      ['złe żądanie', { request_id: 'x' }, 'Odśwież listę żądań i spróbuj ponownie.'],
      ['zła wersja', { generation: 'x' }, 'Odśwież listę żądań i spróbuj ponownie.'],
      ['zły klucz', { request_key: 'x' }, 'Odśwież listę żądań i spróbuj ponownie.'],
    ],
    component: 'CancelErasureForm', hook: 0, props: { companyId, request: status },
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
// PT401, PT404, PT409 i PT422 zgłaszają funkcje w bazie; PGRST202 i 42883 to brak funkcji; reszta to typowe odmowy bazy.
const refusals = {
  PT401: [401, FAILED], PT404: [404, FAILED], PT409: [409, CHANGED], PT422: [422, FAILED], '42501': [403, FAILED],
  '23505': [409, FAILED], '55000': [400, FAILED], P0001: [400, FAILED], '57014': [500, FAILED], PGRST202: [404, MISSING], '42883': [404, MISSING],
};
const readFailures = { '57014': coded(500, '57014'), 'bez kodu': json(500, { message: RAW }) };

/** Akcje na prawdziwym kliencie. `reads`: funkcja to odpowiedź HTTP, inna wartość to wiersz. Każde wywołanie RPC jest rejestrowane. */
function setup({ reads = {}, reply = json(200, requestId), statusReply = json(200, cancelled), userId = ownerId } = {}) {
  const rows = { companies: { id: companyId, owner_id: ownerId }, company_members: { role: 'recruiter' }, ...reads };
  const calls = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.startsWith('/rest/v1/rpc/')) {
        const name = pathname.slice('/rest/v1/rpc/'.length);
        calls.push([name, JSON.parse(init.body)]);
        return name === 'get_erasure_status' ? statusReply() : reply();
      }
      assert.equal(init?.method ?? 'GET', 'GET', pathname);
      const value = rows[pathname.slice('/rest/v1/'.length)];
      assert.notEqual(value, undefined, pathname);
      return typeof value === 'function' ? value() : json(200, value === null ? [] : [value])();
    } },
  });
  client.auth.getUser = async () => ({ data: { user: userId && { id: userId } }, error: null });
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const actions = load(dir + 'actions.ts', { '../../../../lib/company-access': access, '../../../../lib/erasure-preview': preview, '../../../../lib/erasure-lifecycle': lifecycle });
  return { actions, calls };
}
async function run(name, { previous = {}, form = {}, ...options } = {}) {
  const { actions, calls } = setup(options);
  const result = await actions[name](companyId, previous, formOf({ ...commands[name].form, ...form }));
  assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
  return { result, calls };
}
function loadForms(actions, react = {}) {
  return load(dir + 'forms.tsx', { react: { ...React, ...react }, './actions': actions,
    'next/navigation': { ...navigation, unstable_rethrow: navigation.unstable_rethrow, useRouter: () => ({ refresh() {}, replace() {} }) },
    '../../../../lib/erasure-preview': preview, '../../../../lib/erasure-lifecycle': lifecycle, '../../../../lib/polish-date-time': polishDates });
}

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
    assert.deepEqual(await run(name, { userId: uuid(9) }), { result: { error: OWNER_ONLY }, calls: [] });
    for (const [, previous] of afterUnknown) {
      assert.deepEqual(await run(name, { userId: uuid(9), previous }), { result: { error: OWNER_ONLY, unknown: true }, calls: [] });
    }
  });

  test(`${name}: wygasła sesja prowadzi do logowania także po wyniku nieznanym, bez zapisu`, async () => {
    const { actions, calls } = setup({ userId: null });
    await assert.rejects(actions[name](companyId, unknownState, formOf(command.form)), error => /^NEXT_REDIRECT;.*\/login;/.test(error.digest));
    assert.deepEqual(calls, []);
  });

  test(`${name}: sukces kasuje wynik nieznany, komunikat jak dotąd`, async () => {
    for (const previous of [{}, ...afterUnknown.map(([, state]) => state)]) {
      assert.deepEqual(await run(name, { previous }), { result: command.saved, calls: [...write, ...command.reads] });
    }
  });

  // Prawdziwy formularz: obsługa wysyłki z useLifecycleAction owija prawdziwą akcję.
  test(`${name}: formularz niesie wynik nieznany od utraty połączenia z serwerem aż do udanego zapisu, z tym samym kluczem`, async () => {
    const submits = [];
    let act;
    const forms = loadForms({ [name]: (...args) => act(...args), issueErasureTicket() {} },
      { useActionState(callback) { submits.push(callback); return [{}, () => {}, false]; } });
    renderToStaticMarkup(React.createElement(forms[command.component], command.props));
    const keys = [], all = [];
    const step = async (state, options, form = {}) => {
      const { actions, calls } = setup(options);
      act = options.offline ? lost : actions[name];
      const data = formOf({ ...command.form, ...form });
      const result = await submits[command.hook](state, data);
      keys.push(data.get('request_key')); all.push(...calls.filter(([rpc]) => rpc === command.rpc));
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

for (const [label, statusReply, text] of [
  ['nieudany odczyt stanu', coded(500, '57014'), SENT], ['zerwany odczyt stanu', lost, SENT], ['nieczytelny stan', json(200, {}), UNCONFIRMED],
]) test(`cancelErasure: ${label} po przyjętym wniosku — tekst jak dotąd, a kolejna próba nie mówi, że nic nie zmieniono`, async () => {
  const { result, calls } = await run('cancelErasure', { statusReply });
  assert.deepEqual(result, { error: text, unknown: true });
  assert.deepEqual(calls.map(([rpc]) => rpc), ['cancel_candidate_erasure', 'get_erasure_status']);
  const next = await run('cancelErasure', { previous: result, reads: { companies: readFailures['57014'] } });
  assert.equal(next.result.unknown, true);
  assert.doesNotMatch(next.result.error, /Nic nie zmieniono/);
});

test('przygotowanie podglądu nie jest zapisem żądania: utrata połączenia zachowuje dotychczasowy tekst', async () => {
  const submits = [];
  const forms = loadForms({ issueErasureTicket: lost, authorizeErasure() {} }, { useActionState(callback) { submits.push(callback); return [{}, () => {}, false]; } });
  renderToStaticMarkup(React.createElement(forms.ErasureAuthorization, { companyId, candidateId }));
  assert.equal((await submits[0]({}, formOf({ scope_kind: 'candidate_record' }))).error, 'Nie otrzymano potwierdzenia. Sprawdź status lub ponów bez zmiany formularza.');
});

test('utrata połączenia przy przygotowaniu podglądu jest widoczna na ekranie', async () => {
  const submits = [];
  let states = [{}, {}];
  const forms = loadForms({ issueErasureTicket: lost, authorizeErasure() {} },
    { useActionState(callback) { submits.push(callback); return [states[(submits.length - 1) % 2], () => {}, false]; } });
  // Ekran kandydata zawsze podaje wersję; stan po utracie połączenia jej nie niesie.
  const html = () => renderToStaticMarkup(React.createElement(forms.ErasureAuthorization, { companyId, candidateId, version: 0 }));
  html();
  states = [await submits[0]({}, formOf({ scope_kind: 'candidate_record' })), {}];
  assert.match(html(), /role="alert">Nie otrzymano potwierdzenia\. Sprawdź status lub ponów bez zmiany formularza\./);
});

test('zapis zasad albo zakresu osoby unieważnia podgląd, ale nie kasuje pamięci o nieznanym wyniku zatwierdzenia', async () => {
  // Klucz zmieniany z wersją montowałby część zatwierdzenia od nowa, z pustym stanem.
  const Authorization = () => null;
  const workspace = version => load(candidateDir + 'forms.tsx', {
    react: { ...React, useState: initial => [initial === 0 ? version : initial, () => {}] },
    'next/navigation': navigation, './actions': {}, '../../../retention/forms': { ErasureAuthorization: Authorization },
    '../../../../../../lib/erasure-preview': preview, '../../../../../../lib/polish-date-time': polishDates,
  }).RetentionWorkspace({ companyId, candidateId, policyRevision: 1, rules: [], resolutionRevision: 1, selectedIds: [] })
    .props.children.find(child => child.type === Authorization);
  const [before, after] = [workspace(0), workspace(1)];
  assert.equal(before.key, after.key);
  assert.deepEqual([before.props.version, after.props.version], [0, 1]);

  const submits = [];
  let states;
  const forms = loadForms({ issueErasureTicket: async () => ({ ticket }), authorizeErasure() {} },
    { useActionState(callback) { submits.push(callback); return [states[(submits.length - 1) % 2], () => {}, false]; } });
  const html = version => renderToStaticMarkup(React.createElement(forms.ErasureAuthorization, { companyId, candidateId, version }));
  const memory = { error: lifecycle.unknownAuthorize, unknown: true };
  states = [{}, memory]; html(0);
  states = [await submits[0]({}, formOf({ scope_kind: 'candidate_record' })), memory];
  assert.match(html(0), /name="preview_ticket_id"/);
  const later = html(1);
  assert.doesNotMatch(later, /name="preview_ticket_id"/);
  assert.match(later, /Nie wiemy, czy żądanie zostało zatwierdzone\./);
});

test('miejsca wskazane w radach istnieją na ekranie właściciela', async () => {
  const forms = loadForms({ issueErasureTicket() {}, authorizeErasure() {}, cancelErasure() {} });
  const screen = renderToStaticMarkup(React.createElement(forms.ErasureAuthorization, { companyId, candidateId }));
  assert.ok(screen.includes(`<a href="/dashboard/${companyId}/retention">Status i anulowanie żądań</a>`));
  const pending = { ...status, phase: 'cancellation_pending', can_cancel: false };
  const page = load(dir + 'page.tsx', {
    'next/link': { default: props => React.createElement('a', props) }, 'next/navigation': navigation, './forms': forms, './scheduler-panel': { default: () => null },
    '../../../../lib/company-access': { companyAccess: async () => ({ client: { rpc: async () => ({ data: [status, cancelled, pending], error: null }) }, company: { owner_id: ownerId }, user: { id: ownerId } }) },
    '../../../../lib/erasure-preview': preview, '../../../../lib/erasure-lifecycle': lifecycle, '../../../../lib/polish-date-time': polishDates,
  });
  const html = renderToStaticMarkup(await page.default({ params: Promise.resolve({ companyId }), searchParams: Promise.resolve({}) }));
  assert.match(html, /<h2>Żądania usunięcia danych<\/h2>/);
  assert.match(html, /Utworzono: \S/);
  assert.match(html, /<h2>Anulowane<\/h2>/);
  assert.match(html, /<h2>Anulowanie oczekuje na potwierdzenie — dane wstrzymane<\/h2>/);
});
