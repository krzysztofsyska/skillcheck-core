// ROADMAP R1 SC-014s (issue #849): chwilowy błąd wczytania firmy, zgłoszenia lub rekrutacji przy zapisie oceny
// testu, obserwacji, zadania i decyzji o propozycji AI nie może rzucać wyjątku, bo ekran błędu zastępuje
// wypełniony formularz. Prawdziwe są akcje, loadery dostępu, accessForSave i wyjątki next/navigation;
// atrapy tylko dla klienta bazy, next/cache i bramki pakietu. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as staff from '../lib/competency-staff.ts';
import * as competencyTest from '../lib/competency-test.ts';
import * as staffResponse from '../lib/competency-staff-response.ts';
import * as identity from '../lib/exercise-context-identity.ts';
import * as definitions from '../lib/exercise-definition.ts';
import * as editor from '../lib/exercise-editor.ts';
import * as aiReview from '../lib/exercise-ai-review.ts';
import * as observation from '../lib/exercise-observation.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as writeResult from '../lib/write-result.ts';

const id = n => `${String(n).repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), definition: id('d'), attempt: id('e'),
  requestKey: id('f'), position: id('1'), candidate: id('2'), exercise: id('3'), grant: id('4'), user: id('5'), owner: id('6') };
const route = { companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application };
const stamp = '2026-12-24T10:00:00+00:00';
const RAW = 'synthetic raw database message';
const SAVE = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const GRANT = 'Nie wykonano tej operacji z powodu chwilowego błędu. Spróbuj ponownie.';
const APPROVE = 'Nie zatwierdzono propozycji z powodu chwilowego błędu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';

const definition = { title: 'Test planowania', kind: 'competency_test', instructions: 'Zaplanuj działanie',
  expectedOutput: 'Plan', durationMinutes: 20,
  criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] };
const entry = { id: ids.definition, company_id: ids.company, recruitment_id: ids.recruitment, exercise_id: ids.exercise,
  position_updated_at: stamp, definition };
const answer = { ...route, attemptId: ids.attempt, definitionId: ids.definition, workSample: 'Najpierw ustalę cel i terminy.' };

const requireNext = createRequire(import.meta.url);
const navigation = requireNext('next/navigation');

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

const rows = {
  companies: { id: ids.company, owner_id: ids.owner },
  company_members: { role: 'recruiter' },
  applications: { id: ids.application, candidate_id: ids.candidate },
  recruitments: { id: ids.recruitment, company_id: ids.company, position_id: ids.position, status: 'open' },
  candidates: { first_name: 'Testowy', last_name: 'Kandydat' },
  positions: { id: ids.position, company_id: ids.company, status: 'active' },
  exercise_definition_entries: entry,
};
const activeGrant = { grantId: ids.grant, definitionId: ids.definition, revision: 1, state: 'active' };

// `reads` nadpisuje wynik odczytu tabeli; `user: null` to brak sesji. Każde wywołanie RPC jest zapisywane.
function setup({ reads = {}, user = { id: ids.user }, grants = [] } = {}) {
  const calls = [], revalidated = [];
  const replies = {
    read_competency_test_response: answer, list_competency_test_access: {},
    create_competency_test_grant: { token: 'ab'.repeat(32) }, rotate_competency_test_grant: { token: 'cd'.repeat(32) },
    read_exercise_ai_proposal: { definitionEntry: entry },
  };
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name) { calls.push(name); return { data: replies[name] ?? 'saved-id', error: null }; },
  };
  const next = { 'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation };
  const company = load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } });
  const behaviorContext = load('lib/behavior-context.ts', { ...next, './company-access': company });
  const exercise = load('lib/exercise-context.ts',
    { ...next, './company-access': company, './exercise-context-identity': identity });
  const lib = '../../../../../lib/';
  const mocks = {
    ...next,
    [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'company-access']: company, [lib + 'behavior-context']: behaviorContext, [lib + 'exercise-context']: exercise,
    [lib + 'competency-staff']: { ...staff,
      parseCompetencyAccess: () => ({ cancelled: false, shortlisted: true, access: grants }) },
    [lib + 'competency-test']: competencyTest, [lib + 'competency-staff-response']: staffResponse,
    [lib + 'candidate-report-competency']: { competencyScreensMode: () => 'preview',
      competencyScreenAccess: async () => ({ allowed: true, refusal: null }) },
    [lib + 'exercise-definition']: definitions, [lib + 'exercise-editor']: editor, [lib + 'exercise-ai-review']: aiReview,
    [lib + 'exercise-observation']: observation, [lib + 'behavior-assessment']: behavior,
    [lib + 'write-result']: writeResult,
    [lib + 'method-binding']: { bindMethodToDefinitions: async () => {} },
  };
  const actions = file => load(`app/dashboard/[companyId]/recruitments/[recruitmentId]/${file}.ts`, mocks);
  return { actions, calls, revalidated };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
const definitionForm = () => form({ kind: definition.kind, title: definition.title, instructions: definition.instructions,
  expectedOutput: definition.expectedOutput, durationMinutes: '20', ...definition.criteria[0] });
const aiContext = { recruitmentId: ids.recruitment, exerciseId: ids.exercise, definitionId: ids.definition, positionUpdatedAt: stamp };
const editorContext = { recruitmentId: ids.recruitment, exerciseId: ids.exercise, expectedVersion: 1,
  positionId: ids.position, positionUpdatedAt: stamp };
const grantForm = () => form({ requestKey: ids.requestKey, hours: '24' });

// tables: odczyty wykonywane przy wczytaniu dostępu; write: funkcja bazy wywołana przy powodzeniu.
const application = ['companies', 'company_members', 'applications', 'recruitments', 'candidates', 'positions'];
const recruitment = ['companies', 'company_members', 'recruitments', 'positions'];
const cases = [
  { name: 'saveCompetencyReview', file: 'competency-actions', tables: application, temporary: SAVE,
    readOnly: 'Brak uprawnień do oceny.', write: 'save_competency_test_review',
    run: action => action(route, ids.attempt, 0, {}, form({ 'rating-0': 'meets', 'evidence-0': 'ustalę cel' })) },
  { name: 'issueCompetencyGrant', file: 'competency-actions', tables: application, temporary: GRANT,
    readOnly: 'Brak uprawnień do zarządzania testem.', write: 'create_competency_test_grant',
    run: action => action(route, ids.definition, {}, grantForm()) },
  { name: 'rotateCompetencyGrant', file: 'competency-actions', tables: application, temporary: GRANT, grants: [activeGrant],
    readOnly: 'Brak uprawnień do zarządzania testem.', write: 'rotate_competency_test_grant',
    run: action => action(route, ids.grant, 1, {}, grantForm()) },
  { name: 'revokeCompetencyGrant', file: 'competency-actions', tables: application, temporary: GRANT, grants: [activeGrant],
    readOnly: 'Brak uprawnień do zarządzania testem.', write: 'revoke_competency_test_grant',
    run: action => action(route, ids.grant, {}, grantForm()) },
  { name: 'saveExerciseObservations', file: 'exercise-observation-actions', tables: application, temporary: SAVE,
    readOnly: READ_ONLY, write: 'save_exercise_observations',
    run: action => action(route, ids.definition, 0, {}, form({ workSample: 'Praca', rating: 'meets', evidence: 'Podał plan działania' })) },
  { name: 'approveExerciseAiProposal', file: 'exercise-ai-actions', tables: recruitment, temporary: APPROVE,
    readOnly: READ_ONLY, write: 'approve_exercise_ai_proposal',
    run: action => action(ids.company, aiContext, {}, form({ confirm: 'yes' })) },
  { name: 'editExerciseAiProposal', file: 'exercise-ai-actions', tables: recruitment, temporary: SAVE,
    readOnly: 'Nie można teraz edytować zadania w tej rekrutacji.', write: 'edit_exercise_ai_proposal',
    run: action => action(ids.company, aiContext, stamp, {}, definitionForm()) },
  { name: 'rejectExerciseAiProposal', file: 'exercise-ai-actions', tables: recruitment, temporary: SAVE,
    readOnly: 'Nie można teraz odrzucić propozycji w tej rekrutacji.', write: 'reject_exercise_ai_proposal',
    run: action => action(ids.company, aiContext, {}, form({ reason: 'Za łatwe zadanie' })) },
  { name: 'saveExerciseDefinition', file: 'exercise-actions', tables: ['companies', 'company_members'], temporary: SAVE,
    readOnly: READ_ONLY, write: 'save_exercise_definition',
    run: action => action(ids.company, editorContext, {}, definitionForm()) },
];

async function perform(item, options = {}) {
  const env = { EXERCISE_AI_ENABLED: 'true', COMPETENCY_BROKER_ORIGIN: 'https://broker.example.test' };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const log = console.error;
  console.error = () => {};
  const run = setup({ grants: item.grants, ...options });
  try { run.result = await item.run(run.actions(item.file)[item.name]); }
  catch (error) { run.thrown = error; }
  finally {
    console.error = log;
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  return run;
}
const untouched = run => { assert.deepEqual(run.calls, []); assert.deepEqual(run.revalidated, []); };

for (const item of cases) {
  for (const table of item.tables) test(`${item.name}: chwilowy błąd odczytu ${table} nie rzuca wyjątku`, async () => {
    const run = await perform(item, { reads: { [table]: { data: null, error: { code: '57014', message: RAW } } } });
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, { error: item.temporary });
    untouched(run);
  });
  test(`${item.name}: brak sesji nadal przekierowuje do logowania`, async () => {
    const run = await perform(item, { user: null });
    assert.match(String(run.thrown?.digest), /^NEXT_REDIRECT;.*\/login;/);
    untouched(run);
  });
  test(`${item.name}: brak firmy to nadal „nie znaleziono”`, async () => {
    const run = await perform(item, { reads: { companies: { data: null, error: null } } });
    assert.match(String(run.thrown?.digest), /^NEXT_HTTP_ERROR_FALLBACK;404$/);
    untouched(run);
  });
  test(`${item.name}: osoba tylko z odczytem czyta dotychczasową odmowę`, async () => {
    const run = await perform(item, { reads: { company_members: { data: { role: 'viewer' }, error: null } } });
    assert.deepEqual(run.result, { error: item.readOnly });
    untouched(run);
  });
  test(`${item.name}: udany zapis bez zmian`, async () => {
    const run = await perform(item);
    assert.equal(run.thrown, undefined);
    assert.equal(run.result.error, undefined);
    assert.equal(run.calls.at(-1), item.write);
    assert.equal(run.revalidated.length, 1);
  });
}
