// ROADMAP R3 SC-016al (issue #851): chwilowy błąd wczytania firmy, zgłoszenia lub rekrutacji przy przypisaniu
// asesorów, oddaniu arkusza i każdym zapisie w sesji Assessment Center nie może rzucać wyjątku, bo ekran błędu
// zastępuje wypełniony formularz. Prawdziwe są akcje, loadery dostępu, accessForSave i wyjątki next/navigation;
// atrapy tylko dla klienta bazy, next/cache i bramek podglądu oraz pakietu. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as identity from '../lib/exercise-context-identity.ts';
import * as acPair from '../lib/assessment-center-pair.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as template from '../lib/assessment-center-session-template.ts';
import * as paidPackage from '../lib/paid-package-screens.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as writeResult from '../lib/write-result.ts';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const candidateId = '90000000-0000-4000-8000-0000000000e1';
const stamp = '2026-12-24T10:00:00+00:00';
const RAW = 'synthetic raw database message';
const TEXT_STAYS = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const NO_TEXT = 'Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
const NO_ACCESS = 'Brak dostępu do tej czynności.';

const SESSION = 'assessment-center/actions', PAIRED = 'paired-assessor-actions';
const base = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const sessionRoute = { companyId, recruitmentId: ids.recruitment };
const sheetRoute = { ...sessionRoute, applicationId: ids.applicationA, definitionId: ids.definition(0) };
const sheetDefinition = { kind: 'assessment_center', title: 'Rozmowa', instructions: 'Pomóż klientowi', expectedOutput: 'Rozwiązanie',
  durationMinutes: 20, criteria: [{ competency: 'Komunikacja', below: 'Przerywa', meets: 'Słucha', above: 'Podsumowuje' }] };

const navigation = createRequire(import.meta.url)('next/navigation');
function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

const rows = {
  companies: { id: companyId, owner_id: ids.owner },
  company_members: { role: 'recruiter' },
  applications: { id: ids.applicationA, candidate_id: candidateId },
  recruitments: { id: ids.recruitment, company_id: companyId, position_id: positionId, status: 'open' },
  candidates: { first_name: 'Testowy', last_name: 'Kandydat' },
  positions: { id: positionId, company_id: companyId, status: 'active', updated_at: stamp },
  exercise_definition_entries: { definition: sheetDefinition },
};

// `reads` nadpisuje wynik odczytu tabeli; `user: null` to brak sesji logowania. Każde wywołanie RPC jest zapisywane.
function setup({ reads = {}, user = { id: ids.owner } } = {}) {
  const calls = [], revalidated = [];
  const replies = { ac_session_find: ids.session, ac_session_read: sessionPayload(), ac_find_pair: ids.pair(0) };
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
  const libs = {
    'action-access': load('lib/action-access.ts', next),
    'behavior-context': load('lib/behavior-context.ts', { ...next, './company-access': company }),
    'exercise-context': load('lib/exercise-context.ts',
      { ...next, './company-access': company, './exercise-context-identity': identity }),
    'assessment-center-pair': acPair, 'assessment-center-session': acSession, 'assessment-center-session-template': template,
    'assessment-center-preview': { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' },
    'assessment-center-package': { AC_PACKAGE_MISSING_TEXT: acSession.AC_PACKAGE_MISSING_TEXT,
      loadAcPackageState: async () => { throw new Error('package read outside live mode'); } },
    'paid-package-screens': paidPackage,
    'method-binding': { bindMethodToDefinitions: async () => {} },
    'write-result': writeResult,
  };
  const actions = file => {
    const up = file === SESSION ? '../../../../../../lib/' : '../../../../../lib/';
    return load(`${base}${file}.ts`, { ...next, ...Object.fromEntries(Object.entries(libs).map(([name, lib]) => [up + name, lib])) });
  };
  return { actions, calls, revalidated };
}

const form = fields => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const item of [value].flat()) data.append(name, item);
  return data;
};
const criteria = sessionPayload().stages[0].definition.criteria.length;
const reconciliation = { outcome: Array(criteria).fill('discrepancy'), rating: Array(criteria).fill(''), note: Array(criteria).fill('Syntetyczne uzasadnienie.') };
const pairFields = { first: ids.owner, second: ids.recruiter };

const application = ['companies', 'company_members', 'applications', 'recruitments', 'candidates', 'positions'];
const recruitment = ['companies', 'company_members', 'recruitments', 'positions'];
// temporary: zdanie przy chwilowym błędzie (o treści tylko tam, gdzie formularz ma pole tekstowe);
// ownerOnly: rekruter niebędący właścicielem dostaje tę samą odmowę; write: ostatnia funkcja zapisu.
const session = (name, temporary, ownerOnly, write, args, fields = {}, label = name) => ({ name, label, file: SESSION, tables: recruitment,
  temporary, readOnly: NO_ACCESS, ownerOnly, write, run: action => action(sessionRoute, ...args, {}, form(fields)) });
const entry = (kind, fields, stage = ids.stage(0)) =>
  session('recordAcSessionEntry', TEXT_STAYS, false, 'ac_session_record_entry', [ids.applicationA, stage, kind], fields, `recordAcSessionEntry ${kind}`);
const cases = [
  { name: 'assignAssessmentCenterPair', label: 'assignAssessmentCenterPair', file: PAIRED, tables: application, temporary: NO_TEXT,
    readOnly: 'Brak dostępu do przypisania asesorów.', ownerOnly: true, write: 'ac_assign_pair',
    run: action => action(sheetRoute, {}, form(pairFields)) },
  { name: 'submitAssessmentCenterSheet', label: 'submitAssessmentCenterSheet', file: PAIRED, tables: application, temporary: TEXT_STAYS,
    readOnly: 'Brak dostępu do oceny.', ownerOnly: false, write: 'ac_submit_sheet',
    run: action => action(sheetRoute, ids.pair(0), {}, form({ rating: 'meets', evidence: 'Syntetyczna notatka testowa.', context: 'Rozmowa z klientem.' })) },
  session('createAcSession', TEXT_STAYS, true, 'ac_session_create', [], { title: 'Sesja', competencies: 'Planowanie' }),
  session('createAcSessionFromTemplate', NO_TEXT, true, 'ac_session_add_stage', []),
  session('addAcSessionStage', TEXT_STAYS, true, 'ac_session_add_stage', [], { kind: acSession.acStageTypes[0][0], revision: ids.definition(0), title: 'Etap' }),
  session('removeLastAcSessionStage', NO_TEXT, true, 'ac_session_remove_last_stage', []),
  session('addAcSessionFinalist', NO_TEXT, true, 'ac_session_add_finalist', [], { application: ids.applicationA }),
  session('removeAcSessionFinalist', NO_TEXT, true, 'ac_session_remove_finalist', [ids.applicationA]),
  session('setAcSessionStatus', NO_TEXT, true, 'ac_session_set_status', ['open'], {}, 'setAcSessionStatus open'),
  session('setAcSessionStatus', NO_TEXT, true, 'ac_session_set_status', ['closed'], {}, 'setAcSessionStatus closed'),
  session('assignAcSessionPair', NO_TEXT, true, 'ac_session_assign_pair', [ids.stage(0), ids.applicationA], pairFields),
  entry('first_attempt', { work: 'Syntetyczna praca finalisty.' }),
  entry('feedback', { feedback: 'Syntetyczna informacja zwrotna.' }),
  entry('revised_attempt', { work: 'Syntetyczna poprawiona praca.' }),
  entry('change_proof', { changes: 'Syntetyczny opis zmiany.', evidence: 'Fragment.', assessment: acSession.acChangeAssessments[0][0] }),
  entry('expert_consultation', { note: 'Syntetyczna notatka.' }, null),
  session('recordAcReconciliation', TEXT_STAYS, false, 'ac_record_reconciliation', [ids.pair(0)], reconciliation),
  session('confirmAcReconciliation', TEXT_STAYS, false, 'ac_confirm_reconciliation', [ids.pair(0)], { verdict: 'disputed', note: 'Syntetyczny powód.' }),
];

async function perform(item, options) {
  const log = console.error;
  console.error = () => {};
  const run = setup(options);
  try { run.result = await item.run(run.actions(item.file)[item.name]); }
  catch (error) { run.thrown = error; }
  finally { console.error = log; }
  return run;
}
const untouched = run => { assert.deepEqual(run.calls, []); assert.deepEqual(run.revalidated, []); };

test('każda akcja obu plików ma tu przypadek', () => {
  for (const file of [SESSION, PAIRED]) {
    assert.deepEqual([...new Set(cases.filter(item => item.file === file).map(item => item.name))].sort(),
      Object.keys(setup().actions(file)).sort());
  }
});

for (const item of cases) {
  for (const table of item.tables) test(`${item.label}: chwilowy błąd odczytu ${table} nie rzuca wyjątku`, async () => {
    const run = await perform(item, { reads: { [table]: { data: null, error: { code: '57014', message: RAW } } } });
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, { error: item.temporary });
    untouched(run);
  });
  test(`${item.label}: brak sesji logowania nadal przekierowuje do logowania`, async () => {
    const run = await perform(item, { user: null });
    assert.match(String(run.thrown?.digest), /^NEXT_REDIRECT;.*\/login;/);
    untouched(run);
  });
  for (const table of item.tables.filter(name => name !== 'company_members')) {
    test(`${item.label}: brak wiersza ${table} to nadal „nie znaleziono”`, async () => {
      const run = await perform(item, { reads: { [table]: { data: null, error: null } } });
      assert.match(String(run.thrown?.digest), /^NEXT_HTTP_ERROR_FALLBACK;404$/);
      untouched(run);
    });
  }
  for (const role of item.ownerOnly ? ['viewer', 'recruiter'] : ['viewer']) {
    test(`${item.label}: ${role} czyta dotychczasową odmowę`, async () => {
      const run = await perform(item, { user: { id: ids.recruiter }, reads: { company_members: { data: { role }, error: null } } });
      assert.deepEqual(run.result, { error: item.readOnly });
      untouched(run);
    });
  }
  test(`${item.label}: udany zapis bez zmian`, async () => {
    const run = await perform(item, item.ownerOnly ? {} : { user: { id: ids.recruiter } });
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, { saved: true });
    assert.equal(run.calls.at(-1), item.write);
    assert.equal(run.revalidated.length, 1);
  });
}

// „Wpisana treść pozostaje w formularzu” jest prawdą tylko, gdy formularz anuluje reset, który React robi po każdej akcji.
test('formularze sesji i arkusza anulują reset po odmowie', () => {
  const react = { useActionState: () => [{ error: TEXT_STAYS }, () => {}, false], useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}] };
  const forms = [
    load(`${base}assessment-center/forms.tsx`, { react }).AcSessionForm({ action: () => {}, legend: '', button: '', saved: '' }),
    load(`${base}paired-assessor-form.tsx`, { react, '../../../../../lib/behavior-assessment': behavior,
      '../../../../../lib/unsaved-changes': { useUnsavedChangesWarning() {} } })
      .PairedAssessorForm({ action: () => {}, definition: sheetDefinition }),
  ];
  for (const element of forms) {
    let prevented = 0;
    assert.equal(element.type, 'form');
    element.props.onReset({ preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 1);
  }
});
