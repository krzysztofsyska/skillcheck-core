// ROADMAP R0 SC-005as (issue #1039): po zerwanym połączeniu albo odpowiedzi 5xx analiza CV może już czekać w kolejce
// z zarezerwowanym kredytem, więc bez kodu odmowy nie wolno pisać, że się nie rozpoczęła. Stan formularza niesie `unknown`
// aż do potwierdzonego zlecenia, także przez brak limitu i utratę dostępu. Odmowy przy pierwszej próbie bez zmian.
// Akcje, lib/screening-flow.ts, lib/company-access.ts i AnalysisControl wykonywane naprawdę; prawdziwy klient Supabase
// z atrapą fetch, atrapa dispatch (bez AI). Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as evidence from '../lib/screening-evidence.ts';
import * as flow from '../lib/screening-flow.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as shortlist from '../lib/screening-shortlist.ts';
import * as writeResult from '../lib/write-result.ts';
import { prepareScreening } from '../lib/screening.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: uuid(1), recruitmentId: uuid(2), applicationId: uuid(3) };
const ids = { analysis: uuid(4), candidate: uuid(5), document: uuid(6), position: uuid(7), reviewer: uuid(8), attempt: uuid(9), request: uuid(10) };
const SCREEN = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/';
const lib = '../../../../../../../../lib/';
const PATH = `/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}/screening`;
const STAMP = '2026-10-01T10:00:00Z', RAW = 'synthetic raw database message';
const navigation = createRequire(import.meta.url)('next/navigation');

const CHECK = 'Wybierz „Odśwież stan” i sprawdź „Stan analizy” oraz listę „Historia analiz”, zanim spróbujesz ponownie.';
const UNKNOWN = `Nie wiemy, czy analiza się rozpoczęła. ${CHECK}`;
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${CHECK}`;
const RETRY_REFUSED = later('Ta ponowna próba została odrzucona i nic nie zapisała.');
const LIMIT = 'Wykorzystano dostępny limit analiz CV. Wybierz pakiet PRESELEKCJA.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const QUEUED = 'Zlecono analizę. Wynik pojawi się po zakończeniu przetwarzania.';
const UNSENT = 'Zadanie zapisano, ale nie potwierdzono jego wysłania. Odśwież stan; jeśli nadal oczekuje, wybierz „Ponów wysłanie”.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const common = { company_id: route.companyId, created_at: STAMP, updated_at: STAMP };
const context = {
  companyId: route.companyId,
  application: { ...common, id: route.applicationId, candidate_id: ids.candidate, recruitment_id: route.recruitmentId, status: 'new' },
  recruitment: { ...common, id: route.recruitmentId, position_id: ids.position, status: 'open', name: 'Test' },
  position: { ...common, id: ids.position, title: 'Analityk', tasks: ['Raporty'], kpis: ['Terminowość'], required_competencies: [], required_behaviors: [], status: 'active' },
  document: { ...common, id: ids.document, candidate_id: ids.candidate, version: 1, status: 'reviewed', reviewed_by: ids.reviewer, reviewed_at: STAMP, redacted_text: 'Tworzę raporty.' },
};
const rows = {
  companies: { id: route.companyId, owner_id: 'owner' }, company_members: { role: 'recruiter' },
  applications: context.application, recruitments: context.recruitment, positions: context.position, candidate_documents: context.document,
  screening_analysis_versions: { id: ids.analysis, execution_status: 'failed', stale_at: null, input_fingerprint: prepareScreening(context).fingerprint,
    result_schema_version: 2, prompt_version: 'screening-evidence-v2' },
};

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
const requestForm = (request = ids.request) => { const data = new FormData(); data.set('requestId', request); return data; };

const row = { analysis_id: ids.analysis, attempt_id: ids.attempt, analysis_version: 1, execution_status: 'pending', reused: false };
const commands = {
  startAnalysis: { rpc: 'start_screening_analysis', refused: 'Nie udało się rozpocząć analizy. Dane mogły się zmienić — odśwież stronę.',
    access: 'Nie rozpoczęto analizy z powodu chwilowego błędu. Spróbuj ponownie.',
    context: 'Nie udało się wczytać zgłoszenia.', analysis: 'Nie udało się rozpocząć analizy. Odśwież stronę.',
    act: (actions, state, request) => actions.startAnalysis(route, state, requestForm(request)) },
  retryAnalysis: { rpc: 'retry_screening_analysis', refused: 'Nie można ponowić tej analizy. Odśwież stronę i sprawdź jej stan.',
    access: 'Nie ponowiono analizy z powodu chwilowego błędu. Spróbuj ponownie.',
    context: 'Nie ponowiono analizy z powodu chwilowego błędu. Spróbuj ponownie.', analysis: 'Nie ponowiono analizy z powodu chwilowego błędu. Spróbuj ponownie.',
    act: (actions, state, request) => actions.retryAnalysis(route, ids.analysis, state, requestForm(request)) },
};

// `reads`: funkcja to odpowiedź HTTP, inna wartość to dane odczytu. Zapisywane są każde zlecenie RPC (z kluczem) i dispatch.
async function run(command, { state = {}, reads = {}, reply = json(200, [row]), enabled = true, dispatch = async () => ({ accepted: true }), request } = {}) {
  const sent = [], dispatched = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const name = new URL(String(input)).pathname.slice('/rest/v1/'.length);
      if (name.startsWith('rpc/')) { sent.push([name.slice(4), JSON.parse(init.body).request_idempotency_key]); return reply(); }
      assert.equal(init?.method ?? 'GET', 'GET', name);
      assert.ok(Object.hasOwn(rows, name), name);
      const value = Object.hasOwn(reads, name) ? reads[name] : rows[name];
      if (typeof value === 'function') return value();
      if (value === null) return new Headers(init?.headers).get('accept')?.includes('vnd.pgrst.object') ? coded(406, 'PGRST116')() : json(200, [])();
      return json(200, value)();
    } },
  });
  client.auth.getUser = async () => ({ data: { user: { id: 'user' } }, error: null });
  const actions = load(SCREEN + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    [lib + 'screening-evidence']: evidence, [lib + 'screening-flow']: flow, [lib + 'screening-ui']: screeningUi,
    [lib + 'screening-shortlist']: shortlist, [lib + 'write-result']: writeResult,
    [lib + 'screening-dispatch']: { screeningAiUserEnabled: () => enabled,
      dispatchScreeningWorker: async attempt => { dispatched.push(attempt); return dispatch(); } },
  });
  const log = console.error;
  console.error = () => {};
  try { return { result: await command.act(actions, state, request), sent, dispatched, revalidated }; }
  finally { console.error = log; }
}
// Dokładny wynik, więc bez surowego komunikatu bazy; po błędzie nic nie jest wysyłane do analizy.
const failed = (error, sent, unknown) => ({ result: unknown ? { error, unknown: true } : { error }, sent, dispatched: [], revalidated: [] });

const fresh = [{}, { error: 'inny komunikat' }];
const remembered = [{ error: UNKNOWN, unknown: true }, { error: 'inny komunikat', unknown: true }];
const unknownReplies = {
  'zerwane połączenie': lost,
  '503 bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  'pusty kod': coded(400, ''),
  '08006': coded(503, '08006'),
  '40003': coded(500, '40003'),
  XX000: coded(500, 'XX000'),
  '200 bez wiersza': json(200, []),
  '200 z null': json(200, null),
  '204 bez treści': async () => new Response(null, { status: 204 }),
  'wiersz bez próby': json(200, [{ ...row, attempt_id: null }]),
};
// 42501, 22023, 55000, PT404 i PT409 zgłaszają funkcje i wyzwalacze; reszta to typowe odmowy bazy i wycofane transakcje.
const refusals = { '42501': 403, '22023': 400, '55000': 400, PT404: 404, PT409: 409, '23503': 409, '23505': 409, P0001: 400,
  '55P03': 500, '57014': 500, '40001': 500, '40P01': 500, PGRST202: 404 };

for (const [name, command] of Object.entries(commands)) {
  const once = [[command.rpc, ids.request]];

  for (const [label, reply] of Object.entries(unknownReplies)) {
    test(`${name}: ${label} to wynik nieznany, zlecenie wysłane raz`, async () => {
      for (const state of [...fresh, ...remembered]) assert.deepEqual(await run(command, { state, reply }), failed(UNKNOWN, once, true));
    });
  }

  for (const [code, status] of Object.entries(refusals)) {
    test(`${name}: odmowa ${code} przy pierwszej próbie, dotychczasowy tekst`, async () => {
      for (const state of fresh) assert.deepEqual(await run(command, { state, reply: coded(status, code) }), failed(command.refused, once));
    });
    test(`${name}: odmowa ${code} po wyniku nieznanym mówi o wcześniejszej próbie`, async () => {
      for (const state of remembered) assert.deepEqual(await run(command, { state, reply: coded(status, code) }), failed(RETRY_REFUSED, once, true));
    });
  }

  test(`${name}: brak limitu przy pierwszej próbie, dotychczasowy tekst`, async () => {
    for (const state of fresh) assert.deepEqual(await run(command, { state, reply: coded(402, 'PT402') }), failed(LIMIT, once));
  });
  test(`${name}: brak limitu po wyniku nieznanym mówi też o wcześniejszej próbie`, async () => {
    for (const state of remembered) assert.deepEqual(await run(command, { state, reply: coded(402, 'PT402') }), failed(later(LIMIT), once, true));
  });

  // Wyjścia przed zleceniem: [nazwa, ustawienia, tekst pierwszej próby, tekst po wyniku nieznanym]
  const unread = coded(500, '57014');
  for (const [label, options, today, after] of [
    ['błąd sprawdzenia dostępu', { reads: { company_members: unread } }, command.access, UNKNOWN],
    ['błąd odczytu zgłoszenia', { reads: { applications: unread } }, command.context, UNKNOWN],
    ['błąd odczytu analizy', { reads: { screening_analysis_versions: unread } }, command.analysis, UNKNOWN],
    ['tylko odczyt', { reads: { company_members: { role: 'viewer' } } }, READ_ONLY, later(READ_ONLY)],
    ['analiza AI wyłączona', { enabled: false }, 'Uruchamianie analizy AI jest obecnie wyłączone.', later('Uruchamianie analizy AI jest obecnie wyłączone.')],
    ['zły klucz żądania', { request: 'x' }, 'Odśwież formularz i spróbuj ponownie.', later('Odśwież formularz i spróbuj ponownie.')],
    ['brak zgłoszenia', { reads: { applications: null } }, 'Nie znaleziono zgłoszenia.', later('Nie znaleziono zgłoszenia.')],
    ['rekrutacja zamknięta', { reads: { recruitments: { ...context.recruitment, status: 'closed' } } }, 'Rekrutacja jest wstrzymana lub zamknięta.', later('Rekrutacja jest wstrzymana lub zamknięta.')],
  ]) {
    test(`${name}: ${label}, pierwsza próba bez zmian i bez zlecenia`, async () => {
      for (const state of fresh) assert.deepEqual(await run(command, { ...options, state }), failed(today, []));
    });
    test(`${name}: ${label} po wyniku nieznanym nie gubi ostrzeżenia, bez zlecenia`, async () => {
      for (const state of remembered) assert.deepEqual(await run(command, { ...options, state }), failed(after, [], true));
    });
  }

  test(`${name}: potwierdzone zlecenie czyści wynik nieznany, jedno RPC i jedno wysłanie`, async () => {
    for (const state of [...fresh, ...remembered]) assert.deepEqual(await run(command, { state }),
      { result: { saved: true, message: QUEUED }, sent: once, dispatched: [ids.attempt], revalidated: [PATH] });
  });
  test(`${name}: zapisane zlecenie bez potwierdzonego wysłania to nadal zapis`, async () => {
    for (const dispatch of [lost, async () => ({ accepted: false })]) for (const state of [{}, remembered[0]])
      assert.deepEqual(await run(command, { state, dispatch }),
        { result: { saved: true, message: UNSENT }, sent: once, dispatched: [ids.attempt], revalidated: [PATH] });
  });
}

test('startAnalysis: istniejący ukończony wynik po wyniku nieznanym to sukces bez wysyłania', async () => {
  assert.deepEqual(await run(commands.startAnalysis, { state: remembered[0], reply: json(200, [{ ...row, attempt_id: null, execution_status: 'completed', reused: true }]) }),
    { result: { saved: true, message: 'Wczytano aktualny, istniejący wynik.' }, sent: [['start_screening_analysis', ids.request]], dispatched: [], revalidated: [PATH] });
});

// AnalysisControl bez przeglądarki: sprawdzamy funkcję, którą formularz podaje Reactowi; atrapa akcji zapisuje argumenty.
function mount(act, props = {}) {
  const calls = [];
  let reducer, initial;
  const record = name => async (...args) => { calls.push([name, ...args.slice(0, -1), args.at(-1).get('requestId')]); return act(...args); };
  const { AnalysisControl } = load(SCREEN + 'controls.tsx', {
    react: { useActionState: (action, start) => { reducer = action; initial = start; return [start, () => {}, false]; } },
    'next/navigation': navigation, 'next/link': () => null,
    './actions': { startAnalysis: record('startAnalysis'), retryAnalysis: record('retryAnalysis') },
    [lib + 'screening-ui']: screeningUi, [lib + 'write-result']: writeResult,
  });
  AnalysisControl({ route, requestId: ids.request, label: 'Uruchom analizę', disabled: false, ...props });
  return { calls, submit: state => reducer(state ?? initial, requestForm()) };
}

for (const [name, props, bound] of [['startAnalysis', {}, [route]], ['retryAnalysis', { retryId: ids.analysis }, [route, ids.analysis]]]) {
  test(`formularz ${name}: brak odpowiedzi serwera to wynik nieznany, bez ponawiania i bez ekranu błędu`, async () => {
    const { calls, submit } = mount(async () => { throw new TypeError(RAW); }, props);
    assert.deepEqual(await submit(), { error: UNKNOWN, unknown: true });
    assert.deepEqual(calls, [[name, ...bound, {}, ids.request]]);
  });
  test(`formularz ${name}: następna próba dostaje poprzedni stan`, async () => {
    const { calls, submit } = mount(async () => ({ saved: true }), props);
    assert.deepEqual(await submit(remembered[0]), { saved: true });
    assert.deepEqual(calls, [[name, ...bound, remembered[0], ids.request]]);
  });
  test(`formularz ${name}: logowanie i „nie znaleziono” idą dalej`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
      await assert.rejects(mount(async () => go(), props).submit(), error => digest.test(error.digest));
  });
}

test('ekran pokazuje to, co każe sprawdzić komunikat', () => {
  const page = readFileSync(new URL('../' + SCREEN + 'page.tsx', import.meta.url), 'utf8');
  const controls = readFileSync(new URL('../' + SCREEN + 'controls.tsx', import.meta.url), 'utf8');
  assert.match(page, /<h2>Stan analizy<\/h2>[\s\S]*<RefreshStatus /);
  assert.match(page, /<h2>Historia analiz<\/h2>/);
  assert.match(controls, />Odśwież stan<\/button>/);
  // Klucz bez requestId: odświeżenie bez nowej analizy nie kasuje pamięci, a nowy stan analizy pokazuje świeży formularz.
  assert.match(page, /<AnalysisControl key=\{`\$\{analysis\?\.id \?\? 'new'\}:\$\{status\}`\}/);
});
