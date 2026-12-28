// ROADMAP R1 SC-014ae (issue #1018): po zerwanym połączeniu albo odpowiedzi 5xx ręcznie zapisane zadanie może już być
// w bazie. Stan formularza niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu.
// Akcja, company-access i action-access wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch.
// Atrapy: sesja, next/cache i powiązanie z metodą. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as definitions from '../lib/exercise-definition.ts';
import * as editor from '../lib/exercise-editor.ts';
import * as writeResult from '../lib/write-result.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = { company: uuid(1), recruitment: uuid(2), exercise: uuid(3), position: uuid(5), saved: uuid(6) };
const STAMP = '2026-12-01T10:00:00+00:00';
const RAW = 'synthetic raw database message';
const MAYBE = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const WHAT = 'Nie wiemy, czy zadanie zostało zapisane.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const SAVE = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const UNREAD = 'Nie udało się sprawdzić rekrutacji. Dane pozostają w formularzu.';
const MISSING = 'Zapisywanie zadań nie jest jeszcze dostępne w tym środowisku. Wpisane dane pozostają w formularzu.';
const OTHER = 'Nie udało się potwierdzić zapisu. Zachowaj wpisane dane i odśwież historię przed ponowieniem, ponieważ zapis mógł się zakończyć.';
const root = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const lib = '../../../../../lib/';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const rows = { companies: { id: ids.company, owner_id: 'owner' }, company_members: { role: 'recruiter' },
  recruitments: { id: ids.recruitment } };
const viewer = { company_members: { role: 'viewer' } };
const fields = { kind: 'competency_test', title: 'Plan', instructions: 'Zaplanuj', expectedOutput: 'Plan',
  durationMinutes: '20', competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' };
const contextOf = expectedVersion => ({ recruitmentId: ids.recruitment, exerciseId: ids.exercise, expectedVersion,
  positionId: ids.position, positionUpdatedAt: STAMP });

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

// `reads`: funkcja to odpowiedź HTTP, inna wartość to dane odczytu. Każde żądanie zapisu jest rejestrowane.
async function run({ version = 2, state = {}, reads = {}, reply = json(200, ids.saved), form = {}, context = contextOf(version) } = {}) {
  const writes = [], revalidated = [];
  const client = createClient('https://synthetic.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const name = new URL(input).pathname.slice('/rest/v1/'.length);
      if (name === 'rpc/save_exercise_definition') { writes.push(JSON.parse(init.body)); return reply(); }
      const value = Object.hasOwn(reads, name) ? reads[name] : rows[name];
      assert.notEqual(value, undefined, `nieoczekiwane żądanie: ${name}`);
      return typeof value === 'function' ? value() : json(200, value)();
    } },
  });
  client.auth.getUser = async () => ({ data: { user: { id: 'member' } }, error: null });
  const action = load(`${root}exercise-actions.ts`, {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    [lib + 'exercise-definition']: definitions, [lib + 'exercise-editor']: editor, [lib + 'write-result']: writeResult,
    [lib + 'method-binding']: { bindMethodToDefinitions: async () => {} },
  }).saveExerciseDefinition;
  const data = new FormData();
  for (const [key, value] of Object.entries({ ...fields, ...form })) data.set(key, value);
  const log = console.error;
  console.error = () => {};
  try { return { result: await action(ids.company, context, state, data), writes, revalidated }; }
  finally { console.error = log; }
}
const unwritten = (outcome, writes) => {
  assert.equal(outcome.writes.length, writes);
  assert.deepEqual(outcome.revalidated, []);
  assert.doesNotMatch(outcome.result.error, new RegExp(RAW));
};

const unknownReplies = {
  'zerwane połączenie': lost,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '400 z pustym kodem': coded(400, ''),
  '08006': coded(503, '08006'),
  // Funkcja zawsze zwraca id nowej wersji albo zgłasza błąd, więc 200 bez wyniku nie jest odmową.
  '200 bez wyniku': json(200, null),
};
// Dotychczasowy tekst pierwszej próby dla każdego kodu odmowy.
const refusals = {
  PT409: 'Zadanie lub profil stanowiska zmieniły się w innym oknie. Skopiuj swoje zmiany, odśwież stronę i porównaj wersje przed ponownym zapisem.',
  42501: 'Nie masz uprawnień do zapisu tego zadania.',
  55000: 'Rekrutacja lub stanowisko nie pozwalają już na zapis zadań.',
  22023: 'Sprawdź instrukcję, czas zadania i kompletność kryteriów. Opisy poziomów muszą być różne.',
  PGRST202: MISSING, PGRST205: MISSING, 42883: MISSING, '42P01': MISSING,
  57014: OTHER, 23505: OTHER, P0001: OTHER, 40001: OTHER, '40P01': OTHER, PT404: OTHER,
};
// Odmowy przed zapisem: [nazwa, ustawienia, tekst].
const answers = [
  ['błąd pola', { form: { title: '' } }, 'Tytuł: wymagany tekst do 200 znaków.'],
  ['tylko odczyt', { reads: viewer }, READ_ONLY],
  ['brak rekrutacji w firmie', { reads: { recruitments: null } }, 'Nie znaleziono rekrutacji w tej firmie.'],
  ['zły kontekst', { context: { ...contextOf(2), exerciseId: 'x' } }, 'Odśwież stronę, aby wczytać bieżące dane zadania.'],
];
const readFailures = { 57014: coded(500, '57014'), 'bez kodu': json(500, { message: RAW }) };

const CHECK_VERSION = 'Skopiuj wpisaną treść, otwórz to zadanie z listy zadań (link „← Zadania” na górze strony) i sprawdź w sekcji '
  + '„Historia definicji”, czy jest tam nowa wersja z Twoimi zmianami, zanim spróbujesz ponownie.';
const CHECK_NEW = 'Skopiuj wpisaną treść, otwórz listę zadań (link „← Zadania” na górze strony) i sprawdź, czy to zadanie już na niej jest '
  + '(jeśli lista ma więcej stron, także pod „Następne zadania”), zanim spróbujesz ponownie.';
const unknown = { error: `${WHAT} ${CHECK_VERSION}`, unknown: true };
const states = { 'pierwsza próba': {}, 'po wyniku nieznanym': unknown };

for (const [label, reply] of Object.entries(unknownReplies)) for (const [when, state] of Object.entries(states)) {
  test(`${label}, ${when}: wynik nieznany, jeden zapis`, async () => {
    const outcome = await run({ state, reply });
    assert.deepEqual(outcome.result, unknown);
    unwritten(outcome, 1);
  });
}
for (const [code, text] of Object.entries(refusals)) {
  test(`odmowa ${code} przy pierwszej próbie zachowuje tekst`, async () => {
    const outcome = await run({ reply: coded(400, code) });
    assert.deepEqual(outcome.result, { error: text });
    unwritten(outcome, 1);
  });
  test(`odmowa ${code} po wyniku nieznanym przypomina o wcześniejszej próbie`, async () => {
    const outcome = await run({ reply: coded(400, code), state: unknown });
    assert.deepEqual(outcome.result, { error: `${RETRY} ${MAYBE} ${CHECK_VERSION}`, unknown: true });
    unwritten(outcome, 1);
  });
}
for (const [label, options, text] of answers) {
  test(`${label} przy pierwszej próbie zachowuje tekst`, async () => {
    const outcome = await run(options);
    assert.deepEqual(outcome.result, { error: text });
    unwritten(outcome, 0);
  });
  test(`${label} po wyniku nieznanym nie gubi go`, async () => {
    const outcome = await run({ ...options, state: unknown });
    assert.deepEqual(outcome.result, { error: `${text} ${MAYBE} ${CHECK_VERSION}`, unknown: true });
    unwritten(outcome, 0);
  });
}
for (const [table, text] of [['companies', SAVE], ['company_members', SAVE], ['recruitments', UNREAD]]) {
  for (const [label, reply] of Object.entries(readFailures)) {
    test(`błąd odczytu ${table} (${label}) to przy pierwszej próbie nie wynik nieznany`, async () => {
      const outcome = await run({ reads: { [table]: reply } });
      assert.deepEqual(outcome.result, { error: text });
      unwritten(outcome, 0);
    });
    test(`błąd odczytu ${table} (${label}) po wyniku nieznanym zostawia go na ekranie`, async () => {
      const outcome = await run({ reads: { [table]: reply }, state: unknown });
      assert.deepEqual(outcome.result, unknown);
      unwritten(outcome, 0);
    });
  }
}
for (const [when, state] of Object.entries(states)) test(`udany zapis, ${when}, czyści stan`, async () => {
  const outcome = await run({ state });
  assert.deepEqual(outcome.result, { entryId: ids.saved });
  assert.equal(outcome.revalidated.length, 1);
  // Treść żądania zapisu się nie zmienia.
  assert.deepEqual(outcome.writes, [{ target_recruitment: ids.recruitment, target_exercise: ids.exercise,
    new_definition: { kind: 'competency_test', title: 'Plan', instructions: 'Zaplanuj', expectedOutput: 'Plan', durationMinutes: 20,
      criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] },
    expected_version: 2, expected_position_id: ids.position, expected_position_updated_at: STAMP }]);
});
test('nowe zadanie: wynik nieznany i odmowa ponowienia odsyłają do listy zadań, nie do historii', async () => {
  const first = await run({ version: 0, reply: lost });
  assert.deepEqual(first.result, { error: `${WHAT} ${CHECK_NEW}`, unknown: true });
  const second = await run({ version: 0, reply: coded(409, 'PT409'), state: first.result });
  assert.deepEqual(second.result, { error: `${RETRY} ${MAYBE} ${CHECK_NEW}`, unknown: true });
});
test('wynik nieznany, błąd pola, brak prawa, odmowa i błąd odczytu po kolei nie gubią stanu', async () => {
  let state = {};
  for (const options of [{ reply: lost }, { form: { title: '' } }, { reads: viewer }, { reply: coded(409, 'PT409') },
    { reads: { companies: readFailures[57014] } }, { reads: { recruitments: readFailures[57014] } }]) {
    state = (await run({ ...options, state })).result;
    assert.equal(state.unknown, true);
    assert.ok(state.error.includes(CHECK_VERSION));
  }
  state = (await run({ state })).result;
  assert.deepEqual(state, { entryId: ids.saved });
  // Po udanym zapisie zwykła odmowa znów mówi tylko o sobie.
  assert.deepEqual((await run({ state, reply: coded(409, 'PT409') })).result, { error: refusals.PT409 });
});

// Miejsca, które każą sprawdzić komunikaty, są na stronach, a zapis nie przebudowuje formularza (brak zmiennego key).
test('strony zadań pokazują to, do czego odsyłają komunikaty, i nie resetują formularza', () => {
  const source = file => readFileSync(new URL(`../${root}exercises/${file}`, import.meta.url), 'utf8');
  const page = source('[exerciseId]/page.tsx'), created = source('new/page.tsx');
  for (const text of [page, created]) assert.ok(text.includes('<Link href={base}>← Zadania</Link>'));
  assert.ok(page.includes('<h2>Historia definicji</h2>'));
  assert.ok(source('page.tsx').includes('Następne zadania</Link>'));
  assert.ok(page.includes('!reviewUnavailable && <ExerciseForm companyId='));
  assert.ok(created.includes('<ExerciseForm companyId='));
});
test('ExerciseForm: ręczny zapis dostaje poprzedni stan w całości, a wersja rośnie dopiero po udanym zapisie', async () => {
  let reducer, opened;
  const seen = [], context = contextOf(2), previous = { error: 'x', unknown: true };
  let next = { error: 'y', unknown: true };
  const react = { useRef: current => ({ current }), useActionState: fn => { reducer = fn; return [{}, () => {}, false]; },
    useState: value => {
      const initial = typeof value === 'function' ? value() : value;
      return [initial, update => { if (initial === context) opened = update(context); }];
    } };
  load(`${root}exercise-form.tsx`, { react, 'next/link': () => null,
    './exercise-actions': { saveExerciseDefinition: async (...args) => { seen.push(args); return next; } },
    './exercise-ai-actions': { editExerciseAiProposal: () => assert.fail('korekta AI') },
  }).ExerciseForm({ companyId: ids.company, context });
  const form = new FormData();
  assert.deepEqual(await reducer(previous, form), next);
  assert.deepEqual(seen, [[ids.company, context, previous, form]]);
  assert.equal(opened, undefined);
  next = { entryId: ids.saved };
  assert.deepEqual(await reducer(previous, form), next);
  assert.equal(opened.expectedVersion, 3);
});
