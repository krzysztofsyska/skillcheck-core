// ROADMAP R3 SC-016ar (issue #1031): po nieznanym wyniku zapisu obserwacji każda kolejna nieudana próba nadal mówi, że
// wcześniejsza mogła się udać, i co sprawdzić. Stan niesie `unknown` aż do udanego zapisu. Odmowy przy pierwszej próbie
// zachowują dotychczasowe teksty. Akcja i formularz wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch.
// Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as behavior from '../lib/behavior-assessment.ts';
import * as observation from '../lib/exercise-observation.ts';
import * as writeResult from '../lib/write-result.ts';

const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const route = { companyId: id('a'), recruitmentId: id('b'), applicationId: id('c') }, DEFINITION = id('d'), ENTRY = id('e');
const PATH = `/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}/exercises`;
const navigation = createRequire(import.meta.url)('next/navigation');
const RAW = 'synthetic raw database message';
const definition = { kind: 'competency_test', title: 'Plan', instructions: 'Zaplanuj działanie', expectedOutput: 'Plan', durationMinutes: 20,
  criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] };
const fields = { workSample: 'Syntetyczna praca', rating: 'meets', evidence: 'Podano plan.' };

const CHECK = 'Skopiuj wpisaną treść, bo odświeżenie strony usuwa niezapisany tekst. Potem odśwież stronę i sprawdź w sekcji '
  + '„Historia obserwacji” na dole strony, czy jest tam nowa wersja oceny z Twoimi wpisami, zanim spróbujesz ponownie.';
const UNKNOWN = `Nie wiemy, czy obserwacje zostały zapisane. ${CHECK}`;
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${CHECK}`;
const RETRY_REFUSED = later('Ta ponowna próba została odrzucona i nic nie zapisała.');
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const RUBRIC = 'Nie udało się odczytać wersji zadania w tej rekrutacji.';
const VERSION = 'Nieprawidłowa wersja. Odśwież stronę.';
const EVIDENCE = 'Uzasadnij ocenę konkretnym działaniem, kontekstem i rezultatem.';
const CONFLICT = 'Ocena zmieniła się w innym oknie. Skopiuj zmiany, odśwież i porównaj historię.';
const UNAVAILABLE = 'Zapis obserwacji nie jest jeszcze dostępny w tym środowisku.';
const OTHER = 'Nie udało się potwierdzić zapisu. Dane pozostały w formularzu; sprawdź historię przed ponowieniem.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });
const unknownReplies = {
  'zerwane połączenie': throws,
  '503 bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  'pusty kod': rejected('', 400),
  '08006': rejected('08006', 503),
  '40003': rejected('40003', 500),
  XX000: rejected('XX000', 500),
  '200 bez identyfikatora wpisu': json(200, null),
  '204 bez treści': async () => new Response(null, { status: 204 }),
};
// 42501, 22023, 55000 i PT409 zgłasza sama funkcja; pozostałe to strażnicy usuwania danych, wycofane transakcje i brak funkcji.
const refusals = [
  ['PT409', 409, CONFLICT], ['42501', 403, 'Nie masz uprawnień do tej oceny.'], ['55000', 400, 'Proces jest zamknięty dla nowych ocen.'],
  ['PGRST202', 404, UNAVAILABLE], ['PGRST205', 404, UNAVAILABLE], ['42883', 404, UNAVAILABLE], ['42P01', 404, UNAVAILABLE],
  ['22023', 400, OTHER], ['PT404', 404, OTHER], ['40001', 500, OTHER], ['40P01', 500, OTHER], ['23505', 409, OTHER],
  ['P0001', 400, OTHER], ['57014', 500, OTHER],
];
const fresh = [{}, { error: OTHER }, { entryId: ENTRY }];
const remembered = [{ error: UNKNOWN, unknown: true }, { error: later(EVIDENCE), unknown: true }];

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}
const realAccess = load('lib/action-access.ts', { 'next/navigation': navigation });
const { exerciseUuid } = await import('../lib/exercise-context-identity.ts');

function form(values) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.append(name, value);
  return data;
}

// `reply` podmienia odpowiedź na zapis, `rubric` i `access` odczyty. Każdy zapis jest rejestrowany razem z treścią.
async function run({ state = {}, reply = json(200, ENTRY), rubric, access, canEdit = true, version = 0, values = fields } = {}) {
  const sent = [], revalidated = [], log = console.error;
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname === '/rest/v1/exercise_definition_entries') return (rubric ?? json(200, [{ definition }]))();
      sent.push([pathname.replace('/rest/v1/rpc/', ''), JSON.parse(init.body)]);
      return reply();
    } },
  });
  const { saveExerciseObservations } = load(DIR + 'exercise-observation-actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'behavior-context']: { loadBehaviorContext: access ?? (async () => ({ client, canEdit })) },
    [lib + 'exercise-observation']: observation,
    [lib + 'behavior-assessment']: behavior,
    [lib + 'action-access']: realAccess,
    [lib + 'exercise-context']: { exerciseUuid },
    [lib + 'write-result']: writeResult,
  });
  console.error = () => {};
  try { return { result: await saveExerciseObservations(route, DEFINITION, version, state, form(values)), sent, revalidated }; }
  finally { console.error = log; }
}
const write = (version = 0) => [['save_exercise_observations', { target_application: route.applicationId, target_definition: DEFINITION,
  expected_version: version, new_work_sample: fields.workSample,
  new_observations: [{ criterionIndex: 0, rating: fields.rating, evidence: fields.evidence }] }]];
// Dokładny tekst, więc bez surowego komunikatu bazy.
function expectError({ result, sent, revalidated }, error, writes, unknown = false) {
  assert.deepEqual(result, unknown ? { error, unknown: true } : { error });
  assert.deepEqual(sent, writes);
  assert.deepEqual(revalidated, []);
}

for (const [label, reply] of Object.entries(unknownReplies)) {
  test(`${label}: wynik nieznany z radą, co sprawdzić, zapis wysłany raz`, async () => {
    for (const state of [...fresh, ...remembered]) expectError(await run({ state, reply }), UNKNOWN, write(), true);
  });
}

for (const [code, status, text] of refusals) {
  test(`odmowa ${code} przy pierwszej próbie: dotychczasowy tekst`, async () => {
    for (const state of fresh) expectError(await run({ state, reply: rejected(code, status) }), text, write());
  });
  test(`odmowa ${code} po wyniku nieznanym: mówi o wcześniejszej próbie`, async () => {
    for (const state of remembered) expectError(await run({ state, reply: rejected(code, status) }), RETRY_REFUSED, write(), true);
  });
}

// Wyjścia przed zapisem: tekst pierwszej próby bez zmian i tekst po wyniku nieznanym.
for (const [label, options, today, after] of [
  ['błąd sprawdzenia dostępu', { access: async () => { throw new Error(RAW); } }, ACCESS_FAILED, UNKNOWN],
  ['tylko odczyt', { canEdit: false }, READ_ONLY, later(READ_ONLY)],
  ['nieprawidłowa wersja', { version: -1 }, VERSION, later(VERSION)],
  ['błąd odczytu zadania', { rubric: rejected('57014', 500) }, RUBRIC, later(RUBRIC)],
  ['brak zadania', { rubric: json(200, []) }, RUBRIC, later(RUBRIC)],
  ['brak uzasadnienia', { values: { ...fields, evidence: ' ' } }, EVIDENCE, later(EVIDENCE)],
]) {
  test(`${label}, pierwsza próba: dotychczasowy tekst, bez zapisu`, async () => {
    for (const state of fresh) expectError(await run({ ...options, state }), today, []);
  });
  test(`${label} po wyniku nieznanym: ostrzeżenie zostaje, bez zapisu`, async () => {
    for (const state of remembered) expectError(await run({ ...options, state }), after, [], true);
  });
}

test('sukces, także po wyniku nieznanym: jeden zapis z tą samą wersją i czysty stan', async () => {
  for (const state of [...fresh, ...remembered])
    assert.deepEqual(await run({ state, version: 3 }), { result: { entryId: ENTRY }, sent: write(3), revalidated: [[PATH, 'layout']] });
});

test('wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js', async () => {
  for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
    for (const state of [{}, remembered[0]])
      await assert.rejects(run({ state, access: async () => go() }), error => digest.test(error.digest));
});

// Formularz bez renderowania: sprawdzamy funkcję, którą podaje Reactowi. `save` zastępuje wywołanie akcji.
function mount(save) {
  const cells = [];
  let cell = 0, reducer, initial;
  const { ExerciseObservationForm } = load(DIR + 'exercise-observation-form.tsx', {
    react: {
      useState: value => {
        const index = cell++;
        if (!(index in cells)) cells[index] = value;
        return [cells[index], next => { cells[index] = typeof next === 'function' ? next(cells[index]) : next; }];
      },
      useActionState: (action, start) => { reducer = action; initial = start; return [start, () => {}, false]; },
    },
    'next/navigation': navigation,
    [lib + 'behavior-assessment']: behavior,
    [lib + 'exercise-observation']: observation,
    [lib + 'unsaved-changes']: { useUnsavedChangesWarning() {} },
    './exercise-observation-actions': { saveExerciseObservations: save },
  });
  const entry = { version: 2, work_sample: '', observations: [{ criterionIndex: 0, rating: 'meets', evidence: 'x' }] };
  // Każdy krok to ponowne wyrenderowanie z tymi samymi danymi strony.
  return async state => { cell = 0; ExerciseObservationForm({ route, rubric: { id: DEFINITION, version: 1, definition }, entry }); return reducer(state ?? initial, form(fields)); };
}

test('formularz pamięta wynik nieznany i trzyma tę samą wersję aż do udanego zapisu', async () => {
  const steps = [{ reply: throws }, { canEdit: false }, { rubric: rejected('57014', 500) }, { reply: rejected('PT409', 409) },
    { reply: rejected('PT409', 409) }, {}, { reply: rejected('PT409', 409) }];
  const versions = [], states = [];
  const submit = mount(async (_route, _definition, version, state) => {
    versions.push(version);
    return (await run({ ...steps[versions.length - 1], version, state })).result;
  });
  let state;
  for (let step = 0; step < steps.length; step++) states.push(state = await submit(state));
  assert.deepEqual(states, [{ error: UNKNOWN, unknown: true }, { error: later(READ_ONLY), unknown: true }, { error: later(RUBRIC), unknown: true },
    { error: RETRY_REFUSED, unknown: true }, { error: RETRY_REFUSED, unknown: true }, { entryId: ENTRY }, { error: CONFLICT }]);
  assert.deepEqual(versions, [2, 2, 2, 2, 2, 2, 3]);
});

test('brak odpowiedzi serwera na wysłany formularz to też wynik nieznany, bez ponawiania i bez ekranu błędu', async () => {
  let calls = 0;
  const submit = mount(async () => { calls++; throw new TypeError(RAW); });
  assert.deepEqual(await submit(), { error: UNKNOWN, unknown: true });
  assert.equal(calls, 1);
});

test('formularz przepuszcza przekierowanie do logowania i „nie znaleziono”', async () => {
  for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
    await assert.rejects(mount(async () => go())(), error => digest.test(error.digest));
});

test('strona pokazuje to, co każe sprawdzić komunikat', () => {
  const page = readFileSync(new URL('../' + DIR + 'applications/[applicationId]/exercises/[definitionId]/page.tsx', import.meta.url), 'utf8');
  const [, history] = page.split('<h2>Historia obserwacji</h2>');
  assert.ok(history, 'sekcja historii istnieje i jest za formularzem');
  assert.ok(page.indexOf('<ExerciseObservationForm') < page.indexOf('<h2>Historia obserwacji</h2>'));
  assert.match(history, /Wersja oceny \{entry\.version\}[\s\S]*Autor: \{author\(entry\.author_id\)\}[\s\S]*entry\.work_sample/);
  assert.match(page, /<ExerciseObservationForm key=\{rubric\.data\.id\}/); // klucz bez wersji oceny, więc nowy wpis nie kasuje pamięci
});
