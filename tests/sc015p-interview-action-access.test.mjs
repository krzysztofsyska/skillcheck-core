// ROADMAP R2 SC-015p (issue #881): wygasłe logowanie i brak firmy przy zmianie etapów i decyzji człowieka idą dalej
// jako przekierowanie i „nie znaleziono”, zamiast kodu „NEXT_REDIRECT” na formularzu. Autozapis notatki nie
// przekierowuje ani nie zgłasza „nie znaleziono”, bo działa w tle: zwraca zdanie, co zrobić. Chwilowy błąd sprawdzenia dostępu mówi,
// że nic nie zapisano. Prawdziwe są akcje, companyAccess, accessForSave i wyjątki next/navigation; atrapy tylko dla
// klienta bazy z sesją i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as writeResult from '../lib/write-result.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), stage: id('d'), user: id('5'), owner: id('6') };
const NEXT_STAMP = '2026-12-24T11:00:00.000Z';
const RAW = 'synthetic raw database message';
const TEMPORARY = 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const SESSION = 'Sesja wygasła. Notatka nie jest zapisana, ale zostaje w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, wróć tutaj i kliknij „Zapisz status etapu”.';
const NO_ACCESS = 'Nie masz już dostępu do tej firmy. Notatka nie jest zapisana, ale zostaje w formularzu. '
  + 'Skopiuj ją, zanim opuścisz stronę.';
const lib = '../../../../../lib/';
const navigation = createRequire(import.meta.url)('next/navigation');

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
  recruitments: { id: ids.recruitment },
  applications: { id: ids.application, current_stage_id: null, human_decision: null, human_decision_reason: null },
  assessment_stages: { id: ids.stage },
  candidate_assessments: null,
  application_stage_events: null,
  application_decision_events: null,
};

// `reads` nadpisuje wynik odczytu tabeli; `user: null` to brak sesji. Każdy zapis (insert, update, delete, RPC) jest rejestrowany.
async function perform(call, { reads = {}, user = { id: ids.user } } = {}) {
  const run = { writes: [], revalidated: [] };
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      assert.ok(Object.hasOwn(rows, table), 'unexpected table ' + table);
      let written = false;
      const write = kind => () => { written = true; run.writes.push(`${kind} ${table}`); return query; };
      const query = {
        select() { return query; }, eq() { return query; }, order() { return query; }, limit() { return query; },
        insert: write('insert'), update: write('update'), delete: write('delete'),
        maybeSingle: async () => written
          ? { data: { id: ids.stage, updated_at: NEXT_STAMP }, error: null }
          : reads[table] ?? { data: rows[table], error: null },
        then(resolve) { resolve({ count: 0, error: null }); },
      };
      return query;
    },
    async rpc(name) { run.writes.push('rpc ' + name); return { data: null, error: null }; },
  };
  const next = { 'next/cache': { revalidatePath: path => run.revalidated.push(path) }, 'next/navigation': navigation };
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/interview-actions.ts', {
    ...next,
    [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'company-access']: load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } }),
    [lib + 'interview-decision']: interviewDecision,
    [lib + 'write-result']: writeResult,
    [lib + 'step4-database']: { step4Client: value => value },
  });
  const log = console.error;
  console.error = () => {};
  try { run.result = await call(actions); }
  catch (error) { run.thrown = error; }
  finally { console.error = log; }
  return run;
}

function form(values = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const { company, recruitment, application, stage } = ids;
const NOTE = 'autosaveInterviewNote';
const actions = [
  { name: 'renameRecruitmentStage', write: 'update assessment_stages',
    call: a => a.renameRecruitmentStage(company, recruitment, stage, {}, form({ name: 'Rozmowa' })) },
  { name: 'reorderRecruitmentStage', write: 'rpc move_assessment_stage',
    call: a => a.reorderRecruitmentStage(company, recruitment, stage, 1, {}, form()) },
  { name: 'removeUnusedRecruitmentStage', write: 'delete assessment_stages',
    call: a => a.removeUnusedRecruitmentStage(company, recruitment, stage, {}, form()) },
  { name: 'moveCandidateStage', write: 'rpc move_application_stage',
    call: a => a.moveCandidateStage(company, recruitment, application, { stageId: null, eventId: null }, {}, form({ stageId: stage })) },
  { name: 'saveHumanDecision', write: 'rpc set_application_human_decision',
    call: a => a.saveHumanDecision(company, recruitment, application, { decision: null, reason: null, eventId: null }, {},
      form({ decision: 'on_hold', reason: 'Syntetyczne uzasadnienie.' })) },
  { name: NOTE, write: 'insert candidate_assessments', saved: { saved: true, updatedAt: NEXT_STAMP },
    call: a => a.autosaveInterviewNote(company, recruitment, application, stage, 'Syntetyczna notatka.', null) },
];

const untouched = run => { assert.deepEqual(run.writes, []); assert.deepEqual(run.revalidated, []); };
function refused(run, sentence) {
  assert.equal(run.thrown, undefined);
  assert.deepEqual(run.result, { error: sentence });
  untouched(run);
}

for (const { name, call, write, saved = { saved: true } } of actions) {
  if (name === NOTE) test(`${name}: brak sesji nie przekierowuje i mówi, że notatka nie jest zapisana`, async () => {
    refused(await perform(call, { user: null }), SESSION);
  });
  else test(`${name}: brak sesji przekierowuje do logowania`, async () => {
    const run = await perform(call, { user: null });
    assert.match(String(run.thrown?.digest), /^NEXT_REDIRECT;.*\/login;/);
    untouched(run);
  });
  const noCompany = { reads: { companies: { data: null, error: null } } };
  if (name === NOTE) test(`${name}: brak dostępu do firmy mówi, że notatka nie jest zapisana`, async () => {
    refused(await perform(call, noCompany), NO_ACCESS);
  });
  else test(`${name}: brak firmy to „nie znaleziono”`, async () => {
    const run = await perform(call, noCompany);
    assert.match(String(run.thrown?.digest), /^NEXT_HTTP_ERROR_FALLBACK;404$/);
    untouched(run);
  });
  for (const table of ['companies', 'company_members']) test(`${name}: chwilowy błąd odczytu ${table}`, async () => {
    for (const code of ['57014', '', undefined])
      refused(await perform(call, { reads: { [table]: { data: null, error: { code, message: RAW } } } }), TEMPORARY);
  });
  test(`${name}: osoba tylko z odczytem czyta dotychczasową odmowę`, async () => {
    refused(await perform(call, { reads: { company_members: { data: { role: 'viewer' }, error: null } } }), READ_ONLY);
  });
  test(`${name}: udany zapis bez zmian`, async () => {
    const run = await perform(call);
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, saved);
    assert.deepEqual(run.writes, [write]);
    assert.equal(run.revalidated.length, 1);
  });
}
