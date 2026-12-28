// ROADMAP SC-008d (issue #999): po nieznanym wyniku zapisu na shortliście osoba może już na niej być (albo już jej tam nie być),
// więc każdy kolejny nieudany wynik niesie `unknown` i mówi, gdzie to sprawdzić, aż do udanego zapisu.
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
const ids = { analysis: uuid(4), review: uuid(6), entry: uuid(7), candidate: uuid(8), document: uuid(9), position: uuid(10), other: uuid(11) };
const RAW = 'synthetic raw database message';
const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const coded = (status, code) => json(status, { code, message: RAW, details: RAW, hint: null });
const lost = async () => { throw new TypeError(RAW); };

const rows = {
  companies: { id: route.companyId, owner_id: 'owner' },
  company_members: { role: 'recruiter' },
  applications: { id: route.applicationId, company_id: route.companyId, candidate_id: ids.candidate, recruitment_id: route.recruitmentId },
  recruitments: { id: route.recruitmentId, company_id: route.companyId, position_id: ids.position },
  positions: { id: ids.position, company_id: route.companyId },
  candidate_documents: { id: ids.document, company_id: route.companyId, candidate_id: ids.candidate },
  screening_analysis_versions: { id: ids.analysis },
  recruitment_shortlist_entries: { id: ids.entry, removed_at: null },
};

const later = 'Wcześniejsza próba mogła się jednak udać.';
const check = 'Odśwież stronę i sprawdź w sekcji „Shortlista”, czy ta osoba jest na shortliście, zanim spróbujesz ponownie.';
const retryRefused = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const NO_ACCESS = 'Nie masz uprawnień do zmiany shortlisty.';
const NO_CURRENT = 'Nic nie dodano: ta osoba nie ma teraz aktualnej, zatwierdzonej analizy. Odśwież stronę i sprawdź ponownie.';
const GONE = 'Dane tego kandydata nie są już dostępne. Odśwież stronę.';
const SAVE_FAILED = 'Nie udało się zapisać zmiany na shortliście. Odśwież stronę i spróbuj ponownie.';
const addForm = { analysisId: ids.analysis, reviewId: ids.review, policyVersion: 'screening-ranking-v1' };
const contextReads = ['companies', 'company_members', 'applications', 'recruitments', 'positions', 'candidate_documents'];
const remind = sentence => `${sentence} ${later} ${check}`;

// changed: [tekst pierwszej próby, tekst po wyniku nieznanym]; ponowienie dostaje go także wtedy, gdy pierwsza próba przeszła.
const addChanged = ['Nic nie dodano: analiza, przegląd albo shortlista zmieniły się po otwarciu strony. Odśwież stronę i sprawdź ponownie.',
  `Ta ponowna próba nic nie dodała: analiza, przegląd albo shortlista zmieniły się, być może po Twojej wcześniejszej próbie. ${check}`];
const removeChanged = ['Nic nie usunięto: shortlista zmieniła się po otwarciu strony. Odśwież stronę i sprawdź ponownie.',
  `Ta ponowna próba nic nie usunęła: shortlista zmieniła się, być może po Twojej wcześniejszej próbie. ${check}`];
const badForm = ['Odśwież stronę i spróbuj ponownie.', remind('Formularz shortlisty jest nieaktualny.')];
const common = [
  ['tylko odczyt', { company_members: { role: 'viewer' } }, {}, 'Masz dostęp tylko do odczytu.', remind('Masz dostęp tylko do odczytu.')],
  ['brak zgłoszenia', { applications: null }, {}, 'Nie znaleziono zgłoszenia.', remind('Nie znaleziono zgłoszenia.')],
];
const refusals = { '42501': [403, NO_ACCESS, remind(NO_ACCESS)], PT404: [404, GONE, remind(retryRefused)],
  '22023': [400, SAVE_FAILED, remind(retryRefused)], '57014': [500, SAVE_FAILED, remind(retryRefused)] };

const commands = {
  addToShortlist: {
    rpc: 'add_recruitment_shortlist_entry', message: 'Dodano do shortlisty.',
    unknown: 'Nie wiemy, czy osoba została dodana do shortlisty. Odśwież stronę i sprawdź to, zanim spróbujesz ponownie.',
    temporary: 'Nic nie dodano z powodu chwilowego błędu. Spróbuj ponownie.',
    reads: [...contextReads, 'screening_analysis_versions'],
    refusals: { ...refusals, PT409: [409, ...addChanged],
      '55000': [400, NO_CURRENT, remind('Ta ponowna próba nic nie dodała: ta osoba nie ma teraz aktualnej, zatwierdzonej analizy.')] },
    // [nazwa, odczyty, dane wejściowe, tekst pierwszej próby, tekst po wyniku nieznanym]; wszystkie bez zapisu
    answers: [...common, ['zły formularz', {}, { policyVersion: 'x' }, ...badForm],
      ['nowsza analiza', { screening_analysis_versions: { id: ids.other } }, {}, ...addChanged]],
    act: (actions, previous, input) => {
      const form = new FormData();
      for (const [key, value] of Object.entries({ ...addForm, ...input })) form.set(key, value);
      return actions.addToShortlist(route, previous, form);
    },
  },
  removeFromShortlist: {
    rpc: 'remove_recruitment_shortlist_entry', message: 'Usunięto z shortlisty.',
    unknown: 'Nie wiemy, czy osoba została usunięta z shortlisty. Odśwież stronę i sprawdź to, zanim spróbujesz ponownie.',
    temporary: 'Nic nie usunięto z powodu chwilowego błędu. Spróbuj ponownie.',
    reads: [...contextReads, 'recruitment_shortlist_entries'],
    refusals: { ...refusals, PT409: [409, ...removeChanged], '55000': [400, NO_CURRENT, remind(retryRefused)] },
    answers: [...common, ['zły identyfikator', {}, { entryId: 'x' }, ...badForm],
      ['brak wpisu', { recruitment_shortlist_entries: null }, {}, ...removeChanged],
      // Pierwsza próba jednak przeszła: wpis jest już usunięty.
      ['wpis już usunięty', { recruitment_shortlist_entries: { id: ids.entry, removed_at: '2026-10-01T10:00:00Z' } }, {}, ...removeChanged]],
    act: (actions, previous, input) => actions.removeFromShortlist(route, input.entryId ?? ids.entry, previous, new FormData()),
  },
};

const unknownReplies = {
  'zerwane połączenie': lost,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '400 z pustym kodem': coded(400, ''),
  '08006': coded(503, '08006'),
};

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

// `reads`: funkcja to odpowiedź HTTP, inna wartość to dane odczytu. Każde żądanie zapisu jest rejestrowane.
async function run(command, { previous = {}, reads = {}, reply = json(200, ids.entry), input = {} } = {}) {
  const writes = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (address, init) => {
      const { pathname } = new URL(String(address));
      if (pathname.startsWith('/rest/v1/rpc/')) { writes.push(pathname.slice('/rest/v1/rpc/'.length)); return reply(); }
      assert.equal(init?.method ?? 'GET', 'GET', pathname);
      const name = pathname.slice('/rest/v1/'.length);
      assert.ok(Object.hasOwn(rows, name), name);
      const value = Object.hasOwn(reads, name) ? reads[name] : rows[name];
      if (typeof value === 'function') return value();
      // maybeSingle: brak wiersza to pusta lista albo 406 PGRST116, zależnie od nagłówka Accept.
      if (value === null) return new Headers(init?.headers).get('accept')?.includes('vnd.pgrst.object') ? coded(406, 'PGRST116')() : json(200, [])();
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
  const result = await command.act(actions, previous, input);
  assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
  return { result, writes, revalidated };
}

for (const [name, command] of Object.entries(commands)) {
  const unknownState = { error: command.unknown, unknown: true };
  // Liczy się pole `unknown`, nie treść poprzedniego komunikatu.
  const afterUnknown = [['po wyniku nieznanym', unknownState], ['po kolejnej nieudanej próbie', { error: 'inny komunikat', unknown: true }]];
  const first = [['pierwsza próba', {}], ['po zwykłym błędzie', { error: command.temporary }]];

  for (const [replyName, reply] of Object.entries(unknownReplies)) for (const [label, previous] of [...first, ...afterUnknown]) {
    test(`${name}: ${replyName}, ${label}, to wynik nieznany, zapis wysłany raz`, async () => {
      assert.deepEqual(await run(command, { previous, reply }), { result: unknownState, writes: [command.rpc], revalidated: [] });
    });
  }

  for (const [code, [status, today, retry]] of Object.entries(command.refusals)) {
    for (const [label, previous] of first) test(`${name}: odmowa ${code}, ${label} — dotychczasowy tekst, zapis wysłany raz`, async () => {
      assert.deepEqual(await run(command, { previous, reply: coded(status, code) }), { result: { error: today }, writes: [command.rpc], revalidated: [] });
    });
    for (const [label, previous] of afterUnknown) test(`${name}: odmowa ${code}, ${label} — pamięta wcześniejszą próbę, zapis wysłany raz`, async () => {
      assert.deepEqual(await run(command, { previous, reply: coded(status, code) }), { result: { error: retry, unknown: true }, writes: [command.rpc], revalidated: [] });
    });
  }

  for (const read of command.reads) for (const [label, previous, expected] of [
    ...first.map(([label, previous]) => [`${label} — dotychczasowy tekst`, previous, { error: command.temporary }]),
    ...afterUnknown.map(([label, previous]) => [`${label} zostaje wynik nieznany`, previous, unknownState]),
  ]) {
    test(`${name}: błąd odczytu ${read}, ${label}, bez zapisu`, async t => {
      t.mock.method(console, 'error', () => {});
      assert.deepEqual(await run(command, { previous, reads: { [read]: coded(500, '57014') } }), { result: expected, writes: [], revalidated: [] });
    });
  }

  for (const [answer, reads, input, today, retry] of command.answers) {
    for (const [label, previous] of first) test(`${name}: ${answer}, ${label} — dotychczasowy tekst, bez zapisu`, async () => {
      assert.deepEqual(await run(command, { previous, reads, input }), { result: { error: today }, writes: [], revalidated: [] });
    });
    for (const [label, previous] of afterUnknown) test(`${name}: ${answer}, ${label} — pamięta wcześniejszą próbę, bez zapisu`, async () => {
      assert.deepEqual(await run(command, { previous, reads, input }), { result: { error: retry, unknown: true }, writes: [], revalidated: [] });
    });
  }

  test(`${name}: nieznany wynik przetrwa każdy kolejny błąd, a znika po udanym zapisie`, async t => {
    t.mock.method(console, 'error', () => {});
    const [, reads, input] = command.answers[2];
    let previous = {};
    for (const step of [{ reply: lost }, { reads, input }, { reads: { applications: coded(500, '57014') } },
      { reads: { company_members: { role: 'viewer' } } }, { reply: coded(409, 'PT409') }]) {
      previous = (await run(command, { ...step, previous })).result;
      assert.equal(previous.unknown, true);
      assert.doesNotMatch(previous.error, /^Nic nie/);
    }
    const { result, writes, revalidated } = await run(command, { previous });
    assert.deepEqual(result, { saved: true, message: command.message });
    assert.deepEqual(writes, [command.rpc]);
    assert.equal(revalidated.length, 1);
    assert.deepEqual((await run(command, { previous: result, reply: coded(409, 'PT409') })).result, { error: command.refusals.PT409[1] });
  });
}

// Rada ma nazywać to, co naprawdę widać: nagłówek sekcji i zdanie o tym, czy osoba jest na shortliście.
test('ekran analizy ma sekcję i zdania, do których odsyła komunikat', () => {
  const page = readFileSync(new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/page.tsx', import.meta.url), 'utf8');
  for (const text of ['<h2>Shortlista</h2>', 'Ta osoba jest na shortliście.', 'Tej osoby nie ma na shortliście.']) assert.ok(page.includes(text), text);
});
