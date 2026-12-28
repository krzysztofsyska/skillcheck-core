// ROADMAP R1 SC-014r (issue #831): chwilowy błąd odczytu przy zapisie oceny i wydawaniu dostępu do testu
// nie może brzmieć jak brak wiersza. Akcje (competency-actions.ts) wykonywane naprawdę; atrapy tylko dla
// bazy, sesji, next/cache i bramki pakietu/ekranu. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as staff from '../lib/competency-staff.ts';
import * as competencyTest from '../lib/competency-test.ts';
import * as staffResponse from '../lib/competency-staff-response.ts';
import { exerciseUuid } from '../lib/exercise-context-identity.ts';

const ids = {
  company: 'aaaaaaaa-1111-4222-8333-444444444444',
  recruitment: 'bbbbbbbb-1111-4222-8333-444444444444',
  application: 'cccccccc-1111-4222-8333-444444444444',
  definition: 'dddddddd-1111-4222-8333-444444444444',
  attempt: 'eeeeeeee-1111-4222-8333-444444444444',
  requestKey: 'ffffffff-1111-4222-8333-444444444444',
};
const route = { companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application };

const REVIEW_TEMPORARY = 'Nie zapisano oceny z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const ISSUE_TEMPORARY = 'Nie wydano dostępu z powodu chwilowego błędu. Spróbuj ponownie.';
const RAW = 'synthetic raw database message';
const ORIGIN = 'https://broker.example.test';
const TOKEN = 'ab'.repeat(32);
const WRITES = ['save_competency_test_review', 'create_competency_test_grant'];

const definition = { title: 'Test planowania', kind: 'competency_test', instructions: 'Zaplanuj działanie',
  expectedOutput: 'Plan', durationMinutes: 20,
  criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] };
const answer = { companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application,
  attemptId: ids.attempt, definitionId: ids.definition, workSample: 'Najpierw ustalę cel i terminy.' };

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

// `response` i `entry` to wyniki odczytów; wszystkie wywołania RPC są zapisywane.
function setup({ response = { data: answer, error: null }, entry = { data: { id: ids.definition, definition }, error: null } } = {}) {
  const calls = [], revalidated = [];
  const query = { select() { return query; }, eq() { return query; }, maybeSingle: async () => entry };
  const client = {
    from(table) { assert.equal(table, 'exercise_definition_entries'); return query; },
    async rpc(name) {
      calls.push(name);
      if (name === 'read_competency_test_response') return response;
      if (name === 'list_competency_test_access') return { data: { cancelled: false, shortlisted: true, access: [] }, error: null };
      if (name === 'save_competency_test_review') return { data: null, error: null };
      if (name === 'create_competency_test_grant') return { data: { token: TOKEN }, error: null };
      throw new Error('unexpected rpc ' + name);
    },
  };
  const lib = '../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/competency-actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'behavior-context']: { loadBehaviorContext: async () => ({ client, canEdit: true }) },
    [lib + 'action-access']: { accessForSave: load => load, accessReadFailed: 'test' },
    [lib + 'exercise-context']: { exerciseUuid },
    [lib + 'competency-staff']: staff,
    [lib + 'competency-test']: competencyTest,
    [lib + 'competency-staff-response']: staffResponse,
    [lib + 'candidate-report-competency']: {
      competencyScreensMode: () => 'preview',
      competencyScreenAccess: async () => ({ allowed: true, refusal: null }),
    },
  });
  return { actions, calls, revalidated };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function save(options) {
  const run = setup(options);
  run.result = await run.actions.saveCompetencyReview(route, ids.attempt, 0, {},
    form({ 'rating-0': 'meets', 'evidence-0': 'ustalę cel' }));
  return run;
}

async function issue(options) {
  const run = setup(options), before = process.env.COMPETENCY_BROKER_ORIGIN;
  process.env.COMPETENCY_BROKER_ORIGIN = ORIGIN;
  try {
    run.result = await run.actions.issueCompetencyGrant(route, ids.definition, {},
      form({ requestKey: ids.requestKey, hours: '24' }));
  } finally {
    if (before === undefined) delete process.env.COMPETENCY_BROKER_ORIGIN;
    else process.env.COMPETENCY_BROKER_ORIGIN = before;
  }
  return run;
}

function refused({ result, calls, revalidated }, sentence) {
  // Dokładny wynik: bez `confirmed` (formularz zachowuje klucz żądania) i bez surowego komunikatu bazy.
  assert.deepEqual(result, { error: sentence });
  assert.deepEqual(calls.filter(name => WRITES.includes(name)), []);
  assert.deepEqual(revalidated, []);
}

const reads = [
  { name: 'odpowiedź przy zapisie oceny', key: 'response', run: save, data: answer,
    temporary: REVIEW_TEMPORARY, missing: 'Odpowiedź jest niedostępna.' },
  { name: 'wersja zadania przy zapisie oceny', key: 'entry', run: save, data: { definition },
    temporary: REVIEW_TEMPORARY, missing: 'Wersja zadania jest niedostępna.' },
  { name: 'wersja testu przy wydaniu dostępu', key: 'entry', run: issue, data: { id: ids.definition, definition },
    temporary: ISSUE_TEMPORARY, missing: 'Nie znaleziono wersji testu.' },
];

for (const read of reads) {
  for (const code of ['57014', 'PGRST003', '', undefined]) for (const withData of [false, true]) {
    test(`${read.name}: chwilowy błąd ${JSON.stringify(code) ?? 'bez kodu'}${withData ? ' z danymi' : ''}`, async () => {
      const error = code === undefined ? { message: RAW } : { code, message: RAW };
      refused(await read.run({ [read.key]: { data: withData ? read.data : null, error } }), read.temporary);
    });
  }
  for (const code of ['PT404', '42501', 'PT402', 'PGRST202', '42883']) {
    test(`${read.name}: odmowa ${code} bez zmian`, async () => {
      refused(await read.run({ [read.key]: { data: null, error: { code, message: RAW } } }), read.missing);
    });
  }
  test(`${read.name}: brak wiersza bez błędu bez zmian`, async () => {
    refused(await read.run({ [read.key]: { data: null, error: null } }), read.missing);
  });
}

test('wydanie dostępu: wersja innego rodzaju bez zmian', async () => {
  const other = { id: ids.definition, definition: { ...definition, kind: 'work_sample' } };
  refused(await issue({ entry: { data: other, error: null } }), 'Nie znaleziono wersji testu.');
});

test('udany zapis oceny bez zmian', async () => {
  const { result, calls, revalidated } = await save();
  assert.deepEqual(result, { message: 'Zapisano nową wersję oceny z dowodami.' });
  assert.deepEqual(calls, ['read_competency_test_response', 'save_competency_test_review']);
  assert.equal(revalidated.length, 1);
});

test('udane wydanie dostępu z linkiem bez zmian', async () => {
  const { result, calls, revalidated } = await issue();
  const { linkNote, ...rest } = result;
  assert.deepEqual(rest, { confirmed: true, link: `${ORIGIN}/zadanie-kompetencyjne#grant=${TOKEN}` });
  assert.match(linkNote, /^Kandydat musi rozpocząć test do .+ \(czasu polskiego\)\./);
  assert.deepEqual(calls, ['list_competency_test_access', 'create_competency_test_grant']);
  assert.equal(revalidated.length, 1);
});
