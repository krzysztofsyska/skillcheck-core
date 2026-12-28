// ROADMAP R1 SC-014ac (issue #997): po zerwanym połączeniu albo odpowiedzi 5xx zatwierdzenie, korekta i odrzucenie
// propozycji AI oraz zmiana trybu zatwierdzania mogą już być w bazie, więc bez kodu odmowy nie wolno pisać „nie udało się”.
// Stan formularza niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu.
// Akcje, exercise-context, company-access i action-access wykonywane naprawdę; prawdziwy klient Supabase z atrapą
// fetch. Atrapy: sesja, next/cache i powiązanie z metodą. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as identity from '../lib/exercise-context-identity.ts';
import * as definitions from '../lib/exercise-definition.ts';
import * as review from '../lib/exercise-ai-review.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = { company: uuid(1), recruitment: uuid(2), exercise: uuid(3), definition: uuid(4), position: uuid(5), saved: uuid(6) };
const STAMP = '2026-12-01T10:00:00+00:00';
const RAW = 'synthetic raw database message';
const SAVE = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const OFF = 'Propozycje AI są wyłączone.', READ_ONLY = 'Masz dostęp tylko do odczytu.';
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const MAYBE = 'Wcześniejsza próba mogła się jednak udać.';
const CHANGED = 'Wersja propozycji zmieniła się. Odśwież stronę i przeczytaj ją ponownie.';
const FORBIDDEN = 'Nie można zatwierdzić tej propozycji w tej firmie.';
const APPROVE_CLOSED = 'Zatwierdzanie jest zamknięte dla tej rekrutacji lub stanowiska.';
const APPROVE_FAILED = 'Nie udało się zatwierdzić propozycji. Spróbuj ponownie.';
const MODE_CLOSED = 'Tej rekrutacji nie można już zmienić: jest zamknięta albo stanowisko jest zarchiwizowane.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const entry = { id: ids.definition, company_id: ids.company, recruitment_id: ids.recruitment,
  exercise_id: ids.exercise, position_updated_at: STAMP };
const recruitment = { id: ids.recruitment, company_id: ids.company, position_id: ids.position, status: 'open' };
const rows = {
  companies: { id: ids.company, owner_id: 'owner' }, company_members: { role: 'recruiter' }, recruitments: recruitment,
  positions: { id: ids.position, company_id: ids.company, status: 'active' },
  'rpc/read_exercise_ai_proposal': { definitionEntry: entry },
};
const root = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const lib = '../../../../../lib/';

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}
function formOf(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const context = { recruitmentId: ids.recruitment, exerciseId: ids.exercise, definitionId: ids.definition, positionUpdatedAt: STAMP };
const definitionForm = { kind: 'competency_test', title: 'Plan', instructions: 'Zaplanuj', expectedOutput: 'Plan',
  durationMinutes: '20', competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' };
const closed = { recruitments: { ...recruitment, status: 'closed' } }, viewer = { company_members: { role: 'viewer' } };
const all = (text, codes) => Object.fromEntries(codes.map(code => [code, text]));
const HISTORY = 'sprawdź w sekcji „Historia definicji”, ';

// refusals: dotychczasowy tekst pierwszej próby dla każdego kodu. answers: odmowy przed zapisem
// [nazwa, odczyty, formularz, tekst, porada: dopisana / 'retry' = tekst zastąpiony / 'hidden' = sama odmowa].
const commands = {
  approve: {
    rpc: 'approve_exercise_ai_proposal', data: ids.saved, done: { approved: true }, temporary: 'Nie zatwierdzono propozycji z powodu chwilowego błędu. Spróbuj ponownie.',
    what: 'Nie wiemy, czy propozycja została zatwierdzona.',
    check: `Odśwież stronę i ${HISTORY}czy ta wersja ma oznaczenie „Zatwierdzona”, zanim spróbujesz ponownie.`,
    refusals: { PT409: CHANGED, 55000: APPROVE_CLOSED, PT404: FORBIDDEN, 42501: FORBIDDEN, ...all(APPROVE_FAILED, ['22023', 'P0001', '57014']) },
    form: { confirm: 'yes' },
    act: (load, state, form) => load('exercise-ai-actions').approveExerciseAiProposal(ids.company, context, state, form),
    answers: [
      ['brak potwierdzenia', {}, { confirm: 'no' }, 'Potwierdź przeczytanie zadania i kryteriów.'],
      ['tylko odczyt', viewer, {}, READ_ONLY, 'hidden'],
      ['rekrutacja zamknięta', closed, {}, APPROVE_CLOSED],
      ['odczyt: PT404', { 'rpc/read_exercise_ai_proposal': coded(404, 'PT404') }, {}, FORBIDDEN, 'retry'],
      ['odczyt: PT409', { 'rpc/read_exercise_ai_proposal': coded(409, 'PT409') }, {}, CHANGED, 'retry'],
      ['inne zadanie', { 'rpc/read_exercise_ai_proposal': { definitionEntry: { ...entry, exercise_id: uuid(9) } } }, {}, FORBIDDEN, 'retry'],
      ['inna wersja profilu', { 'rpc/read_exercise_ai_proposal': { definitionEntry: { ...entry, position_updated_at: '2026-12-02T10:00:00+00:00' } } }, {}, CHANGED, 'retry'],
    ],
  },
  edit: {
    rpc: 'edit_exercise_ai_proposal', data: ids.saved, done: { entryId: ids.saved }, temporary: SAVE,
    what: 'Nie wiemy, czy korekta została zapisana.',
    check: `Skopiuj poprawioną treść, odśwież stronę i ${HISTORY}czy jest tam nowa wersja z Twoją korektą, zanim spróbujesz ponownie.`,
    refusals: { PT409: CHANGED, ...all('Nie udało się zapisać korekty. Odśwież stronę i spróbuj ponownie.', ['55000', 'PT404', '42501', '22023', 'P0001', '57014']) },
    form: definitionForm,
    act: (load, state, form) => load('exercise-ai-actions').editExerciseAiProposal(ids.company, context, STAMP, state, form),
    answers: [
      ['błąd pola', {}, { title: '' }, 'Tytuł: wymagany tekst do 200 znaków.'],
      ['tylko odczyt', viewer, {}, 'Nie można teraz edytować zadania w tej rekrutacji.'],
      ['rekrutacja zamknięta', closed, {}, 'Nie można teraz edytować zadania w tej rekrutacji.'],
    ],
  },
  reject: {
    rpc: 'reject_exercise_ai_proposal', data: ids.saved, done: { rejected: true }, temporary: SAVE,
    what: 'Nie wiemy, czy propozycja została odrzucona.',
    check: `Skopiuj powód, odśwież stronę i ${HISTORY}czy ta wersja ma oznaczenie „Odrzucona”, zanim spróbujesz ponownie.`,
    refusals: { PT409: CHANGED, ...all('Nie można odrzucić tej wersji. Odśwież stronę — mogła już zostać zatwierdzona.', ['55000', 'PT404', '42501', '22023', 'P0001', '57014']) },
    form: { reason: 'Za łatwe' },
    act: (load, state, form) => load('exercise-ai-actions').rejectExerciseAiProposal(ids.company, context, state, form),
    answers: [
      ['pusty powód', {}, { reason: ' ' }, 'Podaj powód odrzucenia do 1000 znaków.'],
      ['tylko odczyt', viewer, {}, 'Nie można teraz odrzucić propozycji w tej rekrutacji.', 'hidden'],
      ['rekrutacja zamknięta', closed, {}, 'Nie można teraz odrzucić propozycji w tej rekrutacji.'],
    ],
  },
  mode: {
    rpc: 'set_exercise_ai_auto_release', data: true, done: { autoRelease: true }, temporary: 'Nie zapisano trybu z powodu chwilowego błędu. Spróbuj ponownie.',
    what: 'Nie wiemy, czy tryb zatwierdzania został zapisany.',
    check: 'Odśwież stronę i sprawdź „Obecny tryb”, zanim spróbujesz ponownie.',
    refusals: { 55000: MODE_CLOSED, 42501: 'Nie masz uprawnień do zmiany tego ustawienia.', ...all('Nie udało się zapisać ustawienia. Spróbuj ponownie.', ['22023', 'P0001', '57014']) },
    form: { mode: 'auto' },
    act: (load, state, form) => load('exercise-ai-auto-release-action').setExerciseAiAutoRelease(ids.company, ids.recruitment, state, form),
    answers: [
      ['zły tryb', {}, { mode: 'x' }, 'Wybierz jeden tryb zatwierdzania.'],
      ['tylko odczyt', viewer, {}, READ_ONLY, 'hidden'],
      ['rekrutacja zamknięta', closed, {}, MODE_CLOSED],
    ],
  },
};

// `reads`: funkcja to odpowiedź HTTP, inna wartość to dane odczytu. Każde żądanie zapisu jest rejestrowane.
async function run(command, { state = {}, reads = {}, reply = json(200, command.data), form = {}, enabled = 'true' } = {}) {
  const writes = [], revalidated = [];
  const client = createClient('https://synthetic.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const name = new URL(input).pathname.slice('/rest/v1/'.length);
      if (name === `rpc/${command.rpc}`) { writes.push(JSON.parse(init.body)); return reply(); }
      const value = Object.hasOwn(reads, name) ? reads[name] : rows[name];
      assert.notEqual(value, undefined, `nieoczekiwane żądanie: ${name}`);
      return typeof value === 'function' ? value() : json(200, value)();
    } },
  });
  client.auth.getUser = async () => ({ data: { user: { id: 'member' } }, error: null });
  const access = load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } });
  const mocks = {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'exercise-context']: load('lib/exercise-context.ts', { './company-access': access, './exercise-context-identity': identity }),
    [lib + 'exercise-ai-review']: review, [lib + 'exercise-definition']: definitions,
    [lib + 'method-binding']: { bindMethodToDefinitions: async () => {} },
  };
  const before = process.env.EXERCISE_AI_ENABLED, log = console.error;
  process.env.EXERCISE_AI_ENABLED = enabled;
  console.error = () => {};
  try {
    const result = await command.act(file => load(`${root}${file}.ts`, mocks), state, formOf({ ...command.form, ...form }));
    return { result, writes, revalidated };
  } finally {
    console.error = log;
    if (before === undefined) delete process.env.EXERCISE_AI_ENABLED; else process.env.EXERCISE_AI_ENABLED = before;
  }
}
const unwritten = (outcome, writes) => {
  assert.equal(outcome.writes.length, writes);
  assert.deepEqual(outcome.revalidated, []);
};

const unknownReplies = {
  'zerwane połączenie': lost,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '400 z pustym kodem': coded(400, ''),
  '08006': coded(503, '08006'),
  // Funkcje zawsze zwracają wynik albo zgłaszają błąd, więc 200 bez wyniku nie jest odmową.
  '200 bez wyniku': json(200, null),
};
const readFailures = { '57014': coded(500, '57014'), 'bez kodu': json(500, { message: RAW }) };

for (const [name, command] of Object.entries(commands)) {
  const unknown = { error: `${command.what} ${command.check}`, unknown: true };
  const states = { 'pierwsza próba': {}, 'po wyniku nieznanym': { error: 'x', unknown: true } };

  for (const [label, reply] of Object.entries(unknownReplies)) for (const [when, state] of Object.entries(states)) {
    test(`${name}: ${label}, ${when} — wynik nieznany, jeden zapis`, async () => {
      const outcome = await run(command, { state, reply });
      assert.deepEqual(outcome.result, unknown);
      unwritten(outcome, 1);
    });
  }
  for (const [code, text] of Object.entries(command.refusals)) {
    const reply = coded(400, code);
    test(`${name}: odmowa ${code} przy pierwszej próbie zachowuje tekst`, async () => {
      const outcome = await run(command, { reply });
      assert.deepEqual(outcome.result, { error: text });
      unwritten(outcome, 1);
    });
    test(`${name}: odmowa ${code} po wyniku nieznanym przypomina o wcześniejszej próbie`, async () => {
      const outcome = await run(command, { reply, state: unknown });
      assert.deepEqual(outcome.result, { error: `${RETRY} ${MAYBE} ${command.check}`, unknown: true });
      unwritten(outcome, 1);
    });
  }
  const answers = [...command.answers.map(row => [...row, undefined].slice(0, 5)), ['AI wyłączone', {}, {}, OFF, 'hidden', 'false']];
  for (const [label, reads, form, text, kind, enabled] of answers) {
    test(`${name}: ${label} przy pierwszej próbie zachowuje tekst`, async () => {
      const outcome = await run(command, { reads, form, enabled });
      assert.deepEqual(outcome.result, { error: text });
      unwritten(outcome, 0);
    });
    test(`${name}: ${label} po wyniku nieznanym nie gubi go`, async () => {
      const outcome = await run(command, { reads, form, enabled, state: unknown });
      assert.deepEqual(outcome.result, { unknown: true,
        error: kind === 'hidden' ? text : `${kind === 'retry' ? RETRY : text} ${MAYBE} ${command.check}` });
      unwritten(outcome, 0);
    });
  }
  const reads = [...['companies', 'company_members', 'recruitments', 'positions'].map(table => [table, command.temporary]),
    ...(name === 'approve' ? [['rpc/read_exercise_ai_proposal', APPROVE_FAILED]] : [])];
  for (const [read, text] of reads) for (const [label, reply] of Object.entries(readFailures)) {
    test(`${name}: błąd odczytu ${read} (${label}) to przy pierwszej próbie nie wynik nieznany`, async () => {
      const outcome = await run(command, { reads: { [read]: reply } });
      assert.deepEqual(outcome.result, { error: text });
      unwritten(outcome, 0);
    });
    test(`${name}: błąd odczytu ${read} (${label}) po wyniku nieznanym zostawia go na ekranie`, async () => {
      const outcome = await run(command, { reads: { [read]: reply }, state: unknown });
      assert.deepEqual(outcome.result, unknown);
      unwritten(outcome, 0);
    });
  }
  for (const [when, state] of Object.entries(states)) test(`${name}: udany zapis, ${when}, czyści stan`, async () => {
    const outcome = await run(command, { state });
    assert.deepEqual(outcome.result, command.done);
    assert.equal(outcome.writes.length, 1);
    assert.equal(outcome.revalidated.length, 1);
  });
  test(`${name}: wynik nieznany, błąd pola, odmowa i błąd odczytu po kolei nie gubią stanu`, async () => {
    const [, , form] = command.answers[0];
    let state = {};
    for (const options of [{ reply: lost }, { form }, { reads: viewer }, { reply: coded(400, '55000') }, { reads: { companies: readFailures['57014'] } }]) {
      state = (await run(command, { ...options, state })).result;
      assert.equal(state.unknown, true);
      assert.doesNotMatch(state.error, new RegExp(RAW));
    }
    assert.deepEqual((await run(command, { state })).result, command.done);
  });
}

// Oznaczenia, które każą sprawdzić komunikaty, naprawdę są na stronie.
test('strona zadania i przełącznik pokazują to, do czego odsyłają komunikaty', () => {
  const source = file => readFileSync(new URL(`../${root}${file}`, import.meta.url), 'utf8');
  const page = source('exercises/[exerciseId]/page.tsx');
  for (const text of ['<h2>Historia definicji</h2>', '<> Zatwierdzona.</>', '<> Odrzucona: ', '<h3>Wersja {row.version}']) assert.ok(page.includes(text), text);
  assert.ok(source('exercise-ai-auto-release.tsx').includes('Obecny tryb: <strong>'));
});

// Formularze przekazują akcji poprzedni stan w całości i oddają cały jej wynik.
const component = { companyId: ids.company, recruitmentId: ids.recruitment, context, current: false, editable: true };
for (const [file, name, action] of [
  ['exercise-ai-approval', 'ExerciseAiApproval', 'approveExerciseAiProposal'],
  ['exercise-ai-approval', 'ExerciseAiRejection', 'rejectExerciseAiProposal'],
  ['exercise-form', 'ExerciseForm', 'editExerciseAiProposal'],
  ['exercise-ai-auto-release', 'ExerciseAiAutoReleaseSwitch', 'setExerciseAiAutoRelease'],
]) test(`${name}: stan z wynikiem nieznanym przechodzi przez komponent`, async () => {
  let reducer;
  const seen = [], next = { error: 'y', unknown: true }, previous = { error: 'x', unknown: true };
  const actions = { [action]: async (...args) => { seen.push(args.at(-2)); return next; } };
  for (const other of ['approveExerciseAiProposal', 'rejectExerciseAiProposal']) actions[other] ??= async () => assert.fail(other);
  const react = { useRef: current => ({ current }), useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useActionState: fn => { reducer = fn; return [{}, () => {}, false]; } };
  load(`${root}${file}.tsx`, { react, 'next/link': () => null, './exercise-ai-actions': actions,
    './exercise-ai-auto-release-action': actions, './exercise-actions': { saveExerciseDefinition: () => assert.fail('zapis ręczny') },
  })[name]({ ...component, aiContext: context });
  assert.deepEqual(await reducer(previous, new FormData()), next);
  assert.deepEqual(seen, [previous]);
});
