// ROADMAP R3 SC-016ap (issue #998): po zapisie w sesji Assessment Center z nieznanym wynikiem formularz pamięta o nim
// (`unknown` w stanie) przez każdą nieudaną próbę aż do udanego zapisu. Odmowa bazy i walidacja mówią wtedy też, że
// wcześniejsza próba mogła się udać i gdzie na stronie to sprawdzić. Pierwsza próba zachowuje dotychczasowe teksty odmów.
// Akcje z assessment-center/actions.ts wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as paidPackage from '../lib/paid-package-screens.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as template from '../lib/assessment-center-session-template.ts';
import * as writeResult from '../lib/write-result.ts';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const route = { companyId, recruitmentId: ids.recruitment };
const PATH = `/dashboard/${companyId}/recruitments/${ids.recruitment}/assessment-center`;
const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/';
const RAW = 'synthetic raw database message';
const navigation = createRequire(import.meta.url)('next/navigation');

const EARLIER = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const NOT_SAVED = 'Nie zapisano. Sprawdź uprawnienia oraz stan rekrutacji i sesji.';
const SESSION_BUSY = 'Stan sesji zmienił się albo zapis już istnieje. Odśwież stronę i sprawdź, co zostało zapisane.';
const CHECK_FIELDS = 'Sprawdź wypełnione pola: brakuje wymaganej treści albo jest za krótka.';
const RATING_22023 = 'Uzgodniona ocena musi być jedną z dwóch oddanych ocen, a rozbieżność można zapisać tylko przy różnych ocenach.';
const TEXT_STAYS = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const NO_TEXT = 'Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
const NO_ACCESS = 'Brak dostępu do tej czynności.';
const PARTIAL = 'Utworzono sesję, ale nie wszystkie etapy szablonu. Dodaj brakujące etapy ręcznie.';
const PARTIAL_UNKNOWN = 'Utworzono sesję, ale nie wiemy, czy wszystkie etapy szablonu zostały dodane. Odśwież stronę i sprawdź, które etapy są w sesji, zanim dodasz brakujące ręcznie.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status, message = RAW) => json(status, { code, message, details: RAW, hint: null });
const unknownReplies = { 'zerwane połączenie': throws, '503 bez kodu': json(503, { message: RAW }), 'pusty kod': rejected('', 400), '08006': rejected('08006', 503) };

const form = (fields = {}) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const item of [value].flat()) data.append(name, item);
  return data;
};
const criteria = sessionPayload().stages[0].definition.criteria.length;
const reconciliation = { outcome: Array(criteria).fill('discrepancy'), rating: Array(criteria).fill(''), note: Array(criteria).fill('Syntetyczne uzasadnienie.') };

const at = where => `Skopiuj wpisany tekst, odśwież stronę i sprawdź ${where}, zanim spróbujesz ponownie.`;
const pairCheck = legend => at(`uzgodnienie w części „Dowody według kompetencji” oraz to, czy przy tym etapie nadal jest formularz „${legend}”`);
const refresh = where => `Odśwież stronę i sprawdź${where}, zanim spróbujesz ponownie.`;
// `args`: argumenty przed stanem; `where`: rada; `invalid`: [pola, tekst walidacji]; `temporary`: tekst przy błędzie odczytu dostępu.
const entry = (kind, fields, where, more = {}) => ({ name: `recordAcSessionEntry ${kind}`, action: 'recordAcSessionEntry', write: 'ac_session_record_entry',
  args: [ids.applicationA, kind === 'expert_consultation' ? null : ids.stage(0), kind], fields, where, temporary: TEXT_STAYS, ...more });
const cases = [
  { name: 'createAcSession', write: 'ac_session_create', fields: { title: 'Sesja', competencies: 'Diagnoza' }, create: true,
    where: 'Skopiuj wpisany tekst, odśwież stronę i sprawdź, czy sesja jest już utworzona, zanim spróbujesz ponownie.', temporary: TEXT_STAYS },
  { name: 'createAcSessionFromTemplate', write: 'ac_session_create', create: true,
    where: refresh(', czy sesja jest już utworzona i które etapy są na liście „Etapy”') },
  { name: 'addAcSessionStage', write: 'ac_session_add_stage', fields: { kind: acSession.acStageTypes[0][0], revision: ids.definition(0), title: 'Etap' },
    where: at('listę „Etapy”'), temporary: TEXT_STAYS, invalid: [{}, 'Wybierz rodzaj etapu i ćwiczenie Assessment Center.'] },
  { name: 'removeLastAcSessionStage', write: 'ac_session_remove_last_stage',
    where: `${refresh(' listę „Etapy”')} Ponowne kliknięcie może usunąć kolejny etap.` },
  { name: 'addAcSessionFinalist', write: 'ac_session_add_finalist', fields: { application: ids.applicationA },
    where: refresh(' w części „Raport sesji”, kto jest już w sesji'), invalid: [{}, 'Wybierz osobę z shortlisty.'] },
  { name: 'removeAcSessionFinalist', write: 'ac_session_remove_finalist', args: [ids.applicationA],
    where: refresh(' w części „Raport sesji”, czy ta osoba nadal jest w sesji') },
  { name: 'setAcSessionStatus open', action: 'setAcSessionStatus', write: 'ac_session_set_status', args: ['open'],
    where: refresh(', czy pod nazwą sesji jest „Sesja otwarta”') },
  { name: 'setAcSessionStatus closed', action: 'setAcSessionStatus', write: 'ac_session_set_status', args: ['closed'],
    where: refresh(', czy pod nazwą sesji jest „Sesja zamknięta”') },
  { name: 'assignAcSessionPair', write: 'ac_session_assign_pair', args: [ids.stage(0), ids.applicationA], fields: { first: ids.owner, second: ids.recruiter },
    where: refresh(', czy przy tym etapie nadal jest napis „nie przypisano”'),
    invalid: [{ first: ids.owner, second: ids.owner }, 'Wybierz dwie różne osoby z zespołu.'] },
  entry('first_attempt', { work: 'Syntetyczna praca.' }, at('przy tym etapie pozycję „Pierwsza próba”')),
  entry('feedback', { feedback: 'Syntetyczna informacja.' }, at('przy tym etapie pozycję „Informacja zwrotna asesora”')),
  entry('revised_attempt', { work: 'Syntetyczna praca.' }, at('przy tym etapie pozycję „Poprawiona praca”')),
  entry('change_proof', { changes: 'Syntetyczna zmiana.', evidence: 'Syntetyczny dowód.', assessment: acSession.acChangeAssessments[0][0] },
    at('przy tym etapie pozycję „Dowód zmiany”'), { invalid: [{}, 'Wybierz, co pokazuje dowód zmiany.'] }),
  entry('expert_consultation', { note: 'Syntetyczna notatka.' },
    'Skopiuj notatkę, odśwież stronę i sprawdź część „Konsultacja eksperta” przy tej osobie, zanim spróbujesz ponownie. '
    + 'Jeśli masz jeszcze nieoddany arkusz dla tej osoby, notatki zobaczysz dopiero po jego oddaniu. Ponowny zapis może dodać drugą taką samą notatkę.'),
  { name: 'recordAcReconciliation', write: 'ac_record_reconciliation', args: [ids.pair(0)], fields: reconciliation, pair: true, temporary: TEXT_STAYS,
    where: pairCheck('Uzgodnienie ocen'), invalid: [{}, 'Uzupełnij każde kryterium.'] },
  { name: 'confirmAcReconciliation', write: 'ac_confirm_reconciliation', args: [ids.pair(0)], fields: { verdict: 'confirmed' }, pair: true, temporary: TEXT_STAYS,
    where: pairCheck('Odpowiedź na zapis uzgodnienia'), invalid: [{}, 'Wybierz: potwierdzam albo nie zgadzam się.'] },
];
// Odmowy bazy: [kod, status, komunikat, tekst pierwszej próby, tekst po wyniku nieznanym bez dopisku o wcześniejszej próbie].
const refusals = [
  ...[['42501', 403], ['55000', 400], ['23505', 409], ['P0001', 400], ['57014', 500], ['PT404', 404]].map(([code, status]) => [code, status, RAW, NOT_SAVED, RETRY_REFUSED]),
  ['PT409', 409, 'Session busy', SESSION_BUSY, RETRY_REFUSED],
  ['22023', 400, RAW, CHECK_FIELDS],
  ['PT422', 422, 'Coverage plan incomplete', 'Plan pokrycia ma lukę: co najmniej jedna kompetencja nie ma etapu, który ją ocenia. Dodaj etap z odpowiednim kryterium.'],
  ['PT422', 422, 'Finalist limit reached', 'W sesji może być najwyżej 10 finalistów.'],
  ['PT422', 422, 'Stage limit reached', 'Sesja może mieć najwyżej 8 etapów.'],
  ['PT422', 422, 'Session needs a stage and a finalist', 'Sesja wymaga co najmniej jednego etapu i jednego finalisty.'],
  ['PT409', 409, 'Stage revision already has assessments', 'To ćwiczenie ma już przypisanych asesorów poza sesją. Zapisz nową wersję ćwiczenia i wybierz ją jako etap.'],
  ['42501', 403, 'Finalist must be shortlisted', acSession.AC_NOT_SHORTLISTED_TEXT],
  ['42501', 403, 'Session is not open', 'Sesja nie jest otwarta. W szkicu i po zamknięciu nie można dodawać ocen, uzgodnień ani zapisów.'],
  ['42501', 403, 'Assessor required', 'Ten zapis może dodać tylko asesor przypisany do tego etapu.'],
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

// `write(nazwa, numer)` podmienia odpowiedź na zapis; reszta opcji podmienia odczyty. Rejestrujemy każdy zapis.
async function run(item, { state = {}, fields = item.fields, write = () => null, find, read, access, canEdit = true, owner = ids.owner, packageState, enabled = true } = {}) {
  const sent = [], revalidated = [], counts = {}, log = console.error;
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const name = new URL(String(input)).pathname.replace('/rest/v1/rpc/', '');
      if (name === 'ac_session_find') return (find ?? json(200, ids.session))();
      if (name === 'ac_session_read') return (read ?? json(200, sessionPayload()))();
      sent.push(name);
      counts[name] = (counts[name] ?? 0) + 1;
      return (write(name, counts[name]) ?? json(200, ids.session))();
    } },
  });
  const UP = '../../../../../../lib/';
  const actions = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [UP + 'action-access']: realAccess,
    [UP + 'exercise-context']: { exerciseContext: access ?? (async () => ({ client, canEdit, company: { id: companyId, owner_id: owner },
      user: { id: ids.owner }, position: { id: ids.recruitment, updated_at: '2026-12-20T10:00:00+00:00' } })) },
    [UP + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => enabled, assessmentCenterScreensMode: () => (packageState ? 'live' : 'preview') },
    [UP + 'assessment-center-package']: { loadAcPackageState: async () => packageState },
    [UP + 'paid-package-screens']: paidPackage,
    [UP + 'assessment-center-session']: acSession,
    [UP + 'assessment-center-session-template']: template,
    [UP + 'write-result']: writeResult,
    [UP + 'method-binding']: { bindMethodToDefinitions: async () => {} },
  });
  console.error = () => {};
  try { return { result: await actions[item.action ?? item.name](route, ...(item.args ?? []), state, form(fields)), sent, revalidated }; }
  finally { console.error = log; }
}
// Dokładny tekst, więc bez surowego komunikatu bazy.
function expectError({ result, sent, revalidated }, error, writes, unknown = false) {
  assert.deepEqual(result, unknown ? { error, unknown: true } : { error });
  assert.deepEqual(sent, writes);
  assert.deepEqual(revalidated, []);
}

for (const item of cases) {
  const { name, write, where, temporary = NO_TEXT } = item;
  const unknown = `Nie wiemy, czy zapis się udał. ${where}`, later = text => `${text} ${EARLIER} ${where}`;
  const state = { error: unknown, unknown: true };
  // Stan po walidacji albo odmowie ma już inny tekst, a wynik nadal jest nieznany.
  const states = [state, { error: later('Wybierz osobę z shortlisty.'), unknown: true }];
  const reply = response => (fn, n) => (fn === write && n === 1 ? response : null);

  for (const [label, response] of Object.entries(unknownReplies)) {
    test(`${name}: ${label} to wynik nieznany z radą, gdzie sprawdzić, zapis raz`, async () => {
      for (const before of [{}, ...states]) expectError(await run(item, { state: before, write: reply(response) }), unknown, [write], true);
    });
  }
  for (const [code, status, message, plain, retry] of refusals) {
    const special = code === '22023' && name === 'recordAcReconciliation' ? RATING_22023 : plain;
    test(`${name}: odmowa ${code} „${message}” przy pierwszej próbie bez zmian, po wyniku nieznanym mówi o wcześniejszej próbie`, async () => {
      const refuse = { write: reply(rejected(code, status, message)) };
      for (const before of [{}, { error: NOT_SAVED }, { saved: true }]) expectError(await run(item, { ...refuse, state: before }), special, [write]);
      for (const before of states) expectError(await run(item, { ...refuse, state: before }), later(retry ?? special), [write], true);
    });
  }

  const interrupted = [
    ['odczyt dostępu', { access: async () => { throw new Error(RAW); } }, temporary],
    ['odczyt pakietu', { packageState: 'unknown' }, paidPackage.PAID_PACKAGE_CHECK_FAILED_TEXT],
    ...(item.create ? [] : [['odczyt sesji', { find: throws }, NO_TEXT]]),
    ...(item.pair ? [['odczyt arkuszy', { read: throws }, 'Nie udało się wczytać sesji.'],
      ['nieczytelne dane', { read: json(200, { broken: true }) }, 'Nie udało się zweryfikować danych sesji.']] : []),
  ];
  for (const [label, options, today] of interrupted) test(`${name}: chwilowy błąd „${label}” nie kasuje pamięci, bez zapisu`, async () => {
    for (const before of [{}, { error: NOT_SAVED }, { saved: true }]) expectError(await run(item, { ...options, state: before }), today, []);
    for (const before of states) expectError(await run(item, { ...options, state: before }), unknown, [], true);
  });

  const bare = [
    ['brak uprawnień', { canEdit: false }, NO_ACCESS],
    ...(item.pair || item.action === 'recordAcSessionEntry' ? [] : [['nie właściciel', { owner: ids.recruiter }, NO_ACCESS]]),
    ['brak pakietu', { packageState: 'missing' }, acSession.AC_PACKAGE_MISSING_TEXT],
    ['wyłączone sesje', { enabled: false }, 'Sesje Assessment Center są niedostępne.'],
  ];
  test(`${name}: brak dostępu i brak pakietu mają sam dotychczasowy tekst, a stan dalej pamięta wynik nieznany`, async () => {
    for (const [, options, text] of bare) {
      expectError(await run(item, options), text, []);
      expectError(await run(item, { ...options, state }), text, [], true);
    }
    const refuse = { write: reply(rejected('PT402', 402)) };
    expectError(await run(item, refuse), acSession.AC_PACKAGE_MISSING_TEXT, [write]);
    expectError(await run(item, { ...refuse, state }), acSession.AC_PACKAGE_MISSING_TEXT, [write], true);
  });

  const invalid = [
    ...(item.create ? [] : [[{ find: json(200, null) }, 'Nie znaleziono sesji tej rekrutacji. Odśwież stronę.']]),
    ...(item.pair ? [[{ read: json(200, { ...sessionPayload(), finalists: [] }) }, 'Uzgodnienie jest możliwe dopiero po oddaniu obu arkuszy przez asesorów tego etapu.']] : []),
    ...(item.invalid ? [[{ fields: item.invalid[0] }, item.invalid[1]]] : []),
  ];
  if (invalid.length) test(`${name}: walidacja i brak sesji po wyniku nieznanym mówią też o wcześniejszej próbie, bez zapisu`, async () => {
    for (const [options, text] of invalid) {
      expectError(await run(item, options), text, []);
      for (const before of states) expectError(await run(item, { ...options, state: before }), later(text), [], true);
    }
  });

  test(`${name}: pamięć trwa przez kolejne próby i znika dopiero po udanym zapisie`, async () => {
    const refuse = { write: reply(rejected('42501', 403)) };
    let current = {};
    for (const [options, text] of [[{ write: reply(throws) }, unknown], ...(item.invalid ? [[{ fields: item.invalid[0] }, later(item.invalid[1])]] : []),
      [{ canEdit: false }, NO_ACCESS], [interrupted[0][1], unknown], [refuse, later(RETRY_REFUSED)], [refuse, later(RETRY_REFUSED)]]) {
      current = (await run(item, { ...options, state: current })).result;
      assert.deepEqual(current, { error: text, unknown: true });
    }
    const saved = await run(item, { state: current });
    assert.deepEqual(saved.result, { saved: true });
    assert.equal(saved.sent.filter(fn => fn === write).length, 1);
    assert.deepEqual(saved.revalidated, [PATH]);
    expectError(await run(item, { ...refuse, state: saved.result }), NOT_SAVED, [write]);
  });
  test(`${name}: logowanie i „nie znaleziono” po wyniku nieznanym idą dalej`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
      await assert.rejects(run(item, { state, access: async () => go() }), error => digest.test(error.digest));
  });
}

test('szablon: nieznany wynik etapu jest pamiętany, a ponowienie odrzucone przez bazę mówi o wcześniejszej próbie', async () => {
  const item = cases[1];
  for (const fn of ['save_exercise_definition', 'ac_session_add_stage']) {
    const first = await run(item, { write: name => (name === fn ? throws : null) });
    assert.deepEqual(first.result, { error: PARTIAL_UNKNOWN, unknown: true });
    assert.deepEqual(first.revalidated, [PATH]);
    const interrupted = await run(item, { state: first.result, packageState: 'unknown' });
    expectError(interrupted, PARTIAL_UNKNOWN, [], true);
    const retry = await run(item, { state: interrupted.result, write: () => rejected('PT409', 409, 'Session already exists') });
    expectError(retry, `${RETRY_REFUSED} ${EARLIER} ${item.where}`, ['ac_session_create'], true);
  }
});
test('szablon: sesja utworzona przy ponowieniu rozstrzyga wcześniejszą próbę, więc odmowa etapu ma dotychczasowy tekst', async () => {
  const { result } = await run(cases[1], { state: { error: 'Nie wiemy, czy zapis się udał.', unknown: true },
    write: name => (name === 'ac_session_add_stage' ? rejected('42501', 403) : null) });
  assert.deepEqual(result, { error: PARTIAL });
});

test('formularz oddaje akcji swój poprzedni stan i zaczyna od pustego', () => {
  const calls = [], action = () => {};
  const react = { useActionState: (...args) => { calls.push(args); return [{ error: 'x', unknown: true }, () => {}, false]; } };
  const { AcSessionForm } = load(DIR + 'forms.tsx', { react });
  for (let index = 0; index < 2; index += 1) AcSessionForm({ action, legend: '', button: '', saved: '' });
  assert.deepEqual(calls, [[action, {}], [action, {}]]);
  assert.notEqual(calls[0][1], calls[1][1]);
});
