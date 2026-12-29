// ROADMAP R2 SC-015w (issue #976): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu zmiana etapu, przesunięcie
// kandydata i decyzja człowieka mogły przejść w bazie, więc nie wolno pisać, że się nie udały. Odmowy (writeRejected i PT4xx
// ze strażników bazy) zachowują dotychczasowe teksty, a ponowienie po wyniku nieznanym, przerwane chwilowym błędem odczytu,
// nadal mówi, że wyniku nie znamy. SC-015y (issue #995): stan niesie `unknown` przez każdy nieudany wynik aż do udanego
// zapisu, a odmowy i walidacja mówią wtedy też, że wcześniejsza próba mogła się udać i gdzie to sprawdzić. Akcje wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as writeResult from '../lib/write-result.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const company = id('a'), recruitment = id('b'), application = id('c'), stage = id('d');
const RAW = 'synthetic raw database message';
const TEMPORARY = 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.';
const USAGE = 'Nie udało się sprawdzić historii etapu.';
const LIST = `/dashboard/${company}/recruitments/${recruitment}`;
const CANDIDATE = `${LIST}/applications/${application}/assessments`;
const FILE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/interview-actions.ts', lib = '../../../../../lib/';
const EARLIER = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const navigation = createRequire(import.meta.url)('next/navigation');

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = status => async () => new Response(`<html>${RAW}</html>`, { status, headers: { 'content-type': 'text/html' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });

// Odpowiedzi na zapis, przy których nie wiadomo, czy baza go przyjęła.
const unknownReplies = {
  'zerwane połączenie': throws,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': html(503),
  '400 z pustym kodem': rejected('', 400),
  'kod spoza klas odrzucenia (08006)': rejected('08006', 503),
};
// Odmowy: 42501, 22023 i P0001 zgłaszają same funkcje, PT404, PT409 i PT412 strażnicy na etapach i zgłoszeniach,
// 23503 to klucz obcy chroniący historię etapu.
const refusals = { 42501: 403, 22023: 400, '22P02': 400, 23503: 409, 23505: 409, 23514: 400, 55000: 400, '55P03': 400,
  P0001: 400, P0002: 400, 57014: 500, PT404: 404, PT409: 409, PT412: 412 };

const form = (values = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const reorder = direction => (a, state) => a.reorderRecruitmentStage(company, recruitment, stage, direction, state, form());
const REORDER = {
  write: 'POST rpc/move_assessment_stage', path: LIST, refusal: 'Nie udało się zmienić kolejności etapu.',
  check: 'Odśwież stronę i sprawdź kolejność na liście „Plan etapów oceny”, zanim spróbujesz ponownie. Ponowne kliknięcie może przesunąć etap o dwie pozycje.',
  unknown: 'Nie wiemy, czy kolejność etapu została zmieniona. Odśwież stronę i sprawdź kolejność na liście „Plan etapów oceny”, zanim spróbujesz ponownie. Ponowne kliknięcie może przesunąć etap o dwie pozycje.',
};
const actions = [
  { name: 'zmiana nazwy etapu', write: 'PATCH assessment_stages', path: LIST, rows: true,
    call: (a, state) => a.renameRecruitmentStage(company, recruitment, stage, state, form({ name: 'Rozmowa' })),
    refusal: 'Nie udało się zmienić nazwy etapu.',
    check: 'Odśwież stronę i sprawdź nazwę na liście „Plan etapów oceny”, zanim spróbujesz ponownie.',
    unknown: 'Nie wiemy, czy nazwa etapu została zmieniona. Odśwież stronę i sprawdź nazwę na liście „Plan etapów oceny”, zanim spróbujesz ponownie.' },
  { name: 'przesunięcie etapu wyżej', call: reorder(-1), ...REORDER },
  { name: 'przesunięcie etapu niżej', call: reorder(1), ...REORDER },
  { name: 'usunięcie etapu', write: 'DELETE assessment_stages', path: LIST, rows: true, usage: true,
    call: (a, state) => a.removeUnusedRecruitmentStage(company, recruitment, stage, state, form()),
    refusal: 'Etap jest używany lub nie istnieje. Nie został usunięty.',
    retry: 'Ta ponowna próba nie usunęła etapu.',
    check: 'Odśwież stronę i sprawdź, czy etap jest na liście „Plan etapów oceny”, zanim spróbujesz ponownie.',
    unknown: 'Nie wiemy, czy etap został usunięty. Odśwież stronę i sprawdź, czy jest na liście „Plan etapów oceny”, zanim spróbujesz ponownie.' },
  { name: 'przesunięcie kandydata', write: 'POST rpc/move_application_stage', path: CANDIDATE,
    call: (a, state) => a.moveCandidateStage(company, recruitment, application, { stageId: null, eventId: null }, state, form({ stageId: stage })),
    refusal: 'Przesunięcie kandydata nie powiodło się.',
    check: 'Odśwież stronę i sprawdź „Aktualny etap”, zanim spróbujesz ponownie.',
    unknown: 'Nie wiemy, czy kandydat został przesunięty. Odśwież stronę i sprawdź „Aktualny etap”, zanim spróbujesz ponownie.' },
  { name: 'decyzja człowieka', write: 'POST rpc/set_application_human_decision', path: CANDIDATE,
    call: (a, state) => a.saveHumanDecision(company, recruitment, application, { decision: null, reason: null, eventId: null }, state,
      form({ decision: 'on_hold', reason: 'Syntetyczne uzasadnienie.' })),
    refusal: 'Nie zapisano decyzji. Sprawdź dane i uprawnienia.',
    check: 'Skopiuj uzasadnienie, bo odświeżenie strony je usunie. Potem odśwież stronę i sprawdź „Historia decyzji”, zanim spróbujesz ponownie.',
    unknown: 'Nie wiemy, czy decyzja została zapisana. Skopiuj uzasadnienie, bo odświeżenie strony je usunie. Potem odśwież stronę i sprawdź „Historia decyzji”, zanim spróbujesz ponownie.' },
];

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
const realAccess = load('lib/action-access.ts', { 'next/navigation': navigation });

// `write`, `recruitments` i `usage` podmieniają odpowiedź bazy; `access` zastępuje sprawdzenie dostępu. Rejestrujemy każdy zapis.
async function run(call, { state = {}, write, recruitments, usage, access, canEdit = true } = {}) {
  const writes = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const target = new URL(String(input)).pathname.replace('/rest/v1/', ''), method = init?.method ?? 'GET';
      if (method === 'GET' && target === 'recruitments') return (recruitments ?? json(200, [{ id: recruitment }]))();
      if (method === 'HEAD' && target === 'candidate_assessments')
        return usage ? usage() : new Response(null, { status: 200, headers: { 'content-range': '*/0' } });
      // SC-015aa (#1130): etap, decyzja i ostatni wpis historii przed zapisem, takie same jak na stronie.
      if (method === 'GET' && target === 'applications') return json(200, [{ current_stage_id: null, human_decision: null, human_decision_reason: null }])();
      if (method === 'GET' && ['application_stage_events', 'application_decision_events'].includes(target)) return json(200, [])();
      writes.push(`${method} ${target}`);
      if (write) return write();
      return target.startsWith('rpc/') ? new Response(null, { status: 204 }) : json(200, [{ id: stage }])();
    } },
  });
  const loaded = load(FILE, {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    'next/navigation': navigation,
    [lib + 'action-access']: realAccess,
    [lib + 'company-access']: { companyAccess: access ?? (async () => ({ client, canEdit })) },
    [lib + 'interview-decision']: interviewDecision,
    [lib + 'step4-database']: { step4Client: value => value },
    [lib + 'write-result']: writeResult,
  });
  return { result: await call(loaded, state), writes, revalidated };
}

function expectError({ result, writes, revalidated }, error, sent, unknown = false) {
  assert.deepEqual(result, unknown ? { error, unknown: true } : { error }); // dokładny tekst, więc bez surowego komunikatu bazy
  assert.deepEqual(writes, sent);
  assert.deepEqual(revalidated, []);
}

const accessFails = async () => { throw new Error(RAW); };
const readFailure = rejected('57014', 500);
const usageFailure = async () => new Response(null, { status: 500 });

for (const { name, call, write, path, rows, usage, refusal, unknown, check, retry = RETRY_REFUSED } of actions) {
  const state = { error: unknown, unknown: true }, later = text => `${text} ${EARLIER} ${check}`;
  for (const [reply, response] of Object.entries(unknownReplies)) {
    test(`${name}: ${reply} to wynik nieznany, zapis wysłany raz`, async () => {
      for (const before of [{}, state]) expectError(await run(call, { write: response, state: before }), unknown, [write], true);
    });
  }
  for (const [code, status] of Object.entries(refusals)) {
    test(`${name}: odmowa ${code} zachowuje dotychczasowy tekst, a po wyniku nieznanym mówi o wcześniejszej próbie`, async () => {
      expectError(await run(call, { write: rejected(code, status) }), refusal, [write]);
      expectError(await run(call, { write: rejected(code, status), state }), later(retry), [write], true);
    });
  }
  if (rows) test(`${name}: zero wierszy bez błędu to nie wynik nieznany`, async () => {
    expectError(await run(call, { write: json(200, []) }), refusal, [write]);
    expectError(await run(call, { write: json(200, []), state }), later(retry), [write], true);
  });
  test(`${name}: sukces, także po wyniku nieznanym, zapisuje raz`, async () => {
    for (const before of [{}, state]) {
      assert.deepEqual(await run(call, { state: before }), { result: { saved: true }, writes: [write], revalidated: [path] });
    }
  });

  const interrupted = [
    ['błąd sprawdzenia dostępu', { access: accessFails }, TEMPORARY],
    ['błąd odczytu rekrutacji', { recruitments: readFailure }, TEMPORARY],
    ...(usage ? [['błąd liczenia użyć etapu', { usage: usageFailure }, USAGE]] : []),
  ];
  for (const [cause, options, today] of interrupted) {
    test(`${name}: ${cause} po wyniku nieznanym nadal mówi, że wyniku nie znamy, bez zapisu`, async () => {
      expectError(await run(call, { ...options, state }), unknown, [], true);
    });
    test(`${name}: ${cause} bez wcześniejszego wyniku nieznanego zachowuje dotychczasowy tekst`, async () => {
      for (const before of [{}, { error: refusal }, { saved: true }])
        expectError(await run(call, { ...options, state: before }), today, []);
    });
  }
  test(`${name}: brak uprawnień i brak rekrutacji nie kasują pamięci o wyniku nieznanym`, async () => {
    const missing = 'Nie znaleziono rekrutacji w tej firmie.';
    expectError(await run(call, { canEdit: false }), 'Masz dostęp tylko do odczytu.', []);
    expectError(await run(call, { state, canEdit: false }), 'Masz dostęp tylko do odczytu.', [], true);
    expectError(await run(call, { recruitments: json(200, []) }), missing, []);
    expectError(await run(call, { state, recruitments: json(200, []) }), later(missing), [], true);
  });
  test(`${name}: pamięć o wyniku nieznanym trwa przez kolejne próby aż do udanego zapisu`, async () => {
    const refuse = { write: rejected('42501', 403) };
    let current = {};
    for (const [options, text] of [[{ write: throws }, unknown], [{ canEdit: false }, 'Masz dostęp tylko do odczytu.'],
      [{ recruitments: readFailure }, unknown], [refuse, later(retry)], [refuse, later(retry)]]) {
      current = (await run(call, { ...options, state: current })).result;
      assert.deepEqual(current, { error: text, unknown: true });
    }
    current = (await run(call, { state: current })).result;
    assert.deepEqual(current, { saved: true });
    expectError(await run(call, { ...refuse, state: current }), refusal, [write]);
  });
  test(`${name}: logowanie i „nie znaleziono” po wyniku nieznanym idą dalej`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
      await assert.rejects(run(call, { state, access: async () => go() }), error => digest.test(error.digest));
  });
}

test('walidacja: pierwsza próba bez zmian, po wyniku nieznanym mówi też o wcześniejszej próbie, bez zapisu', async () => {
  const [rename, , , remove, move, decision] = actions;
  const used = async () => new Response(null, { status: 200, headers: { 'content-range': '*/2' } });
  for (const [action, call, text, options] of [
    [rename, (a, s) => a.renameRecruitmentStage(company, recruitment, stage, s, form({ name: ' ' })), 'Podaj nazwę etapu do 200 znaków.'],
    [move, (a, s) => a.moveCandidateStage(company, recruitment, application, { stageId: null, eventId: null }, s, form()), 'Wybierz etap.'],
    [decision, (a, s) => a.saveHumanDecision(company, recruitment, application, { decision: null, reason: null, eventId: null }, s, form({ decision: 'on_hold', reason: 'krótko' })),
      'Uzasadnienie musi mieć od 10 do 5000 znaków.'],
    [remove, remove.call, 'Nie można usunąć etapu używanego w ocenach.', { usage: used }],
  ]) {
    expectError(await run(call, options), text, []);
    expectError(await run(call, { ...options, state: { error: action.unknown, unknown: true } }), `${text} ${EARLIER} ${action.check}`, [], true);
  }
});
