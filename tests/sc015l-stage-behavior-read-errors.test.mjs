// ROADMAP R2 SC-015l (issue #836): chwilowy błąd odczytu przy dodaniu etapu, zapisie postępu etapu i ocenie
// zachowania nie może brzmieć jak brak rekrutacji, zgłoszenia lub etapu. Akcje wykonywane naprawdę; atrapy
// tylko dla bazy, sesji i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as assessmentFields from '../lib/assessment-fields.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as behaviorAssessment from '../lib/behavior-assessment.ts';
import * as writeResult from '../lib/write-result.ts';

const ids = {
  company: 'aaaaaaaa-1111-4222-8333-444444444444',
  recruitment: 'bbbbbbbb-1111-4222-8333-444444444444',
  application: 'cccccccc-1111-4222-8333-444444444444',
  stage: 'dddddddd-1111-4222-8333-444444444444',
  position: 'eeeeeeee-1111-4222-8333-444444444444',
};
const STAMP = '2026-12-24T10:00:00.000Z', NEXT_STAMP = '2026-12-24T11:00:00.000Z';

const STAGE_TEMPORARY = 'Nie dodano etapu z powodu chwilowego błędu. Dane pozostały w formularzu. Spróbuj ponownie.';
const PROGRESS_TEMPORARY = 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.';
const BEHAVIOR_TEMPORARY = 'Nie zapisano oceny z powodu chwilowego błędu. Uzasadnienie pozostało w formularzu. Spróbuj ponownie.';
const PROGRESS_MISSING = 'Nie znaleziono zgłoszenia lub etapu w tej rekrutacji.';
const CONFLICT = 'Dane zmieniły się w innym oknie. Skopiuj notatkę, odśwież stronę i porównaj wersje.';
const RAW = 'synthetic raw database message';

const dir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';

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

const rows = {
  recruitments: { id: ids.recruitment },
  applications: { id: ids.application },
  assessment_stages: { id: ids.stage },
  candidate_assessments: null,
};

// `reads` nadpisuje wynik odczytu wybranej tabeli; każdy zapis (insert, update, RPC) jest rejestrowany.
function setup(reads) {
  const writes = [], revalidated = [];
  const client = {
    from(table) {
      assert.ok(Object.hasOwn(rows, table), 'unexpected table ' + table);
      const query = {
        select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null },
        insert() {
          writes.push(table);
          const done = Promise.resolve({ data: null, error: null });
          return Object.assign(done, {
            select: () => ({ single: async () => ({ data: { updated_at: NEXT_STAMP }, error: null }) }),
          });
        },
        update() { writes.push(table); return query; },
      };
      return query;
    },
    async rpc(name) { writes.push(name); return { data: 1, error: null }; },
  };
  const actions = file => load(dir + file, {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: { companyAccess: async () => ({ client, canEdit: true }) },
    [lib + 'assessment-fields']: assessmentFields,
    [lib + 'position-fields']: positionFields,
    [lib + 'behavior-assessment']: behaviorAssessment,
    [lib + 'write-result']: writeResult,
  });
  return { actions, writes, revalidated };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function addStage(reads = {}) {
  const run = setup(reads);
  run.result = await run.actions('assessment-actions.ts').addAssessmentStage(ids.company, ids.recruitment, {},
    form({ name: 'Rozmowa', description: 'Syntetyczny opis.', sequence: '1' }));
  return run;
}

async function progress(reads = {}, expectedUpdatedAt = '') {
  const run = setup(reads);
  run.result = await run.actions('assessment-actions.ts').saveAssessmentProgress(ids.company, ids.recruitment,
    ids.application, ids.stage, {}, form({ status: 'in_progress', notes: 'Syntetyczna notatka.', expectedUpdatedAt }));
  return run;
}

async function behavior(reads = {}) {
  const run = setup(reads);
  run.result = await run.actions('behavior-actions.ts').saveBehaviorAssessment(ids.company, ids.recruitment,
    ids.application, positionFields.behaviorAreas[0][0], 0, ids.position, STAMP, {},
    form({ rating: 'meets', evidence: 'Syntetyczne działanie i rezultat.' }));
  return run;
}

function refused({ result, writes, revalidated }, sentence) {
  assert.deepEqual(result, { error: sentence });
  assert.deepEqual(writes, []);
  assert.deepEqual(revalidated, []);
}

const reads = [
  { name: 'rekrutacja przy dodaniu etapu', table: 'recruitments', run: addStage,
    temporary: STAGE_TEMPORARY, missing: 'Nie znaleziono rekrutacji w tej firmie.', malformed: true },
  { name: 'zgłoszenie przy zapisie postępu', table: 'applications', run: progress,
    temporary: PROGRESS_TEMPORARY, missing: PROGRESS_MISSING, malformed: true },
  { name: 'etap przy zapisie postępu', table: 'assessment_stages', run: progress,
    temporary: PROGRESS_TEMPORARY, missing: PROGRESS_MISSING, malformed: true },
  // Identyfikatory są tu sprawdzane wzorcem przed odczytem, więc 22P02 nie wystąpi.
  { name: 'zgłoszenie przy ocenie zachowania', table: 'applications', run: behavior,
    temporary: BEHAVIOR_TEMPORARY, missing: 'Nie znaleziono zgłoszenia w tej rekrutacji.', malformed: false },
];

for (const read of reads) {
  for (const code of ['57014', 'PGRST003', '', undefined]) for (const withData of [false, true]) {
    test(`${read.name}: chwilowy błąd ${JSON.stringify(code) ?? 'bez kodu'}${withData ? ' z danymi' : ''}`, async () => {
      const error = code === undefined ? { message: RAW } : { code, message: RAW };
      refused(await read.run({ [read.table]: { data: withData ? rows[read.table] : null, error } }), read.temporary);
    });
  }
  if (read.malformed) test(`${read.name}: niepoprawny identyfikator 22P02 bez zmian`, async () => {
    refused(await read.run({ [read.table]: { data: null, error: { code: '22P02', message: RAW } } }), read.missing);
  });
  test(`${read.name}: brak wiersza bez błędu bez zmian`, async () => {
    refused(await read.run({ [read.table]: { data: null, error: null } }), read.missing);
  });
}

test('chwilowy błąd jednego odczytu i brak drugiego wiersza: nie twierdzimy, że czegoś nie ma', async () => {
  refused(await progress({ applications: { data: null, error: null },
    assessment_stages: { data: null, error: { message: RAW } } }), PROGRESS_TEMPORARY);
});

test('konflikt wersji postępu bez zmian', async () => {
  refused(await progress({}, STAMP), CONFLICT);
});

for (const [name, run, writes, result] of [
  ['dodanie etapu', addStage, ['assessment_stages'], { saved: true }],
  ['zapis postępu', progress, ['candidate_assessments'], { saved: true, updatedAt: NEXT_STAMP }],
  ['ocena zachowania', behavior, ['save_behavior_assessment'], { saved: true }],
]) {
  test(`udane: ${name}`, async () => {
    const done = await run();
    assert.deepEqual(done.result, result);
    assert.deepEqual(done.writes, writes);
    assert.equal(done.revalidated.length, 1);
  });
}
