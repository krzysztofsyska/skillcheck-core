// ROADMAP R2 SC-015z (issue #1009): po zerwanym połączeniu, odpowiedzi 5xx, błędzie bez kodu albo odpowiedzi bez id wpisu ocena
// zachowania mogła się zapisać, więc nie wolno pisać, że się nie udało. Odmowy przy pierwszej próbie zachowują dotychczasowe
// teksty, a stan niesie `unknown` przez każdy nieudany wynik aż do udanego zapisu. Akcja wykonywana naprawdę; prawdziwy klient
// Supabase z atrapą fetch. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as behaviorAssessment from '../lib/behavior-assessment.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as writeResult from '../lib/write-result.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const company = id('a'), recruitment = id('b'), application = id('c'), position = id('d'), entry = id('e');
const STAMP = '2026-12-24T10:00:00.000Z', AREA = positionFields.behaviorAreas[0][0];
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';
const PATH = `/dashboard/${company}/recruitments/${recruitment}/applications/${application}/behaviors`;
const WRITE = 'POST rpc/save_behavior_assessment';
const CHECK = 'Skopiuj uzasadnienie, bo odświeżenie strony usuwa niezapisany tekst. Potem odśwież stronę i sprawdź przy tym obszarze '
  + '„Ostatnia ocena” (poziom, autora i datę), zanim spróbujesz ponownie.';
const UNKNOWN = `Nie wiemy, czy ocena została zapisana. ${CHECK}`;
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${CHECK}`;
const RETRY_REFUSED = later('Ta ponowna próba została odrzucona i nic nie zapisała.');
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const MISSING = 'Nie znaleziono zgłoszenia w tej rekrutacji.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const READ_FAILED = 'Nie zapisano oceny z powodu chwilowego błędu. Uzasadnienie pozostało w formularzu. Spróbuj ponownie.';
const CONFLICT = 'Ocena lub profil stanowiska zmieniły się w innym oknie. Skopiuj swoje uzasadnienie, odśwież stronę i porównaj dane przed ponownym zapisem.';
const UNAVAILABLE = 'Oceny z historią nie są jeszcze dostępne w tym środowisku. Możesz nadal korzystać z notatek etapów.';
const OTHER = 'Nie udało się zapisać oceny. Uzasadnienie pozostało w formularzu. Odśwież dane przed ponowieniem, jeśli zapis mógł się zakończyć.';
const before = { error: UNKNOWN, unknown: true };
const navigation = createRequire(import.meta.url)('next/navigation');

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = status => async () => new Response(`<html>${RAW}</html>`, { status, headers: { 'content-type': 'text/html' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });

const unknownReplies = {
  'zerwane połączenie': throws,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': html(503),
  '400 z pustym kodem': rejected('', 400),
  'kod spoza klas odrzucenia (08006)': rejected('08006', 503),
  'nieznane zakończenie transakcji (40003)': rejected('40003', 500),
  '200 z null zamiast id wpisu': json(200, null),
  '204 bez treści': async () => new Response(null, { status: 204 }),
};
// 42501, 22023, 55000 i PT409 zgłasza sama funkcja, PT404 i PT409 strażnicy usuwania danych; 40001 to wycofana transakcja.
const refusals = [
  ['PT409', 409, CONFLICT], ['40001', 500, CONFLICT], ['42501', 403, 'Nie masz uprawnień do zapisu tej oceny.'],
  ['55000', 400, 'Zgłoszenie, rekrutacja lub stanowisko nie pozwalają już na nowe oceny.'],
  ['22023', 400, 'Sprawdź uzasadnienie i wymagany poziom w profilu stanowiska. Obszar musi mieć jeden poprawny poziom.'],
  ['PGRST202', 404, UNAVAILABLE], ['42883', 404, UNAVAILABLE], ['42P01', 404, UNAVAILABLE],
  ['PT404', 404, OTHER], ['23505', 409, OTHER], ['23514', 400, OTHER], ['P0001', 400, OTHER], ['57014', 500, OTHER],
];

function load(file, mocks, jsx) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, ...(jsx && { jsx: ts.JsxEmit.ReactJSX }) },
  }).outputText, absolute);
  return mod.exports;
}
const realAccess = load('lib/action-access.ts', { 'next/navigation': navigation });

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

// `write` i `applications` podmieniają odpowiedź bazy; `access` zastępuje sprawdzenie dostępu. Rejestrujemy każdy zapis.
async function run({ state = {}, write, applications, access, canEdit = true, version = 0, area = AREA,
  values = { rating: 'meets', evidence: 'Syntetyczne działanie i rezultat.' } } = {}) {
  const writes = [], bodies = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const target = new URL(String(input)).pathname.replace('/rest/v1/', ''), method = init?.method ?? 'GET';
      if (method === 'GET' && target === 'applications') return (applications ?? json(200, [{ id: application }]))();
      writes.push(`${method} ${target}`);
      bodies.push(JSON.parse(init.body));
      return (write ?? json(200, entry))();
    } },
  });
  const { saveBehaviorAssessment } = load(DIR + 'behavior-actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: realAccess,
    [lib + 'company-access']: { companyAccess: access ?? (async () => ({ client, canEdit })) },
    [lib + 'position-fields']: positionFields,
    [lib + 'behavior-assessment']: behaviorAssessment,
    [lib + 'write-result']: writeResult,
  });
  const result = await saveBehaviorAssessment(company, recruitment, application, area, version, position, STAMP, state, form(values));
  return { result, writes, bodies, revalidated };
}

function expectError({ result, writes, revalidated }, error, sent, unknown = false) {
  assert.deepEqual(result, unknown ? { error, unknown: true } : { error }); // dokładny tekst, więc bez surowego komunikatu bazy
  assert.deepEqual(writes, sent);
  assert.deepEqual(revalidated, []);
}

for (const [reply, write] of Object.entries(unknownReplies)) {
  test(`${reply}: wynik nieznany, zapis wysłany raz`, async () => {
    expectError(await run({ write }), UNKNOWN, [WRITE], true);
  });
  test(`${reply} po wyniku nieznanym: nadal wynik nieznany, zapis wysłany raz`, async () => {
    expectError(await run({ write, state: before }), UNKNOWN, [WRITE], true);
  });
}

for (const [code, status, text] of refusals) {
  test(`odmowa ${code} przy pierwszej próbie: dotychczasowy tekst`, async () => {
    for (const state of [{}, { error: text }, { saved: true }])
      expectError(await run({ write: rejected(code, status), state }), text, [WRITE]);
  });
  test(`odmowa ${code} po wyniku nieznanym: mówi o wcześniejszej próbie`, async () => {
    expectError(await run({ write: rejected(code, status), state: before }), RETRY_REFUSED, [WRITE], true);
  });
}

// Wyjścia przed zapisem: tekst pierwszej próby bez zmian i tekst po wyniku nieznanym.
for (const [name, options, today, after] of [
  ['błąd sprawdzenia dostępu', { access: async () => { throw new Error(RAW); } }, ACCESS_FAILED, UNKNOWN],
  ['błąd odczytu zgłoszenia', { applications: rejected('57014', 500) }, READ_FAILED, UNKNOWN],
  ['tylko odczyt', { canEdit: false }, READ_ONLY, READ_ONLY],
  ['brak zgłoszenia', { applications: json(200, []) }, MISSING, MISSING],
  ['nieprawidłowe dane strony', { version: -1 }, 'Odśwież stronę, aby wczytać bieżące dane.', later('Odśwież stronę, aby wczytać bieżące dane.')],
  ['nieznany poziom', { values: { rating: 'x', evidence: '' } }, 'Wybierz poziom oceny.', later('Wybierz poziom oceny.')],
  ['brak uzasadnienia', { values: { rating: 'meets', evidence: ' ' } },
    'Uzasadnij ocenę konkretnym działaniem, kontekstem i rezultatem.', later('Uzasadnij ocenę konkretnym działaniem, kontekstem i rezultatem.')],
]) {
  test(`${name}, pierwsza próba: dotychczasowy tekst, bez zapisu`, async () => {
    for (const state of [{}, { error: OTHER }, { saved: true }]) expectError(await run({ ...options, state }), today, []);
  });
  test(`${name} po wyniku nieznanym: pamięć zostaje, bez zapisu`, async () => {
    expectError(await run({ ...options, state: before }), after, [], true);
  });
}

test('wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js', async () => {
  for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
    for (const state of [{}, before])
      await assert.rejects(run({ state, access: async () => go() }), error => digest.test(error.digest));
});

test('sukces, także po wyniku nieznanym: jeden zapis z tą samą wersją i czysty stan', async () => {
  for (const state of [{}, before]) {
    const done = await run({ state, version: 3 });
    assert.deepEqual(done.result, { saved: true });
    assert.deepEqual(done.writes, [WRITE]);
    assert.deepEqual(done.revalidated, [PATH]);
    assert.deepEqual(done.bodies, [{ target_application: application, target_area: AREA, new_rating: 'meets',
      new_evidence: 'Syntetyczne działanie i rezultat.', expected_version: 3, expected_position_id: position, expected_position_updated_at: STAMP }]);
  }
});

test('formularz oddaje akcji poprzedni stan i tę samą wersję, aż do udanego zapisu', async () => {
  // useActionState i useState bez renderowania: sprawdzamy funkcję, którą formularz podaje Reactowi.
  const versions = [], states = [], steps = [{ write: throws }, { canEdit: false }, { write: rejected('PT409', 409) }, {},
    { write: rejected('PT409', 409) }];
  const cells = [];
  let cell = 0, reducer;
  const { BehaviorForm } = load(DIR + 'behavior-form.tsx', {
    react: {
      useState: initial => {
        const index = cell++;
        if (!(index in cells)) cells[index] = initial;
        return [cells[index], value => { cells[index] = value; }];
      },
      useActionState: (action, initial) => { reducer = action; return [initial, () => {}]; },
    },
    '../../../../components/submit-button': { SubmitButton: () => null },
    [lib + 'behavior-assessment']: behaviorAssessment,
    './behavior-actions': { saveBehaviorAssessment: async (...args) => {
      versions.push(args[4]);
      return (await run({ ...steps[versions.length - 1], version: args[4], state: args[7] })).result;
    } },
  }, true);
  let state = {};
  for (let step = 0; step < steps.length; step++) {
    cell = 0;
    BehaviorForm({ companyId: company, recruitmentId: recruitment, applicationId: application, areaKey: AREA,
      positionId: position, positionUpdatedAt: STAMP, assessment: { rating: 'meets', evidence: 'Dowód.', version: 2 } });
    state = await reducer(state, form({ rating: 'meets', evidence: 'Dowód.' }));
    states.push(state);
  }
  assert.deepEqual(states, [{ error: UNKNOWN, unknown: true }, { error: READ_ONLY, unknown: true },
    { error: RETRY_REFUSED, unknown: true }, { saved: true }, { error: CONFLICT }]);
  assert.deepEqual(versions, [2, 2, 2, 2, 3]);
});

test('strona ocen pokazuje to, co każe sprawdzić komunikat', () => {
  const page = readFileSync(new URL('../' + DIR + 'applications/[applicationId]/behaviors/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /Ostatnia ocena: <strong>.*wersja \{entry\.version\}/);
  assert.match(page, /Autor: \{author\(entry\.author_id\)\}/);
  assert.match(page, /polishDateTime\(entry\.created_at\)/);
});
