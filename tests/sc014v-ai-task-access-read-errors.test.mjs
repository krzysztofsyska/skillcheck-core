// ROADMAP R1 SC-014v (issue #870): chwilowy błąd wczytania firmy lub rekrutacji przy zapisie trybu zatwierdzania
// i przy zleceniu zadania AI nie może rzucać wyjątku, bo ekran błędu zastępuje stronę. Prawdziwe są akcje,
// loadery dostępu, accessForSave, przebieg generowania i wyjątki next/navigation; atrapy dla klienta bazy,
// next/cache, dostawcy AI, rejestru i budżetu AI. Żadnych prawdziwych wywołań AI. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as identity from '../lib/exercise-context-identity.ts';
import * as contract from '../lib/exercise-ai.ts';
import * as aiReview from '../lib/exercise-ai-review.ts';
import * as generation from '../lib/exercise-ai-generation.ts';
import * as budgetGate from '../lib/exercise-ai-budget.ts';
import * as gateway from '../lib/ai-gateway/contract.ts';

const id = n => `${String(n).repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), requestKey: id('c'), position: id('1'), user: id('5'), owner: id('6') };
const stamp = '2026-12-24T10:00:00+00:00';
const RAW = 'synthetic raw database message';
const MODE = 'Nie zapisano trybu z powodu chwilowego błędu. Spróbuj ponownie.';
const PROPOSAL = 'Nie rozpoczęto przygotowania zadania z powodu chwilowego błędu. Spróbuj ponownie.';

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
  recruitments: { id: ids.recruitment, company_id: ids.company, position_id: ids.position, status: 'open' },
  positions: { id: ids.position, company_id: ids.company, status: 'active', updated_at: stamp, title: 'Planista',
    tasks: ['Plan'], required_competencies: ['Planowanie'], kpis: [], required_behaviors: [] },
  company_profiles: null,
};

// `reads` nadpisuje wynik odczytu tabeli i może się zmieniać między wywołaniami; `user: null` to brak sesji.
// `calls` zbiera każde RPC, wywołanie dostawcy AI, rejestru i budżetu.
function setup({ reads = {}, user = { id: ids.user } } = {}) {
  const calls = [], revalidated = [], rpc = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name, args) {
      calls.push(name); rpc.push(args);
      if (name === 'set_exercise_ai_auto_release') return { data: args.enabled, error: null };
      return { error: null, data: name.startsWith('reserve')
        ? { status: 'reserved', claimed: true } : { status: 'completed', exercise_id: 'saved' } };
    },
  };
  const next = { 'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation };
  const company = load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } });
  const exercise = load('lib/exercise-context.ts',
    { ...next, './company-access': company, './exercise-context-identity': identity });
  const lib = '../../../../../lib/';
  const mocks = {
    ...next,
    [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'exercise-context']: exercise, [lib + 'exercise-ai']: contract, [lib + 'exercise-ai-review']: aiReview,
    [lib + 'exercise-ai-generation']: generation, [lib + 'exercise-ai-budget']: budgetGate,
    [lib + 'ai-gateway/contract']: gateway,
    [lib + 'method-binding']: { bindMethodToDefinitions: async () => {} },
    [lib + 'ai-ledger-writer']: {
      exerciseLedgerWriterFromEnv: () => { calls.push('ledger'); return async () => {}; },
      exerciseBudgetFromEnv: () => ({
        reserve: async () => { calls.push('budget reserve'); return { allowed: true, created: true }; },
        release: async () => { calls.push('budget release'); },
      }),
    },
    [lib + 'exercise-ai-provider']: { requestExerciseDraft: async () => {
      calls.push('provider');
      return { definition: { kind: 'competency_test', title: 'Plan' } };
    } },
  };
  const actions = file => load(`app/dashboard/[companyId]/recruitments/[recruitmentId]/${file}.ts`, mocks);
  return { actions, calls, revalidated, rpc };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function withEnvironment(gatewayOn, run) {
  const env = { EXERCISE_AI_ENABLED: 'true', OPENAI_API_KEY: 'synthetic-only', AI_GATEWAY_ENABLED: String(gatewayOn) };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const log = console.error;
  console.error = () => {};
  try { return await run(); }
  finally {
    console.error = log;
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

const cases = [
  { name: 'setExerciseAiAutoRelease', file: 'exercise-ai-auto-release-action', gateway: false, temporary: MODE,
    readOnly: 'Masz dostęp tylko do odczytu.', success: { autoRelease: true },
    calls: ['set_exercise_ai_auto_release'],
    run: action => action(ids.company, ids.recruitment, {}, form({ mode: 'auto' })) },
  ...[false, true].map(gatewayOn => ({ name: 'generateExerciseProposal', label: gatewayOn ? ' (bramka AI)' : '',
    file: 'exercise-generation-action', gateway: gatewayOn, temporary: PROPOSAL,
    readOnly: 'Nie można teraz przygotować zadania w tej rekrutacji.', success: { exerciseId: 'saved' },
    calls: gatewayOn
      ? ['ledger', 'budget reserve', 'reserve_exercise_ai_generation', 'provider', 'finish_exercise_ai_generation', 'budget release']
      : ['reserve_exercise_ai_generation', 'provider', 'finish_exercise_ai_generation'],
    run: action => action(ids.company, ids.recruitment, ids.requestKey, stamp, null, {}, form({ confirm: 'yes' })) })),
];

async function perform(item, options = {}, run = setup(options)) {
  run.result = undefined; run.thrown = undefined;
  await withEnvironment(item.gateway, async () => {
    try { run.result = await item.run(run.actions(item.file)[item.name]); }
    catch (error) { run.thrown = error; }
  });
  return run;
}
const untouched = run => { assert.deepEqual(run.calls, []); assert.deepEqual(run.revalidated, []); };
const failed = { data: null, error: { code: '57014', message: RAW } };

for (const item of cases) {
  const title = item.name + (item.label ?? '');
  for (const table of ['companies', 'company_members', 'recruitments', 'positions'])
    test(`${title}: chwilowy błąd odczytu ${table} nie rzuca wyjątku`, async () => {
      const run = await perform(item, { reads: { [table]: failed } });
      assert.equal(run.thrown, undefined);
      // deepEqual: tylko zdanie, bez surowego błędu i bez terminalFailure, więc klucz żądania zostaje ważny.
      assert.deepEqual(run.result, { error: item.temporary });
      untouched(run);
    });
  test(`${title}: brak sesji nadal przekierowuje do logowania`, async () => {
    const run = await perform(item, { user: null });
    assert.match(String(run.thrown?.digest), /^NEXT_REDIRECT;.*\/login;/);
    untouched(run);
  });
  test(`${title}: brak firmy to nadal „nie znaleziono”`, async () => {
    const run = await perform(item, { reads: { companies: { data: null, error: null } } });
    assert.match(String(run.thrown?.digest), /^NEXT_HTTP_ERROR_FALLBACK;404$/);
    untouched(run);
  });
  test(`${title}: osoba tylko z odczytem czyta dotychczasową odmowę`, async () => {
    const run = await perform(item, { reads: { company_members: { data: { role: 'viewer' }, error: null } } });
    assert.deepEqual(run.result, { error: item.readOnly });
    untouched(run);
  });
  test(`${title}: udane wykonanie bez zmian`, async () => {
    const run = await perform(item);
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, item.success);
    assert.deepEqual(run.calls, item.calls);
    assert.equal(run.revalidated.length, 1);
  });
}

for (const item of cases.filter(item => item.name === 'generateExerciseProposal'))
  test(`${item.name}${item.label}: ponowienie z tym samym kluczem po błędzie odczytu rezerwuje raz`, async () => {
    const reads = { recruitments: failed };
    const run = await perform(item, { reads });
    assert.deepEqual(run.result, { error: PROPOSAL });
    untouched(run);
    delete reads.recruitments;
    await perform(item, {}, run);
    assert.deepEqual(run.result, item.success);
    assert.deepEqual(run.calls, item.calls);
    assert.equal(run.calls.filter(name => name === 'reserve_exercise_ai_generation').length, 1);
    assert.equal(run.rpc[0].request_key, ids.requestKey);
  });
