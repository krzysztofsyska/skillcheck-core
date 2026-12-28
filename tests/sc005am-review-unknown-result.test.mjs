// ROADMAP R0 SC-005am (issue #977): po zerwanym połączeniu albo odpowiedzi 5xx przegląd analizy i zmiana wiersza macierzy
// mogą już być w bazie, więc bez kodu odmowy nie wolno pisać „nie zapisano”, także gdy ponowienie nie dojdzie do zapisu.
// SC-005ao (issue #996): stan formularza niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu.
// Akcje (screening/actions.ts), lib/company-access.ts, lib/action-access.ts i lib/screening-flow.ts wykonywane naprawdę;
// prawdziwy klient Supabase z atrapą fetch. Atrapy: sesja, next/cache i dispatch. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as evidence from '../lib/screening-evidence.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as shortlist from '../lib/screening-shortlist.ts';
import * as flow from '../lib/screening-flow.ts';
import * as writeResult from '../lib/write-result.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: uuid(1), recruitmentId: uuid(2), applicationId: uuid(3) };
const ids = { analysis: uuid(4), criterion: uuid(5), candidate: uuid(8), document: uuid(9), position: uuid(10), other: uuid(11) };
const STAMP = '2026-10-01T10:00:00Z';
const RAW = 'synthetic raw database message';
const ACCESS_TEMPORARY = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const REVIEW_TEMPORARY = 'Nie zapisano przeglądu z powodu chwilowego błędu. Spróbuj ponownie.';
const ROW_TEMPORARY = 'Nie zapisano zmiany z powodu chwilowego błędu. Spróbuj ponownie.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const analysisRow = { id: ids.analysis, company_id: route.companyId, candidate_document_id: ids.document,
  execution_status: 'completed', input_cv_text_snapshot: 'Tworzę raporty.', stale_at: null };
const criterionRow = { id: ids.criterion, verdict: 'supported', human_status: 'accepted', updated_at: STAMP };
const rows = {
  companies: { id: route.companyId, owner_id: 'owner' },
  company_members: { role: 'recruiter' },
  applications: { id: route.applicationId, company_id: route.companyId, candidate_id: ids.candidate, recruitment_id: route.recruitmentId },
  recruitments: { id: route.recruitmentId, company_id: route.companyId, position_id: ids.position },
  positions: { id: ids.position, company_id: route.companyId },
  candidate_documents: { id: ids.document, company_id: route.companyId, candidate_id: ids.candidate },
  analysis: analysisRow, latest: { id: ids.analysis }, criteria: [criterionRow], row: criterionRow,
};

// Nazwa odczytu: ta sama tabela jest czytana jako wybrana i najnowsza analiza oraz jako lista i jeden wiersz.
function readName({ pathname, searchParams }) {
  const table = pathname.slice('/rest/v1/'.length);
  if (table === 'screening_analysis_versions') return searchParams.get('select') === 'id' ? 'latest' : 'analysis';
  if (table === 'screening_criterion_results') return searchParams.has('id') ? 'row' : 'criteria';
  return table;
}

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

function formOf(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const reviewForm = { reviewVersion: '0', disposition: 'approved', note: 'Notatka', confirmed: 'on' };
const rowForm = { updatedAt: STAMP, intent: 'rejected', note: 'Notatka' };
const commands = {
  reviewAnalysis: {
    rpc: 'review_screening_result',
    unknown: 'Nie wiemy, czy przegląd został zapisany. Skopiuj notatkę i korekty, jeśli są w formularzu, odśwież stronę i sprawdź „Ostatni przegląd”, zanim spróbujesz ponownie.',
    check: 'Skopiuj notatkę i korekty, jeśli są w formularzu, odśwież stronę i sprawdź „Ostatni przegląd”, zanim spróbujesz ponownie.',
    refused: 'Nie zapisano przeglądu. Wynik, dane lub przegląd mogły się zmienić. Odśwież stronę i porównaj wersje.',
    message: 'Zapisano przegląd. Oryginalny wynik AI pozostał bez zmian.',
    act: (actions, previous, form = {}) => actions.reviewAnalysis(route, ids.analysis, previous, formOf({ ...reviewForm, ...form })),
    // [odczyt, dotychczasowy tekst przy chwilowym błędzie]
    reads: [['companies', ACCESS_TEMPORARY], ['company_members', ACCESS_TEMPORARY],
      ['applications', REVIEW_TEMPORARY], ['recruitments', REVIEW_TEMPORARY],
      ['analysis', REVIEW_TEMPORARY], ['latest', REVIEW_TEMPORARY], ['criteria', 'Nie udało się wczytać kryteriów.']],
    // Prawdziwe odpowiedzi przed zapisem: [nazwa, odczyty, formularz, tekst, cały tekst po wyniku nieznanym, jeśli inny niż tekst + przypomnienie]
    answers: [
      ['tylko odczyt', { company_members: { role: 'viewer' } }, {}, 'Masz dostęp tylko do odczytu.'],
      ['brak zgłoszenia', { applications: null }, {}, 'Nie znaleziono zgłoszenia.'],
      ['analiza nieukończona', { analysis: { ...analysisRow, execution_status: 'processing' } }, {}, 'Przegląd jest dostępny tylko dla ukończonej analizy.'],
      ['analiza zastąpiona', { latest: { id: ids.other } }, {}, 'Analiza została zastąpiona. Otwórz najnowszy wynik i ponów przegląd.',
        'Analiza została zastąpiona nowszą. Wcześniejsza próba mogła się jednak udać. Skopiuj notatkę i korekty, jeśli są w formularzu, odśwież stronę, otwórz tę analizę z listy „Historia analiz” i sprawdź „Ostatni przegląd”.'],
      ['zła wersja', {}, { reviewVersion: 'x' }, 'Odśwież formularz przeglądu.',
        'Formularz przeglądu jest nieaktualny. Wcześniejsza próba mogła się jednak udać. Skopiuj notatkę i korekty, jeśli są w formularzu, odśwież stronę i sprawdź „Ostatni przegląd”, zanim spróbujesz ponownie.'],
      ['brak potwierdzenia', {}, { confirmed: '' }, 'Potwierdź sprawdzenie wyników i cytatów.'],
      ['wiersz niesprawdzony', { criteria: [{ ...criterionRow, human_status: 'unreviewed' }] }, {}, 'Przed zatwierdzeniem sprawdź każdy wiersz macierzy: zaakceptuj, odrzuć albo skoryguj.'],
      ['wynik nieaktualny', { analysis: { ...analysisRow, stale_at: STAMP } }, {}, 'Nieaktualny wynik wymaga ponownej analizy.'],
    ],
  },
  reviewEvidenceRow: {
    rpc: 'review_screening_evidence_row',
    unknown: 'Nie wiemy, czy zmiana w wierszu została zapisana. Skopiuj notatkę i poprawki, jeśli są w formularzu, odśwież stronę i sprawdź w tym wierszu kolumnę „Status człowieka”, zanim spróbujesz ponownie.',
    check: 'Skopiuj notatkę i poprawki, jeśli są w formularzu, odśwież stronę i sprawdź w tym wierszu kolumnę „Status człowieka”, zanim spróbujesz ponownie.',
    refused: 'Nie zapisano zmiany. Wynik może być nieaktualny; odśwież stronę.',
    message: 'Zapisano decyzję człowieka.',
    act: (actions, previous, form = {}) => actions.reviewEvidenceRow(route, ids.analysis, ids.criterion, previous, formOf({ ...rowForm, ...form })),
    reads: [['companies', ACCESS_TEMPORARY], ['company_members', ACCESS_TEMPORARY],
      ['applications', ROW_TEMPORARY], ['recruitments', ROW_TEMPORARY],
      ['analysis', ROW_TEMPORARY], ['row', ROW_TEMPORARY]],
    answers: [
      ['tylko odczyt', { company_members: { role: 'viewer' } }, {}, 'Nie masz uprawnień do edycji.'],
      ['brak zgłoszenia', { applications: null }, {}, 'Nie znaleziono zgłoszenia.'],
      ['analiza nieukończona', { analysis: { ...analysisRow, execution_status: 'processing' } }, {}, 'Wynik nie jest gotowy.'],
      ['brak wiersza', { row: null }, {}, 'Nie znaleziono wiersza macierzy.'],
      // Pierwsza próba jednak przeszła: wiersz ma nowszą godzinę niż formularz.
      ['wiersz już zmieniony', { row: { ...criterionRow, updated_at: '2026-10-01T10:05:00Z' } }, {}, 'Wiersz zmieniono. Odśwież stronę.',
        'Wiersz zmieniono, być może Twoją wcześniejszą próbą zapisu. Skopiuj notatkę i poprawki, jeśli są w formularzu, odśwież stronę i sprawdź w tym wierszu kolumnę „Status człowieka”, zanim spróbujesz ponownie.'],
      ['nieznana operacja', {}, { intent: 'x' }, 'Nieznana operacja.'],
      ['zły werdykt', {}, { intent: 'edited', verdict: 'x' }, 'Nieprawidłowy werdykt.'],
      ['za długa notatka', {}, { note: 'x'.repeat(10001) }, 'Notatka jest zbyt długa.'],
      ['za długie pole', {}, { intent: 'edited', verdict: 'supported', question: 'x'.repeat(4001) }, 'Przekroczono limit pól wiersza.'],
      ['cytat spoza CV', {}, { intent: 'edited', verdict: 'supported', quote: 'Nie ma tego w CV.' }, 'Każdy cytat musi być sprawdzalny w zatwierdzonym CV.'],
      ['werdykt bez cytatu', {}, { intent: 'edited', verdict: 'supported' }, 'Brak cytatów wymaga werdyktu „Brak informacji”.'],
    ],
  },
};

const unknownReplies = {
  'zerwane połączenie': lost,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '400 z pustym kodem': coded(400, ''),
  '08006': coded(503, '08006'),
};
// Kody funkcji i wyzwalaczy: 42501, 22023, 55000, PT409, PT404; reszta to typowe odmowy bazy.
const refusals = { '42501': 403, '22023': 400, '55000': 400, PT409: 409, PT404: 404, '23505': 409, P0001: 400, '57014': 500 };
// Chwilowe błędy odczytu; klient ponawia odczyt tylko przy 503/520 i zerwanym połączeniu, więc 500 nie spowalnia testu.
const readFailures = { '57014': coded(500, '57014'), 'bez kodu': json(500, { message: RAW }) };

// `reads`: funkcja to odpowiedź HTTP, inna wartość to dane odczytu. Każde żądanie zapisu jest rejestrowane.
async function run(command, { previous = {}, reads = {}, reply = json(200, ids.criterion), form } = {}) {
  const writes = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith('/rest/v1/rpc/')) { writes.push(url.pathname.slice('/rest/v1/rpc/'.length)); return reply(); }
      assert.equal(init?.method ?? 'GET', 'GET', url.pathname);
      const name = readName(url);
      assert.ok(Object.hasOwn(rows, name), name);
      const value = Object.hasOwn(reads, name) ? reads[name] : rows[name];
      if (typeof value === 'function') return value();
      // maybeSingle: brak wiersza to pusta lista albo 406 PGRST116, zależnie od nagłówka Accept.
      if (value === null) return new Headers(init?.headers).get('accept')?.includes('vnd.pgrst.object') ? json(406, { code: 'PGRST116', message: 'no rows', details: 'The result contains 0 rows', hint: null })() : json(200, [])();
      return json(200, value)();
    } },
  });
  client.auth.getUser = async () => ({ data: { user: { id: 'user' } }, error: null });
  const lib = '../../../../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    [lib + 'screening-evidence']: evidence,
    [lib + 'screening-flow']: flow,
    [lib + 'screening-dispatch']: { dispatchScreeningWorker: async () => assert.fail('unexpected dispatch'), screeningAiUserEnabled: () => false },
    [lib + 'screening-ui']: screeningUi,
    [lib + 'screening-shortlist']: shortlist,
    [lib + 'write-result']: writeResult,
  });
  const result = await command.act(actions, previous, form);
  assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
  return { result, writes, revalidated };
}

const later = 'Wcześniejsza próba mogła się jednak udać.';
const retryRefused = 'Ta ponowna próba została odrzucona i nic nie zapisała.';

for (const [name, command] of Object.entries(commands)) {
  const unknownState = { error: command.unknown, unknown: true };
  // Stan po wyniku nieznanym i po kolejnym nieudanym wyniku: liczy się pole `unknown`, nie treść komunikatu.
  const afterUnknown = [['po wyniku nieznanym', unknownState], ['po kolejnej nieudanej próbie', { error: 'inny komunikat', unknown: true }]];

  for (const [replyName, reply] of Object.entries(unknownReplies)) {
    for (const [label, previous] of [['pierwsza próba', {}], ...afterUnknown]) {
      test(`${name}: ${replyName}, ${label}, to wynik nieznany, zapis wysłany raz`, async () => {
        assert.deepEqual(await run(command, { previous, reply }), { result: unknownState, writes: [command.rpc], revalidated: [] });
      });
    }
  }

  for (const [code, status] of Object.entries(refusals)) {
    test(`${name}: odmowa ${code}, pierwsza próba — dotychczasowy tekst, zapis wysłany raz`, async () => {
      assert.deepEqual(await run(command, { reply: coded(status, code) }),
        { result: { error: command.refused }, writes: [command.rpc], revalidated: [] });
    });
    for (const [label, previous] of afterUnknown) {
      test(`${name}: odmowa ${code}, ${label} — wcześniejsza próba mogła się udać, zapis wysłany raz`, async () => {
        assert.deepEqual(await run(command, { previous, reply: coded(status, code) }),
          { result: { error: `${retryRefused} ${later} ${command.check}`, unknown: true }, writes: [command.rpc], revalidated: [] });
      });
    }
  }

  for (const [label, previous] of [['pierwsza próba', {}], ...afterUnknown]) {
    test(`${name}: sukces, ${label} — dotychczasowy komunikat bez unknown, zapis wysłany raz`, async () => {
      const { result, writes, revalidated } = await run(command, { previous });
      assert.deepEqual(result, { saved: true, message: command.message });
      assert.deepEqual(writes, [command.rpc]);
      assert.equal(revalidated.length, 1);
    });
  }

  for (const [read, today] of command.reads) for (const [code, failure] of Object.entries(readFailures)) {
    for (const [label, previous, expected] of [
      ...afterUnknown.map(([when, previous]) => [`${when} zostaje wynik nieznany`, previous, unknownState]),
      ['bez wcześniejszego błędu dotychczasowy tekst', {}, { error: today }],
      ['po innym błędzie dotychczasowy tekst', { error: command.refused }, { error: today }],
    ]) {
      test(`${name}: błąd odczytu ${read} (${code}), ${label}, bez zapisu`, async t => {
        t.mock.method(console, 'error', () => {});
        assert.deepEqual(await run(command, { previous, reads: { [read]: failure } }),
          { result: expected, writes: [], revalidated: [] });
      });
    }
  }

  for (const [label, reads, form, sentence, whole = `${sentence} ${later} ${command.check}`] of command.answers) {
    test(`${name}: ${label}, pierwsza próba — dotychczasowy tekst, bez zapisu`, async () => {
      assert.deepEqual(await run(command, { reads, form }), { result: { error: sentence }, writes: [], revalidated: [] });
    });
    for (const [when, previous] of afterUnknown) {
      test(`${name}: ${label}, ${when} — wcześniejsza próba mogła się udać, bez zapisu`, async () => {
        assert.deepEqual(await run(command, { previous, reads, form }),
          { result: { error: whole, unknown: true }, writes: [], revalidated: [] });
      });
    }
  }

  test(`${name}: nieznany wynik przetrwa błąd danych, błąd odczytu i odmowę, a znika po udanym zapisie`, async t => {
    t.mock.method(console, 'error', () => {});
    const [, reads, form] = command.answers.at(-1);
    let previous = {};
    for (const step of [{ reply: lost }, { reads, form }, { reads: { applications: readFailures['57014'] } }, { reply: coded(409, 'PT409') }]) {
      previous = (await run(command, { ...step, previous })).result;
      assert.equal(previous.unknown, true);
      assert.doesNotMatch(previous.error, /^Nie zapisano/);
    }
    previous = (await run(command, { previous })).result;
    assert.deepEqual(previous, { saved: true, message: command.message });
    assert.deepEqual((await run(command, { previous, reply: coded(409, 'PT409') })).result, { error: command.refused });
  });
}

test('zły identyfikator analizy: po wyniku nieznanym odmowa też przypomina o wcześniejszej próbie', async () => {
  const bad = {
    reviewAnalysis: ['Nie znaleziono analizy.', (actions, previous) => actions.reviewAnalysis(route, 'x', previous, formOf(reviewForm))],
    reviewEvidenceRow: ['Nieprawidłowe odwołanie do wyniku.', (actions, previous) => actions.reviewEvidenceRow(route, 'x', ids.criterion, previous, formOf(rowForm))],
  };
  for (const [name, [sentence, act]] of Object.entries(bad)) {
    const command = { ...commands[name], act };
    assert.deepEqual((await run(command)).result, { error: sentence });
    assert.deepEqual(await run(command, { previous: { error: command.unknown, unknown: true } }),
      { result: { error: `${sentence} ${later} ${command.check}`, unknown: true }, writes: [], revalidated: [] });
  }
});

test('formularze przeglądu przekazują akcji poprzedni stan', () => {
  const source = file => readFileSync(new URL(`../app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/${file}`, import.meta.url), 'utf8');
  assert.match(source('controls.tsx'), /await review\(previous, form\)/);
  assert.match(source('controls.tsx'), /reviewAnalysis\(route, analysisId, previous, form\)/);
  // Odmowa zbyt dużego formularza zapada w przeglądarce i też nie może zgubić `unknown`.
  assert.match(source('controls.tsx'), /if \(bytes > 750000\) return afterUnknown\(previous, .*, checkReview\);/);
  assert.match(source('matrix.tsx'), /useActionState<ScreeningFormState, FormData>\(\s*reviewEvidenceRow\.bind\(null, route, analysisId, criterion\.id\), \{\},/);
});
