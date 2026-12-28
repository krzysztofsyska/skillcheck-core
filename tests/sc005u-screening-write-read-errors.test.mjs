// ROADMAP SC-005u (issue #834): chwilowy błąd odczytu przy przeglądzie analizy i shortliście nie może
// brzmieć jak brak albo zastąpienie wiersza. Akcje (screening/actions.ts) wykonywane naprawdę; atrapy tylko
// dla bazy, sesji, next/cache i wczytania kontekstu/dispatchu. Dane syntetyczne.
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

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: uuid(1), recruitmentId: uuid(2), applicationId: uuid(3) };
const ids = { analysis: uuid(4), criterion: uuid(5), review: uuid(6), entry: uuid(7), other: uuid(8), document: uuid(9) };
const STAMP = '2026-10-01T10:00:00Z';

const REVIEW_TEMPORARY = 'Nie zapisano przeglądu z powodu chwilowego błędu. Spróbuj ponownie.';
const ROW_TEMPORARY = 'Nie zapisano zmiany z powodu chwilowego błędu. Spróbuj ponownie.';
const ADD_TEMPORARY = 'Nic nie dodano z powodu chwilowego błędu. Spróbuj ponownie.';
const REMOVE_TEMPORARY = 'Nic nie usunięto z powodu chwilowego błędu. Spróbuj ponownie.';
const NOT_COMPLETED = 'Przegląd jest dostępny tylko dla ukończonej analizy.';
const REPLACED = 'Analiza została zastąpiona. Otwórz najnowszy wynik i ponów przegląd.';
const NOT_READY = 'Wynik nie jest gotowy.';
const NO_ROW = 'Nie znaleziono wiersza macierzy.';
const ADD_CHANGED = shortlist.shortlistError('PT409', 'add');
const REMOVE_CHANGED = shortlist.shortlistError('PT409', 'remove');
const RAW = 'synthetic raw database message';

const analysisRow = { id: ids.analysis, company_id: route.companyId, candidate_document_id: ids.document,
  execution_status: 'completed', input_cv_text_snapshot: 'Tworzę raporty.', stale_at: null };
const matrixRow = { id: ids.criterion, verdict: 'supported', human_status: 'unreviewed', updated_at: STAMP };
const entryRow = { id: ids.entry, removed_at: null };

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

// `analysis`, `latest`, `row`, `entry` to wyniki odczytów; wszystkie wywołania RPC są zapisywane.
function setup({
  analysis = { data: analysisRow, error: null },
  latest = { data: { id: ids.analysis }, error: null },
  row = { data: matrixRow, error: null },
  entry = { data: entryRow, error: null },
} = {}) {
  const calls = [], revalidated = [];
  const client = {
    from(table) {
      let columns;
      const single = () => {
        if (table === 'screening_analysis_versions') return columns === 'id' ? latest : analysis;
        if (table === 'screening_criterion_results') return row;
        assert.equal(table, 'recruitment_shortlist_entries');
        return entry;
      };
      const query = {
        select(value) { columns = value; return query; },
        eq() { return query; },
        limit() { return query; },
        // Lista kryteriów (przegląd analizy) jest awaitowana bez maybeSingle.
        order() { return table === 'screening_criterion_results'
          ? Promise.resolve({ data: [{ id: ids.criterion, verdict: null }], error: null }) : query; },
        maybeSingle: async () => single(),
      };
      return query;
    },
    async rpc(name) { calls.push(name); return { data: null, error: null }; },
  };
  const lib = '../../../../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'screening-evidence']: evidence,
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: { companyAccess: async () => ({ client, canEdit: true }) },
    [lib + 'screening-flow']: { loadScreeningContext: async () => ({}), runScreeningCommand: async () => assert.fail('unexpected command') },
    [lib + 'screening-dispatch']: { dispatchScreeningWorker: async () => assert.fail('unexpected dispatch'), screeningAiUserEnabled: () => false },
    [lib + 'screening-ui']: screeningUi,
    [lib + 'screening-shortlist']: shortlist,
    [lib + 'write-result']: writeResult,
  });
  return { actions, calls, revalidated };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function call(options, action) {
  const run = setup(options);
  run.result = await action(run.actions);
  return run;
}
const review = options => call(options, a => a.reviewAnalysis(route, ids.analysis, {},
  form({ reviewVersion: '0', disposition: 'approved', confirmed: 'on' })));
const reviewRow = options => call(options, a => a.reviewEvidenceRow(route, ids.analysis, ids.criterion, {},
  form({ updatedAt: STAMP, intent: 'accepted' })));
const add = options => call(options, a => a.addToShortlist(route, {},
  form({ analysisId: ids.analysis, reviewId: ids.review, policyVersion: 'screening-ranking-v1' })));
const remove = options => call(options, a => a.removeFromShortlist(route, ids.entry, {}, new FormData()));

function refused({ result, calls, revalidated }, sentence) {
  // Dokładny wynik: bez surowego komunikatu bazy.
  assert.deepEqual(result, { error: sentence });
  assert.deepEqual(calls, []);
  assert.deepEqual(revalidated, []);
}

const reads = [
  { name: 'analiza przy przeglądzie', key: 'analysis', run: review, data: analysisRow,
    temporary: REVIEW_TEMPORARY, missing: NOT_COMPLETED,
    changed: [['nieukończona', { ...analysisRow, execution_status: 'processing' }, NOT_COMPLETED]] },
  { name: 'najnowsza analiza przy przeglądzie', key: 'latest', run: review, data: { id: ids.analysis },
    temporary: REVIEW_TEMPORARY, missing: REPLACED,
    changed: [['zastąpiona', { id: ids.other }, REPLACED]] },
  { name: 'analiza przy wierszu macierzy', key: 'analysis', run: reviewRow, data: analysisRow,
    temporary: ROW_TEMPORARY, missing: NOT_READY,
    changed: [['nieukończona', { ...analysisRow, execution_status: 'processing' }, NOT_READY]] },
  { name: 'wiersz macierzy', key: 'row', run: reviewRow, data: matrixRow,
    temporary: ROW_TEMPORARY, missing: NO_ROW,
    changed: [['bez werdyktu', { ...matrixRow, verdict: null }, NO_ROW]] },
  { name: 'najnowsza analiza przy dodaniu do shortlisty', key: 'latest', run: add, data: { id: ids.analysis },
    temporary: ADD_TEMPORARY, missing: ADD_CHANGED,
    changed: [['zastąpiona', { id: ids.other }, ADD_CHANGED]] },
  { name: 'wpis przy usunięciu z shortlisty', key: 'entry', run: remove, data: entryRow,
    temporary: REMOVE_TEMPORARY, missing: REMOVE_CHANGED,
    changed: [['już usunięty', { ...entryRow, removed_at: STAMP }, REMOVE_CHANGED]] },
];

for (const read of reads) {
  for (const code of ['57014', 'PGRST003', '', undefined]) for (const withData of [false, true]) {
    test(`${read.name}: chwilowy błąd ${JSON.stringify(code) ?? 'bez kodu'}${withData ? ' z danymi' : ''}`, async () => {
      const error = code === undefined ? { message: RAW } : { code, message: RAW };
      refused(await read.run({ [read.key]: { data: withData ? read.data : null, error } }), read.temporary);
    });
  }
  test(`${read.name}: brak wiersza bez błędu bez zmian`, async () => {
    refused(await read.run({ [read.key]: { data: null, error: null } }), read.missing);
  });
  for (const [label, data, sentence] of read.changed) {
    test(`${read.name}: ${label} bez zmian`, async () => {
      refused(await read.run({ [read.key]: { data, error: null } }), sentence);
    });
  }
}

const successes = [
  { name: 'przegląd analizy', run: review, rpc: 'review_screening_result', message: 'Zapisano przegląd. Oryginalny wynik AI pozostał bez zmian.' },
  { name: 'decyzja w wierszu', run: reviewRow, rpc: 'review_screening_evidence_row', message: 'Zapisano decyzję człowieka.' },
  { name: 'dodanie do shortlisty', run: add, rpc: 'add_recruitment_shortlist_entry', message: 'Dodano do shortlisty.' },
  { name: 'usunięcie z shortlisty', run: remove, rpc: 'remove_recruitment_shortlist_entry', message: 'Usunięto z shortlisty.' },
];

for (const success of successes) {
  test(`udane: ${success.name} bez zmian`, async () => {
    const { result, calls, revalidated } = await success.run();
    assert.deepEqual(result, { saved: true, message: success.message });
    assert.deepEqual(calls, [success.rpc]);
    assert.equal(revalidated.length, 1);
  });
}
