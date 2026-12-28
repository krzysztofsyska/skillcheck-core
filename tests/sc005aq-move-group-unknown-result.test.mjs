// ROADMAP R0 SC-005aq (issue #1016): po zerwanym połączeniu, odpowiedzi 5xx, błędzie bez kodu albo odpowiedzi bez czasu zmiany
// kandydat mógł już zostać przeniesiony do innej grupy, więc nie wolno pisać, że się nie udało. Odmowy przy pierwszej próbie
// zachowują dotychczasowe teksty, a stan niesie `unknown` przez każdy nieudany wynik aż do udanego zapisu. Akcja wykonywana
// naprawdę; prawdziwy klient Supabase z atrapą fetch. Dane syntetyczne, to NIE dowód RLS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as bulk from '../lib/cv-bulk.ts';
import * as bulkActions from '../lib/cv-bulk-actions.ts';
import * as writeResult from '../lib/write-result.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const company = id('a'), recruitment = id('b'), application = id('c');
const STAMP = '2026-12-24T10:00:00.000000+00:00', MOVED = '2026-12-28T10:00:00.123456+00:00';
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/', lib = '../../../../../../lib/';
const PATH = `/dashboard/${company}/recruitments/${recruitment}`;
const WRITE = 'POST rpc/move_preselection_group';
const CHECK = 'Skopiuj uzasadnienie, jeśli je wpisano, bo odświeżenie strony usuwa niezapisany tekst. Potem odśwież stronę i sprawdź, '
  + 'w której grupie jest teraz ten kandydat (a jeśli wybrano tę samą grupę, czy ma dopisek „przeniesiony ręcznie”), zanim spróbujesz ponownie.';
const UNKNOWN = `Nie wiemy, czy kandydat został przeniesiony. ${CHECK}`;
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${CHECK}`;
const RETRY_REFUSED = later('Ta ponowna próba została odrzucona i nic nie zapisała.');
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const READ_FAILED = 'Nic nie przeniesiono z powodu chwilowego błędu. Spróbuj ponownie.';
const MISSING = 'Nie znaleziono kandydata w tej rekrutacji.';
const CONFLICT = 'Grupa zmieniła się w międzyczasie. Odśwież stronę.';
const OTHER = 'Nie udało się przenieść kandydata.';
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
  '200 z null zamiast czasu zmiany': json(200, null),
  '200 z czymś innym niż czas zmiany': json(200, 'ok'),
  '204 bez treści': async () => new Response(null, { status: 204 }),
};
// 42501, 22023, PT404 i PT409 zgłasza sama funkcja (PT409 także przy usuwaniu danych); 40001 i 40P01 to wycofana transakcja.
const refusals = [
  ['PT409', 409, CONFLICT], ['PT404', 404, OTHER], ['42501', 403, OTHER], ['22023', 400, OTHER], ['23514', 400, OTHER],
  ['55P03', 500, OTHER], ['57014', 500, OTHER], ['P0001', 400, OTHER], ['40001', 500, OTHER], ['40P01', 500, OTHER],
  ['PGRST202', 404, OTHER], ['42883', 404, OTHER],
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
async function run({ state = {}, write, applications, access, canEdit = true, target = application, stamp = STAMP,
  values = { group: 'rejected', note: 'Syntetyczne uzasadnienie.' } } = {}) {
  const writes = [], bodies = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const path = new URL(String(input)).pathname.replace('/rest/v1/', ''), method = init?.method ?? 'GET';
      if (method === 'GET' && path === 'applications') {
        return (applications ?? json(200, [{ id: application, company_id: company, recruitment_id: recruitment }]))();
      }
      writes.push(`${method} ${path}`);
      bodies.push(JSON.parse(init.body));
      return (write ?? json(200, MOVED))();
    } },
  });
  const { movePreselectionGroup } = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: realAccess,
    [lib + 'company-access']: { companyAccess: access ?? (async () => ({ client, canEdit })) },
    [lib + 'cv-bulk']: bulk,
    [lib + 'cv-bulk-actions']: bulkActions,
    [lib + 'cv-bulk-server']: { pumpWithSession: async () => {} },
    [lib + 'screening-dispatch']: { screeningAiUserEnabled: () => true },
    [lib + 'write-result']: writeResult,
  });
  const result = await movePreselectionGroup(company, recruitment, target, stamp, state, form(values));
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
  ['błąd sprawdzenia dostępu', { access: async () => { throw new Error(RAW); } }, READ_FAILED, UNKNOWN],
  ['błąd odczytu zgłoszenia', { applications: rejected('57014', 500) }, READ_FAILED, UNKNOWN],
  ['tylko odczyt', { canEdit: false }, READ_ONLY, later(READ_ONLY)],
  ['brak zgłoszenia', { applications: json(200, []) }, MISSING, later(MISSING)],
  ['nieznana grupa', { values: { group: 'x' } }, 'Wybierz grupę.', later('Wybierz grupę.')],
  ['nieprawidłowe dane strony', { target: 'x' }, 'Wybierz grupę.', later('Wybierz grupę.')],
  ['za długie uzasadnienie', { values: { group: 'review', note: 'x'.repeat(501) } },
    'Uzasadnienie może mieć do 500 znaków.', later('Uzasadnienie może mieć do 500 znaków.')],
]) {
  test(`${name}, pierwsza próba: dotychczasowy tekst, bez zapisu`, async t => {
    t.mock.method(console, 'error', () => {});
    for (const state of [{}, { error: OTHER }, { saved: true }]) expectError(await run({ ...options, state }), today, []);
  });
  test(`${name} po wyniku nieznanym: pamięć zostaje, bez zapisu`, async t => {
    t.mock.method(console, 'error', () => {});
    expectError(await run({ ...options, state: before }), after, [], true);
  });
}

test('wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js', async () => {
  for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
    for (const state of [{}, before])
      await assert.rejects(run({ state, access: async () => go() }), error => digest.test(error.digest));
});

test('sukces, także po wyniku nieznanym: jeden zapis z tym samym czasem zmiany i czysty stan', async () => {
  for (const state of [{}, before]) {
    const done = await run({ state });
    assert.deepEqual(done.result, { saved: true });
    assert.deepEqual(done.writes, [WRITE]);
    assert.deepEqual(done.revalidated, [PATH]);
    assert.deepEqual(done.bodies, [{ target_application: application, new_group: 'rejected', expected_updated_at: STAMP,
      move_note: 'Syntetyczne uzasadnienie.' }]);
  }
});

const row = { application_id: application, candidate_name: 'Anna Testowa', has_phone: true, group_key: 'review', source: 'manual',
  raw_score: 50, coverage: 1, updated_at: STAMP, stale: false, unreviewed: false };

test('formularz oddaje akcji poprzedni stan i ten sam czas zmiany, aż do udanego zapisu', async () => {
  // Formularz renderowany naprawdę; przechwytujemy tylko funkcję, którą podaje useActionState.
  const steps = [{ write: throws }, { canEdit: false }, { write: rejected('PT409', 409) }, {}, { write: rejected('PT409', 409) }];
  const stamps = [], states = [];
  let reducer;
  const { PreselectionGroups } = load(DIR + 'groups.tsx', {
    react: { useRef: value => ({ current: value }), useActionState: (action, initial) => { reducer = action; return [initial, () => {}]; } },
    '../../../../../components/submit-button': { SubmitButton: () => null },
    [lib + 'cv-bulk']: bulk,
    './actions': { movePreselectionGroup: async (_company, _recruitment, target, stamp, state, data) => {
      stamps.push(stamp);
      return (await run({ ...steps[stamps.length - 1], target, stamp, state, values: Object.fromEntries(data) })).result;
    } },
  }, true);
  let state = {};
  for (let step = 0; step < steps.length; step++) {
    // Nieudana próba nie odświeża strony, więc wiersz ma nadal ten sam czas zmiany.
    renderToStaticMarkup(PreselectionGroups({ companyId: company, recruitmentId: recruitment, rows: [row], canEdit: true }));
    state = await reducer(state, form({ group: 'rejected', note: 'Dowód.' }));
    states.push(state);
  }
  assert.deepEqual(states, [{ error: UNKNOWN, unknown: true }, { error: later(READ_ONLY), unknown: true },
    { error: RETRY_REFUSED, unknown: true }, { saved: true }, { error: CONFLICT }]);
  assert.deepEqual(stamps, steps.map(() => STAMP));
});

test('lista grup pokazuje każdej roli to, co każe sprawdzić komunikat', () => {
  const { PreselectionGroups } = load(DIR + 'groups.tsx', {
    '../../../../../components/submit-button': { SubmitButton: () => null },
    [lib + 'cv-bulk']: bulk,
    './actions': { movePreselectionGroup: async () => ({}) },
  }, true);
  for (const canEdit of [true, false]) {
    const page = renderToStaticMarkup(PreselectionGroups({ companyId: company, recruitmentId: recruitment, rows: [row], canEdit }));
    assert.match(page, /<h3>Do decyzji rekrutera \(1\)<\/h3><ol><li><a [^>]*>Anna Testowa<\/a>.*? · przeniesiony ręcznie/);
  }
});
