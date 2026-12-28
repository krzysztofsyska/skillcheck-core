// ROADMAP R3 SC-016aq (issue #1010): przypisanie dwóch asesorów i oddanie arkusza z nieznanym wynikiem zapisu nie mówią,
// że nic się nie zmieniło. Formularz pamięta o tym (`unknown` w stanie) przez każdą nieudaną próbę aż do udanego zapisu.
// Pierwsza próba zachowuje dotychczasowe teksty odmów. Żaden tekst nie mówi o arkuszu drugiego asesora.
// Akcje z paired-assessor-actions.ts wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as paidPackage from '../lib/paid-package-screens.ts';
import * as acPair from '../lib/assessment-center-pair.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as writeResult from '../lib/write-result.ts';

const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const UP = '../../../../../lib/';
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), definition: id('d'), pair: id('5'), other: id('3'), owner: id('1'), recruiter: id('2') };
const route = { companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application, definitionId: ids.definition };
const PATH = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/applications/${ids.application}/exercises/${ids.definition}`;
const navigation = createRequire(import.meta.url)('next/navigation');

const RAW = 'synthetic raw database message';
const EARLIER = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const definition = { kind: 'assessment_center', title: 'Rozmowa', instructions: 'Pomóż klientowi', expectedOutput: 'Rozwiązanie',
  durationMinutes: 20, criteria: [{ competency: 'Komunikacja', below: 'Przerywa', meets: 'Słucha', above: 'Podsumowuje' }] };

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const empty = async () => new Response(null, { status: 204 });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status, message = RAW) => json(status, { code, message, details: RAW, hint: null });
const unknownReplies = { 'zerwane połączenie': throws, '503 bez kodu': json(503, { message: RAW }), 'pusty kod': rejected('', 400),
  '08006': rejected('08006', 503), XX000: rejected('XX000', 500) };

const entry = { rating: 'meets', evidence: 'Syntetyczna notatka testowa.', context: 'Rozmowa z klientem.' };
const GENERIC_PAIR = 'Nie przypisano asesorów. Sprawdź skład zespołu i stan rekrutacji.';
const GENERIC_SHEET = 'Nie potwierdzono zapisu. Sprawdź dostęp i stan rekrutacji; wpisana treść pozostaje w formularzu.';
const UNREAD = 'Nie zapisano arkusza. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const UNAVAILABLE = 'Arkusz jest niedostępny. Odśwież stronę.';
const cases = [
  { name: 'assignAssessmentCenterPair', write: 'ac_assign_pair', args: [], fields: { first: ids.owner, second: ids.recruiter },
    payload: { application: ids.application, revision: ids.definition, first_id: ids.owner, second_id: ids.recruiter }, success: json(200, ids.pair),
    question: 'Nie wiemy, czy asesorzy zostali przypisani.',
    check: 'Odśwież stronę i sprawdź, czy nadal jest na niej formularz „Przypisz dwie osoby”, zanim spróbujesz ponownie.',
    generic: GENERIC_PAIR, conflict: 'Asesorzy zostali już przypisani. Odśwież stronę.',
    noAccess: 'Brak dostępu do przypisania asesorów.', temporary: 'Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.',
    invalid: [[{ fields: { first: ids.owner, second: ids.owner } }, 'Wybierz dwie różne osoby z zespołu.']], reads: [] },
  { name: 'submitAssessmentCenterSheet', write: 'ac_submit_sheet', args: [ids.pair], fields: entry,
    payload: { pair_id: ids.pair, sheet: [{ criterionIndex: 0, ...entry }] }, success: empty,
    question: 'Nie wiemy, czy arkusz został oddany.',
    check: 'Skopiuj wpisany tekst, odśwież stronę i sprawdź, czy nadal jest na niej formularz „Twój niezależny arkusz”, zanim spróbujesz ponownie.',
    generic: GENERIC_SHEET, conflict: 'Nie zmieniono arkusza. Mógł zostać już oddany albo dostęp został wstrzymany. Odśwież stronę, aby sprawdzić zapis.',
    noAccess: 'Brak dostępu do oceny.', temporary: 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.',
    invalid: [[{ fields: {} }, 'Uzupełnij każde kryterium.'], [{ version: json(200, []) }, UNAVAILABLE],
      [{ find: json(200, null) }, UNAVAILABLE], [{ find: json(200, ids.other) }, UNAVAILABLE]],
    reads: [['odczyt wersji', { version: rejected('57014', 500) }, UNREAD], ['odczyt pary', { find: rejected('57014', 500) }, UNREAD]] },
];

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

// `reply` podmienia odpowiedź na zapis; reszta opcji podmienia odczyty. Każdy zapis jest rejestrowany razem z treścią.
async function run(item, { state = {}, fields = item.fields, reply = item.success, version, find, access, canEdit = true, owner = ids.owner,
  packageState, enabled = true } = {}) {
  const sent = [], revalidated = [], log = console.error;
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname === '/rest/v1/exercise_definition_entries') return (version ?? json(200, [{ definition }]))();
      if (pathname === '/rest/v1/rpc/ac_find_pair') return (find ?? json(200, ids.pair))();
      sent.push([pathname.replace('/rest/v1/rpc/', ''), JSON.parse(init.body)]);
      return reply();
    } },
  });
  const actions = load(DIR + 'paired-assessor-actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [UP + 'action-access']: realAccess,
    [UP + 'behavior-context']: { loadBehaviorContext: access ?? (async () => ({ client, canEdit, company: { id: ids.company, owner_id: owner }, user: { id: ids.owner } })) },
    [UP + 'assessment-center-pair']: acPair,
    [UP + 'assessment-center-session']: acSession,
    [UP + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => enabled, assessmentCenterScreensMode: () => (packageState ? 'live' : 'preview') },
    [UP + 'assessment-center-package']: { AC_PACKAGE_MISSING_TEXT: acSession.AC_PACKAGE_MISSING_TEXT, loadAcPackageState: async () => packageState },
    [UP + 'paid-package-screens']: paidPackage,
    [UP + 'write-result']: writeResult,
  });
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  console.error = () => {};
  try { return { result: await actions[item.name](route, ...item.args, state, form), sent, revalidated }; }
  finally { console.error = log; }
}
// Dokładny tekst, więc bez surowego komunikatu bazy i bez wzmianki o drugim arkuszu.
function expectError({ result, sent, revalidated }, error, writes, unknown = false) {
  assert.deepEqual(result, unknown ? { error, unknown: true } : { error });
  assert.deepEqual(sent, writes);
  assert.deepEqual(revalidated, []);
}

for (const item of cases) {
  const { name, check, generic, conflict } = item;
  const unknown = `${item.question} ${check}`, later = text => `${text} ${EARLIER} ${check}`;
  const write = [[item.write, item.payload]];
  const fresh = [{}, { error: generic }, { saved: true }];
  const states = [{ error: unknown, unknown: true }, { error: later('Uzupełnij każde kryterium.'), unknown: true }];

  const lost = { ...unknownReplies, ...(item.write === 'ac_assign_pair' && { '200 bez identyfikatora pary': json(200, null) }) };
  for (const [label, reply] of Object.entries(lost)) test(`${name}: ${label} to wynik nieznany z radą, co sprawdzić, zapis raz`, async () => {
    for (const state of [...fresh, ...states]) expectError(await run(item, { state, reply }), unknown, write, true);
  });

  const refusals = [
    ...[['42501', 403], ['22023', 400], ['55000', 400], ['P0001', 400], ['57014', 500], ['PT404', 404], ['40001', 500], ['40P01', 500], ['PGRST202', 404]]
      .map(([code, status]) => [code, status, RAW, generic, RETRY_REFUSED]),
    ['42501', 403, 'Session is not open', generic, RETRY_REFUSED],
    ['PT409', 409, 'Assessment busy', conflict, RETRY_REFUSED],
    ['42501', 403, 'Finalist must be shortlisted', acSession.AC_NOT_SHORTLISTED_TEXT, acSession.AC_NOT_SHORTLISTED_TEXT],
  ];
  for (const [code, status, message, first, retry] of refusals) {
    test(`${name}: odmowa ${code} „${message}” przy pierwszej próbie ma dotychczasowy tekst`, async () => {
      for (const state of fresh) expectError(await run(item, { state, reply: rejected(code, status, message) }), first, write);
    });
    test(`${name}: odmowa ${code} „${message}” po wyniku nieznanym mówi o wcześniejszej próbie`, async () => {
      const reply = rejected(code, status, message);
      for (const state of states) expectError(await run(item, { state, reply }), later(retry), write, true);
    });
  }

  const interrupted = [
    ['odczyt dostępu', { access: async () => { throw new Error(RAW); } }, item.temporary],
    ['odczyt pakietu', { packageState: 'unknown' }, paidPackage.PAID_PACKAGE_CHECK_FAILED_TEXT],
    ...item.reads,
  ];
  for (const [label, options, today] of interrupted) {
    test(`${name}: chwilowy błąd „${label}” przy pierwszej próbie ma dotychczasowy tekst, bez zapisu`, async () => {
      for (const state of fresh) expectError(await run(item, { ...options, state }), today, []);
    });
    test(`${name}: chwilowy błąd „${label}” nie kasuje pamięci, bez zapisu`, async () => {
      for (const state of states) expectError(await run(item, { ...options, state }), unknown, [], true);
    });
  }

  for (const [options, text] of item.invalid) {
    test(`${name}: „${text}” (${Object.keys(options)}) przy pierwszej próbie bez zmian, bez zapisu`, async () => {
      for (const state of fresh) expectError(await run(item, { ...options, state }), text, []);
    });
    test(`${name}: „${text}” (${Object.keys(options)}) po wyniku nieznanym mówi też o wcześniejszej próbie, bez zapisu`, async () => {
      for (const state of states) expectError(await run(item, { ...options, state }), later(text), [], true);
    });
  }

  const bare = [
    ['brak uprawnień', { canEdit: false }, item.noAccess],
    ...(item.write === 'ac_assign_pair' ? [['nie właściciel', { owner: ids.recruiter }, item.noAccess]] : []),
    ['brak pakietu', { packageState: 'missing' }, acSession.AC_PACKAGE_MISSING_TEXT],
    ['wyłączone arkusze', { enabled: false }, 'Arkusze są niedostępne.'],
  ];
  for (const [label, options, text] of bare) {
    test(`${name}: ${label} przy pierwszej próbie ma dotychczasowy tekst, bez zapisu`, async () => {
      for (const state of fresh) expectError(await run(item, { ...options, state }), text, []);
    });
    test(`${name}: ${label} po wyniku nieznanym ma sam ten tekst, a stan dalej pamięta`, async () => {
      for (const state of states) expectError(await run(item, { ...options, state }), text, [], true);
    });
  }

  test(`${name}: pamięć trwa przez kolejne próby i znika dopiero po udanym zapisie`, async () => {
    const refuse = { reply: rejected('PT409', 409) };
    let state = {};
    for (const [options, text] of [[{ reply: throws }, unknown], [item.invalid[0][0], later(item.invalid[0][1])], [{ canEdit: false }, item.noAccess],
      [interrupted[0][1], unknown], [refuse, later(RETRY_REFUSED)], [refuse, later(RETRY_REFUSED)]]) {
      state = (await run(item, { ...options, state })).result;
      assert.deepEqual(state, { error: text, unknown: true });
    }
    const saved = await run(item, { state });
    assert.deepEqual(saved, { result: { saved: true }, sent: write, revalidated: [PATH] });
    expectError(await run(item, { ...refuse, state: saved.result }), conflict, write);
  });

  test(`${name}: logowanie i „nie znaleziono” po wyniku nieznanym idą dalej`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
      await assert.rejects(run(item, { state: states[0], access: async () => go() }), error => digest.test(error.digest));
  });
}

test('przypisanie: PT402 z bazy ma sam tekst o pakiecie, a stan dalej pamięta wynik nieznany', async () => {
  const [item] = cases, reply = rejected('PT402', 402), write = [[item.write, item.payload]];
  expectError(await run(item, { reply }), acSession.AC_PAIR_PACKAGE_MISSING_TEXT, write);
  expectError(await run(item, { reply, state: { error: 'x', unknown: true } }), acSession.AC_PAIR_PACKAGE_MISSING_TEXT, write, true);
});

test('oba formularze zaczynają od pustego stanu, oddają akcji poprzedni stan i mają nazwy podane w radach', async () => {
  const used = [];
  const react = { useActionState: (...args) => { used.push(args); return [{}, () => {}, false]; }, useState: value => [typeof value === 'function' ? value() : value, () => {}], useRef: current => ({ current }) };
  const { PairedAssessorAssignmentForm, PairedAssessorForm } = load(DIR + 'paired-assessor-form.tsx', { react, [UP + 'behavior-assessment']: behavior,
    [UP + 'unsaved-changes']: { useUnsavedChangesWarning() {} } });
  const reply = { error: 'x', unknown: true }, seen = [], action = async (previous, form) => { seen.push([previous, form]); return reply; };
  const html = [PairedAssessorAssignmentForm({ action, options: [] }), PairedAssessorForm({ action, definition })].map(element => JSON.stringify(element));
  for (const [index, legend] of ['Przypisz dwie osoby', 'Twój niezależny arkusz'].entries()) {
    assert.ok(html[index].includes(`"${legend}"`));
    assert.ok(cases[index].check.includes(`„${legend}”`));
    const [reducer, initial] = used[index], previous = { error: 'y', unknown: true }, form = new FormData();
    assert.deepEqual(initial, {});
    assert.equal(await reducer(previous, form), reply);
    assert.equal(seen[index][0], previous);
    assert.equal(seen[index][1], form);
  }
});
