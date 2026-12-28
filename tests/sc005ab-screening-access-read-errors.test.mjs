// ROADMAP R0 SC-005ab (issue #862): gdy przy akcji na ekranie analizy nie da się na chwilę sprawdzić dostępu,
// akcja zwraca zdanie dla rekrutera zamiast wyjątku, który zastępuje wypełniony formularz ekranem błędu.
// Akcje (screening/actions.ts), lib/company-access.ts, lib/action-access.ts, lib/screening-flow.ts i
// next/navigation wykonywane naprawdę; atrapy tylko dla klienta bazy, next/cache i dispatchu. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as evidence from '../lib/screening-evidence.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as shortlist from '../lib/screening-shortlist.ts';
import * as writeResult from '../lib/write-result.ts';
import * as flow from '../lib/screening-flow.ts';
import { prepareScreening } from '../lib/screening.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: uuid(1), recruitmentId: uuid(2), applicationId: uuid(3) };
const ids = { analysis: uuid(4), criterion: uuid(5), review: uuid(6), entry: uuid(7), candidate: uuid(8),
  document: uuid(9), position: uuid(10), reviewer: uuid(11), request: uuid(12), attempt: uuid(13) };
const STAMP = '2026-10-01T10:00:00Z';
const RAW = 'synthetic raw database message';
const SAVE_TEMPORARY = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const QUEUED = 'Zlecono analizę. Wynik pojawi się po zakończeniu przetwarzania.';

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

const ok = data => ({ data, error: null });
const rows = {
  companies: { id: route.companyId, owner_id: 'owner' },
  company_members: { role: 'recruiter' },
  applications: context.application, recruitments: context.recruitment, positions: context.position,
  candidate_documents: context.document, screening_analysis_versions: analysisRow,
  screening_criterion_results: { id: ids.criterion, verdict: 'supported', human_status: 'unreviewed', updated_at: STAMP },
  recruitment_shortlist_entries: { id: ids.entry, removed_at: null },
};

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

// `reads` nadpisuje odczyt tabeli (funkcja może rzucić); każde RPC, zapis, dispatch i revalidatePath są rejestrowane.
function setup(reads = {}, user = { id: 'user' }) {
  const calls = [], revalidated = [], dispatched = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      assert.ok(Object.hasOwn(rows, table), table);
      const result = async () => (reads[table] ? reads[table]() : ok(rows[table]));
      const query = {
        select: () => query, eq: () => query, limit: () => query, maybeSingle: result,
        // Lista kryteriów (przegląd analizy) jest awaitowana bez maybeSingle.
        order: () => (table === 'screening_criterion_results' ? Promise.resolve(ok([{ id: ids.criterion, verdict: null }])) : query),
        insert: () => { calls.push(table); return query; }, update: () => { calls.push(table); return query; },
      };
      return query;
    },
    async rpc(name) { calls.push(name); return ok([{ attempt_id: ids.attempt, execution_status: 'pending' }]); },
  };
  const lib = '../../../../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    [lib + 'screening-evidence']: evidence,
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

// [akcja, wywołanie, zdanie przy błędzie dostępu, odmowa tylko-do-odczytu, RPC i komunikat sukcesu]
const actions = [
  ['startAnalysis', a => a.startAnalysis(route, {}, form({ requestId: ids.request })),
    'Nie rozpoczęto analizy z powodu chwilowego błędu. Spróbuj ponownie.', READ_ONLY, 'start_screening_analysis', QUEUED],
  ['retryAnalysis', a => a.retryAnalysis(route, ids.analysis, {}, form({ requestId: ids.request })),
    'Nie ponowiono analizy z powodu chwilowego błędu. Spróbuj ponownie.', READ_ONLY, 'retry_screening_analysis', QUEUED],
  ['reviewAnalysis', a => a.reviewAnalysis(route, ids.analysis, {}, form({ reviewVersion: '0', disposition: 'approved', confirmed: 'on' })),
    SAVE_TEMPORARY, READ_ONLY, 'review_screening_result', 'Zapisano przegląd. Oryginalny wynik AI pozostał bez zmian.'],
  ['reviewEvidenceRow', a => a.reviewEvidenceRow(route, ids.analysis, ids.criterion, {}, form({ updatedAt: STAMP, intent: 'accepted' })),
    SAVE_TEMPORARY, 'Nie masz uprawnień do edycji.', 'review_screening_evidence_row', 'Zapisano decyzję człowieka.'],
  ['addToShortlist', a => a.addToShortlist(route, {}, form({ analysisId: ids.analysis, reviewId: ids.review, policyVersion: 'screening-ranking-v1' })),
    'Nic nie dodano z powodu chwilowego błędu. Spróbuj ponownie.', READ_ONLY, 'add_recruitment_shortlist_entry', 'Dodano do shortlisty.'],
  ['removeFromShortlist', a => a.removeFromShortlist(route, ids.entry, {}, new FormData()),
    'Nic nie usunięto z powodu chwilowego błędu. Spróbuj ponownie.', READ_ONLY, 'remove_recruitment_shortlist_entry', 'Usunięto z shortlisty.'],
];

const failed = () => ({ data: null, error: { code: '57014', message: RAW } });
const thrown = () => { throw new TypeError(RAW); };
const failures = [
  ['odczyt firmy', { companies: failed }],
  ['odczyt uprawnień', { company_members: failed }],
  ['zerwane połączenie przy firmie', { companies: thrown }],
  ['zerwane połączenie przy uprawnieniach', { company_members: thrown }],
];

function untouched({ calls, revalidated, dispatched }) {
  assert.deepEqual(calls, []);
  assert.deepEqual(revalidated, []);
  assert.deepEqual(dispatched, []);
}

for (const [name, act, temporary, readOnly, rpc, success] of actions) {
  for (const [label, reads] of failures) test(`${name}: ${label} — zdanie zamiast wyjątku, nic nie zapisano ani nie wysłano`, async t => {
    const log = t.mock.method(console, 'error', () => {});
    const run = setup(reads);
    // Dokładny wynik: bez surowego komunikatu bazy.
    assert.deepEqual(await act(run.actions), { error: temporary });
    untouched(run);
    assert.equal(log.mock.callCount(), 1, 'błąd zostaje w logu serwera');
  });
  test(`${name}: bez sesji nadal przekierowuje do logowania`, async () => {
    const run = setup({}, null);
    await assert.rejects(act(run.actions), error => /^NEXT_REDIRECT;.*;\/login;/.test(error.digest));
    untouched(run);
  });
  test(`${name}: cudza lub nieistniejąca firma nadal daje „nie znaleziono”`, async () => {
    const run = setup({ companies: () => ok(null) });
    await assert.rejects(act(run.actions), error => /^NEXT_HTTP_ERROR_FALLBACK;404$/.test(error.digest));
    untouched(run);
  });
  test(`${name}: odmowa przy dostępie tylko do odczytu bez zmian`, async () => {
    const run = setup({ company_members: () => ok({ role: 'viewer' }) });
    assert.deepEqual(await act(run.actions), { error: readOnly });
    untouched(run);
  });
  test(`${name}: udane bez zmian`, async () => {
    const run = setup();
    assert.deepEqual(await act(run.actions), { saved: true, message: success });
    assert.deepEqual(run.calls, [rpc]);
    assert.equal(run.revalidated.length, 1);
    assert.deepEqual(run.dispatched, success === QUEUED ? [ids.attempt] : []);
  });
}
