// ROADMAP R2 SC-015m (issue #843): chwilowy błąd odczytu rekrutacji, zgłoszenia lub etapu przy zmianie, przesunięciu
// i usunięciu etapu, decyzji człowieka i autozapisie notatki nie może brzmieć jak ich brak. Akcje wykonywane
// naprawdę; atrapy tylko dla bazy, sesji i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as writeResult from '../lib/write-result.ts';

const ids = {
  company: 'aaaaaaaa-1111-4222-8333-444444444444',
  recruitment: 'bbbbbbbb-1111-4222-8333-444444444444',
  application: 'cccccccc-1111-4222-8333-444444444444',
  stage: 'dddddddd-1111-4222-8333-444444444444',
  note: 'eeeeeeee-1111-4222-8333-444444444444',
};
const STAMP = '2026-12-24T10:00:00.000Z', NEXT_STAMP = '2026-12-24T11:00:00.000Z';

const TEMPORARY = 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.';
const RECRUITMENT_MISSING = 'Nie znaleziono rekrutacji w tej firmie.';
const NOTE_MISSING = 'Nie znaleziono etapu ani zgłoszenia.';
const RAW = 'synthetic raw database message';

const file = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/interview-actions.ts', lib = '../../../../../lib/';

function load(mocks, path = file) {
  const absolute = fileURLToPath(new URL('../' + path, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}
// SC-015q (#899): prawdziwe pomocnicze wyjątki (isLoginRedirect); stub zastępuje tylko accessForSave.
const realAccess = load({ 'next/navigation': createRequire(import.meta.url)('next/navigation') }, 'lib/action-access.ts');

const rows = {
  recruitments: { id: ids.recruitment },
  applications: { id: ids.application, current_stage_id: null, human_decision: null, human_decision_reason: null },
  assessment_stages: { id: ids.stage },
  candidate_assessments: null,
  application_stage_events: null,
  application_decision_events: null,
};

// `reads` nadpisuje wynik odczytu wybranej tabeli; każdy zapis (insert, update, delete, RPC) jest rejestrowany.
async function run(action, reads = {}) {
  const writes = [], revalidated = [];
  const client = {
    from(table) {
      assert.ok(Object.hasOwn(rows, table), 'unexpected table ' + table);
      let written = false;
      const write = kind => () => { written = true; writes.push(`${kind} ${table}`); return query; };
      const query = {
        select() { return query; }, eq() { return query; }, order() { return query; }, limit() { return query; },
        insert: write('insert'), update: write('update'), delete: write('delete'),
        maybeSingle: async () => written
          ? { data: { id: ids.stage, updated_at: NEXT_STAMP }, error: null }
          : reads[table] ?? { data: rows[table], error: null },
        // Liczenie użyć etapu czeka na samo zapytanie, bez maybeSingle.
        then(resolve) { resolve({ count: 0, error: null }); },
      };
      return query;
    },
    async rpc(name) { writes.push('rpc ' + name); return { data: null, error: null }; },
  };
  const result = await action(load({
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: { ...realAccess, accessForSave: load => load },
    [lib + 'company-access']: { companyAccess: async () => ({ client, canEdit: true }) },
    [lib + 'interview-decision']: interviewDecision,
    [lib + 'write-result']: writeResult,
    [lib + 'step4-database']: { step4Client: value => value },
  }));
  return { result, writes, revalidated };
}

function form(values = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const { company, recruitment, application, stage } = ids;
const note = (text = 'Syntetyczna notatka.', expected = null) =>
  actions => actions.autosaveInterviewNote(company, recruitment, application, stage, text, expected);

const actions = [
  { name: 'zmiana nazwy etapu', write: 'update assessment_stages',
    call: a => a.renameRecruitmentStage(company, recruitment, stage, {}, form({ name: 'Rozmowa' })) },
  { name: 'zmiana kolejności etapu', write: 'rpc move_assessment_stage',
    call: a => a.reorderRecruitmentStage(company, recruitment, stage, 1, {}, form()) },
  { name: 'usunięcie etapu', write: 'delete assessment_stages',
    call: a => a.removeUnusedRecruitmentStage(company, recruitment, stage, {}, form()) },
  { name: 'przesunięcie kandydata', write: 'rpc move_application_stage',
    call: a => a.moveCandidateStage(company, recruitment, application, { stageId: null, eventId: null }, {}, form({ stageId: stage })) },
  { name: 'decyzja człowieka', write: 'rpc set_application_human_decision',
    call: a => a.saveHumanDecision(company, recruitment, application, { decision: null, reason: null, eventId: null }, {},
      form({ decision: 'on_hold', reason: 'Syntetyczne uzasadnienie.' })) },
  { name: 'autozapis notatki', write: 'insert candidate_assessments', call: note(),
    result: { saved: true, updatedAt: NEXT_STAMP } },
];

const APPLICATION_MISSING = 'Nie znaleziono zgłoszenia w tej rekrutacji. Nic nie zapisano.';
const reads = [
  ...actions.map(({ name, call }) => ({ name: 'rekrutacja, ' + name, table: 'recruitments', call, missing: RECRUITMENT_MISSING })),
  { name: 'zgłoszenie, autozapis notatki', table: 'applications', call: note(), missing: NOTE_MISSING },
  // SC-015aa (#1130): odczyt etapu albo decyzji przed zapisem.
  ...actions.slice(3, 5).map(({ name, call }) => ({ name: 'zgłoszenie, ' + name, table: 'applications', call, missing: APPLICATION_MISSING })),
  { name: 'etap, autozapis notatki', table: 'assessment_stages', call: note(), missing: NOTE_MISSING },
];

function refused({ result, writes, revalidated }, sentence) {
  assert.deepEqual(result, { error: sentence });
  assert.deepEqual(writes, []);
  assert.deepEqual(revalidated, []);
}

for (const read of reads) {
  for (const code of ['57014', 'PGRST003', '', undefined]) for (const withData of [false, true]) {
    test(`${read.name}: chwilowy błąd ${JSON.stringify(code) ?? 'bez kodu'}${withData ? ' z danymi' : ''}`, async () => {
      const error = code === undefined ? { message: RAW } : { code, message: RAW };
      refused(await run(read.call, { [read.table]: { data: withData ? rows[read.table] : null, error } }), TEMPORARY);
    });
  }
  test(`${read.name}: niepoprawny identyfikator 22P02 bez zmian`, async () => {
    refused(await run(read.call, { [read.table]: { data: null, error: { code: '22P02', message: RAW } } }), read.missing);
  });
  test(`${read.name}: brak wiersza bez błędu bez zmian`, async () => {
    refused(await run(read.call, { [read.table]: { data: null, error: null } }), read.missing);
  });
}

for (const [failing, absent] of [['applications', 'assessment_stages'], ['assessment_stages', 'applications']]) {
  test(`chwilowy błąd ${failing} i brak wiersza ${absent}: nie twierdzimy, że czegoś nie ma`, async () => {
    refused(await run(note(), { [failing]: { data: null, error: { message: RAW } },
      [absent]: { data: null, error: null } }), TEMPORARY);
  });
}

test('konflikt wersji i wymagana notatka zakończonego etapu bez zmian', async () => {
  const saved = status => ({ candidate_assessments: { data: { id: ids.note, updated_at: STAMP, status }, error: null } });
  refused(await run(note(), saved('in_progress')), 'Notatka zmieniła się w innym oknie. Odśwież przed nadpisaniem.');
  refused(await run(note('', STAMP), saved('completed')),
    'Zakończony lub pominięty etap wymaga notatki. Wpisz obserwacje albo powód pominięcia.');
});

for (const { name, call, write, result = { saved: true } } of actions) {
  test(`udane: ${name}`, async () => {
    const done = await run(call);
    assert.deepEqual(done.result, result);
    assert.deepEqual(done.writes, [write]);
    assert.equal(done.revalidated.length, 1);
  });
}

test('udane: autozapis istniejącej notatki', async () => {
  const done = await run(note('Syntetyczna poprawka.', STAMP),
    { candidate_assessments: { data: { id: ids.note, updated_at: STAMP, status: 'in_progress' }, error: null } });
  assert.deepEqual(done.result, { saved: true, updatedAt: NEXT_STAMP });
  assert.deepEqual(done.writes, ['update candidate_assessments']);
});
