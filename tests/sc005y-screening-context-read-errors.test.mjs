// ROADMAP SC-005y (issue #842): chwilowy błąd odczytu danych zgłoszenia przy przeglądzie, shortliście i
// ponowieniu analizy nie może brzmieć jak brak zgłoszenia ani jak nieaktualny wynik. Akcje
// (screening/actions.ts) i lib/screening-flow.ts wykonywane naprawdę; atrapy tylko dla bazy, sesji,
// next/cache i dispatchu. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import navigation from 'next/navigation.js';
import * as evidence from '../lib/screening-evidence.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as shortlist from '../lib/screening-shortlist.ts';
import * as writeResult from '../lib/write-result.ts';
import * as flow from '../lib/screening-flow.ts';
import { prepareScreening } from '../lib/screening.ts';

const { notFound, redirect } = navigation;
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: uuid(1), recruitmentId: uuid(2), applicationId: uuid(3) };
const ids = { analysis: uuid(4), criterion: uuid(5), review: uuid(6), entry: uuid(7), candidate: uuid(8),
  document: uuid(9), position: uuid(10), reviewer: uuid(11), request: uuid(12), attempt: uuid(13), other: uuid(99) };
const STAMP = '2026-10-01T10:00:00Z';
const RAW = 'synthetic raw database message';

const REVIEW_TEMPORARY = 'Nie zapisano przeglądu z powodu chwilowego błędu. Spróbuj ponownie.';
const ROW_TEMPORARY = 'Nie zapisano zmiany z powodu chwilowego błędu. Spróbuj ponownie.';
const ADD_TEMPORARY = 'Nic nie dodano z powodu chwilowego błędu. Spróbuj ponownie.';
const REMOVE_TEMPORARY = 'Nic nie usunięto z powodu chwilowego błędu. Spróbuj ponownie.';
const RETRY_TEMPORARY = 'Nie ponowiono analizy z powodu chwilowego błędu. Spróbuj ponownie.';
const NO_APPLICATION = 'Nie znaleziono zgłoszenia.';
const OUTDATED = 'Wynik jest nieaktualny. Uruchom nową analizę.';

const common = { company_id: route.companyId, created_at: STAMP, updated_at: STAMP };
const context = {
  companyId: route.companyId,
  application: { ...common, id: route.applicationId, candidate_id: ids.candidate, recruitment_id: route.recruitmentId, status: 'new' },
  recruitment: { ...common, id: route.recruitmentId, position_id: ids.position, status: 'open', name: 'Test' },
  position: { ...common, id: ids.position, title: 'Analityk', tasks: ['Raporty'], kpis: ['Terminowość'], required_competencies: [], required_behaviors: [], status: 'active' },
  document: { ...common, id: ids.document, candidate_id: ids.candidate, version: 1, status: 'reviewed', reviewed_by: ids.reviewer, reviewed_at: STAMP, redacted_text: 'Tworzę raporty.' },
};
const analysisRow = { id: ids.analysis, company_id: route.companyId, candidate_document_id: ids.document,
  execution_status: 'completed', input_cv_text_snapshot: 'Tworzę raporty.', stale_at: null,
  input_fingerprint: prepareScreening(context).fingerprint };
const matrixRow = { id: ids.criterion, verdict: 'supported', human_status: 'unreviewed', updated_at: STAMP };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

// `reads` nadpisuje wynik odczytu tabeli ({ data, error } albo funkcja rzucająca); RPC i dispatch są zapisywane.
function setup({ reads = {}, access } = {}) {
  const calls = [], revalidated = [], dispatched = [];
  const tables = {
    applications: context.application, recruitments: context.recruitment, positions: context.position,
    candidate_documents: context.document, screening_analysis_versions: analysisRow,
    screening_criterion_results: matrixRow, recruitment_shortlist_entries: { id: ids.entry, removed_at: null },
  };
  const client = {
    from(table) {
      assert.ok(Object.hasOwn(tables, table), table);
      const result = () => typeof reads[table] === 'function' ? reads[table]()
        : reads[table] ?? { data: tables[table], error: null };
      const query = {
        select() { return query; },
        eq() { return query; },
        limit() { return query; },
        // Lista kryteriów (przegląd analizy) jest awaitowana bez maybeSingle.
        order() {
          if (table !== 'screening_criterion_results') return query;
          return Promise.resolve({ data: [{ id: ids.criterion, verdict: null }], error: null });
        },
        maybeSingle: async () => result(),
      };
      return query;
    },
    async rpc(name) { calls.push(name); return { data: [{ attempt_id: ids.attempt, execution_status: 'pending' }], error: null }; },
  };
  const lib = '../../../../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'screening-evidence']: evidence,
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: { companyAccess: access ?? (async () => ({ client, canEdit: true })) },
    [lib + 'screening-flow']: flow,
    [lib + 'screening-dispatch']: {
      dispatchScreeningWorker: async attempt => { dispatched.push(attempt); return { accepted: true }; },
      screeningAiUserEnabled: () => true,
    },
    [lib + 'screening-ui']: screeningUi,
    [lib + 'screening-shortlist']: shortlist,
    [lib + 'write-result']: writeResult,
  });
  return { actions, calls, revalidated, dispatched };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const actionsUnderTest = [
  { name: 'przegląd analizy', temporary: REVIEW_TEMPORARY, rpc: 'review_screening_result',
    success: 'Zapisano przegląd. Oryginalny wynik AI pozostał bez zmian.',
    run: (a, r = route) => a.reviewAnalysis(r, ids.analysis, {}, form({ reviewVersion: '0', disposition: 'approved', confirmed: 'on' })) },
  { name: 'decyzja w wierszu', temporary: ROW_TEMPORARY, rpc: 'review_screening_evidence_row',
    success: 'Zapisano decyzję człowieka.', malformed: 'Nieprawidłowe odwołanie do wyniku.',
    run: (a, r = route) => a.reviewEvidenceRow(r, ids.analysis, ids.criterion, {}, form({ updatedAt: STAMP, intent: 'accepted' })) },
  { name: 'dodanie do shortlisty', temporary: ADD_TEMPORARY, rpc: 'add_recruitment_shortlist_entry',
    success: 'Dodano do shortlisty.',
    run: (a, r = route) => a.addToShortlist(r, {}, form({ analysisId: ids.analysis, reviewId: ids.review, policyVersion: 'screening-ranking-v1' })) },
  { name: 'usunięcie z shortlisty', temporary: REMOVE_TEMPORARY, rpc: 'remove_recruitment_shortlist_entry',
    success: 'Usunięto z shortlisty.',
    run: (a, r = route) => a.removeFromShortlist(r, ids.entry, {}, new FormData()) },
  { name: 'ponowienie analizy', temporary: RETRY_TEMPORARY, rpc: 'retry_screening_analysis', retry: true,
    success: 'Zlecono analizę. Wynik pojawi się po zakończeniu przetwarzania.',
    run: (a, r = route, analysisId = ids.analysis) => a.retryAnalysis(r, analysisId, {}, form({ requestId: ids.request })) },
];
const retry = actionsUnderTest.at(-1);

async function call(action, options, ...args) {
  const run = setup(options);
  run.result = await action.run(run.actions, ...args);
  return run;
}

function refused({ result, calls, revalidated, dispatched }, sentence) {
  // Dokładny wynik: bez surowego komunikatu bazy.
  assert.deepEqual(result, { error: sentence });
  assert.deepEqual(calls, []);
  assert.deepEqual(revalidated, []);
  assert.deepEqual(dispatched, []);
}

const contextTables = ['applications', 'recruitments', 'positions', 'candidate_documents'];

for (const action of actionsUnderTest) {
  for (const table of contextTables) {
    for (const code of ['57014', 'PGRST003', '', undefined]) {
      test(`${action.name}: chwilowy błąd odczytu ${table} ${JSON.stringify(code) ?? 'bez kodu'}`, async () => {
        const error = code === undefined ? { message: RAW } : { code, message: RAW };
        refused(await call(action, { reads: { [table]: { data: null, error } } }), action.temporary);
      });
    }
  }
  test(`${action.name}: odczyt rzuca wyjątek`, async () => {
    refused(await call(action, { reads: { applications: () => { throw new TypeError(RAW); } } }), action.temporary);
  });

  // Ponowienie pokazuje komunikat ScreeningNotFoundError (jak dotąd), pozostałe akcje jedno zdanie o zgłoszeniu.
  const missing = [
    ['zgłoszenia', { applications: { data: null, error: null } }, NO_APPLICATION],
    ['rekrutacji', { recruitments: { data: null, error: null } }, 'Nie znaleziono rekrutacji.'],
    ['stanowiska', { positions: { data: null, error: null } }, 'Nie znaleziono stanowiska.'],
    ['CV tej osoby', { candidate_documents: { data: { ...context.document, candidate_id: ids.other }, error: null } }, 'Nie znaleziono CV.'],
  ];
  for (const [label, reads, own] of missing) {
    test(`${action.name}: brak ${label} bez zmian`, async () => {
      refused(await call(action, { reads }), action.retry ? own : NO_APPLICATION);
    });
  }
  test(`${action.name}: błędny identyfikator zgłoszenia bez zmian, bez zapytania o dane`, async () => {
    const noRead = () => assert.fail('unexpected read');
    refused(await call(action, { reads: { applications: noRead } }, { ...route, applicationId: 'x' }),
      action.malformed ?? NO_APPLICATION);
  });
  // Prawdziwe wyjątki Next.js: accessForSave rozpoznaje je przez unstable_rethrow, atrapy z samym digest nie.
  for (const [signal, raise] of [['NEXT_REDIRECT', () => redirect('/login')], ['NEXT_NOT_FOUND', () => notFound()]]) {
    test(`${action.name}: ${signal} z kontroli dostępu przechodzi dalej`, async () => {
      let thrown;
      try { raise(); } catch (error) { thrown = error; }
      const run = setup({ access: async () => { throw thrown; } });
      await assert.rejects(action.run(run.actions), error => error === thrown);
      assert.deepEqual(run.calls, []);
    });
  }
  test(`${action.name}: udane bez zmian`, async () => {
    const { result, calls, revalidated, dispatched } = await call(action);
    assert.deepEqual(result, { saved: true, message: action.success });
    assert.deepEqual(calls, [action.rpc]);
    assert.equal(revalidated.length, 1);
    assert.deepEqual(dispatched, action.retry ? [ids.attempt] : []);
  });
}

for (const code of ['57014', 'PGRST003', '', undefined]) for (const withData of [false, true]) {
  test(`ponowienie: chwilowy błąd odczytu analizy ${JSON.stringify(code) ?? 'bez kodu'}${withData ? ' z danymi' : ''}`, async () => {
    const error = code === undefined ? { message: RAW } : { code, message: RAW };
    refused(await call(retry, { reads: { screening_analysis_versions: { data: withData ? analysisRow : null, error } } }), RETRY_TEMPORARY);
  });
}

for (const [label, data] of [
  ['brak analizy', null],
  ['wynik oznaczony jako nieaktualny', { ...analysisRow, stale_at: STAMP }],
  ['zmienione dane wejściowe', { ...analysisRow, input_fingerprint: 'different' }],
]) {
  test(`ponowienie: ${label} bez zmian`, async () => {
    refused(await call(retry, { reads: { screening_analysis_versions: { data, error: null } } }), OUTDATED);
  });
}
test('ponowienie: błędny identyfikator analizy bez zmian', async () => {
  refused(await call(retry, {}, route, 'x'), 'Nie znaleziono analizy.');
});
test('ponowienie: niezatwierdzone CV bez zmian', async () => {
  refused(await call(retry, { reads: { candidate_documents: { data: { ...context.document, status: 'draft' }, error: null } } }),
    'Najnowsze CV wymaga sprawdzenia i zatwierdzenia anonimizacji.');
});

test('start nowej analizy (poza zakresem): komunikat błędu odczytu bez zmian', async () => {
  const run = setup({ reads: { applications: { data: null, error: { message: RAW } } } });
  const result = await run.actions.startAnalysis(route, {}, form({ requestId: ids.request }));
  assert.deepEqual(result, { error: 'Nie udało się wczytać zgłoszenia.' });
  assert.deepEqual(run.calls, []);
});
