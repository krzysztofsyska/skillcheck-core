// ROADMAP R3 SC-016an (issue #959): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu zapis w sesji Assessment
// Center mógł przejść w bazie, więc nie wolno pisać „Nie zapisano”. Odmowy (kody PT4xx z funkcji ac_*, kody writeRejected)
// zachowują dotychczasowe teksty. Akcje z app/.../assessment-center/actions.ts wykonywane naprawdę; prawdziwy klient
// Supabase z atrapą fetch: odczyty sesji są poprawne, zmienia się tylko odpowiedź na zapis. Każdy zapis idzie dokładnie raz.
// SC-016ao (issue #972): po wyniku nieznanym ponowienie, przy którym na chwilę nie da się odczytać dostępu, pakietu albo
// sesji, zostawia tekst o nieznanym wyniku i niczego nie zapisuje; pozostałe odpowiedzi mają dotychczasowe teksty.
// Dane syntetyczne.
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
const FILE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/actions.ts';
const RAW = 'synthetic raw database message';
const NOT_SAVED = 'Nie zapisano. Sprawdź uprawnienia oraz stan rekrutacji i sesji.';
// SC-016ap (#998): tekst o nieznanym wyniku kończy się radą, gdzie na stronie sprawdzić ten właśnie zapis; stan niesie `unknown`.
const unknownText = check => `Nie wiemy, czy zapis się udał. ${check}`;
const EARLIER = 'Wcześniejsza próba mogła się jednak udać.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const pairCheck = legend => `Skopiuj wpisany tekst, odśwież stronę i sprawdź uzgodnienie w części „Dowody według kompetencji” oraz to, czy przy tym etapie nadal jest formularz „${legend}”, zanim spróbujesz ponownie.`;
const CHECKS = {
  createAcSession: 'Skopiuj wpisany tekst, odśwież stronę i sprawdź, czy sesja jest już utworzona, zanim spróbujesz ponownie.',
  createAcSessionFromTemplate: 'Odśwież stronę i sprawdź, czy sesja jest już utworzona i które etapy są na liście „Etapy”, zanim spróbujesz ponownie.',
  addAcSessionStage: 'Skopiuj wpisany tekst, odśwież stronę i sprawdź listę „Etapy”, zanim spróbujesz ponownie.',
  removeLastAcSessionStage: 'Odśwież stronę i sprawdź listę „Etapy”, zanim spróbujesz ponownie. Ponowne kliknięcie może usunąć kolejny etap.',
  addAcSessionFinalist: 'Odśwież stronę i sprawdź w części „Raport sesji”, kto jest już w sesji, zanim spróbujesz ponownie.',
  removeAcSessionFinalist: 'Odśwież stronę i sprawdź w części „Raport sesji”, czy ta osoba nadal jest w sesji, zanim spróbujesz ponownie.',
  'setAcSessionStatus open': 'Odśwież stronę i sprawdź, czy pod nazwą sesji jest „Sesja otwarta”, zanim spróbujesz ponownie.',
  'setAcSessionStatus closed': 'Odśwież stronę i sprawdź, czy pod nazwą sesji jest „Sesja zamknięta”, zanim spróbujesz ponownie.',
  assignAcSessionPair: 'Odśwież stronę i sprawdź, czy przy tym etapie nadal jest napis „nie przypisano”, zanim spróbujesz ponownie.',
  recordAcSessionEntry: 'Skopiuj wpisany tekst, odśwież stronę i sprawdź przy tym etapie pozycję „Pierwsza próba”, zanim spróbujesz ponownie.',
  recordAcReconciliation: pairCheck('Uzgodnienie ocen'),
  confirmAcReconciliation: pairCheck('Odpowiedź na zapis uzgodnienia'),
};
const SESSION_BUSY = 'Stan sesji zmienił się albo zapis już istnieje. Odśwież stronę i sprawdź, co zostało zapisane.';
const CHECK_FIELDS = 'Sprawdź wypełnione pola: brakuje wymaganej treści albo jest za krótka.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const SAVE_FAILED = 'Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
const PARTIAL = 'Utworzono sesję, ale nie wszystkie etapy szablonu. Dodaj brakujące etapy ręcznie.';
const PARTIAL_UNKNOWN = 'Utworzono sesję, ale nie wiemy, czy wszystkie etapy szablonu zostały dodane. Odśwież stronę i sprawdź, które etapy są w sesji, zanim dodasz brakujące ręcznie.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = status => async () => new Response(`<html>${RAW}</html>`, { status, headers: { 'content-type': 'text/html' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status, message = RAW) => json(status, { code, message, details: RAW, hint: null });

// Odpowiedzi na zapis, przy których nie wiadomo, czy baza przyjęła wpis.
const unknownReplies = {
  'zerwane połączenie': throws,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': html(503),
  '400 z pustym kodem': rejected('', 400),
  'kod spoza klas odrzucenia (08006)': rejected('08006', 503),
};
// Odmowy bazy: zapis się nie wykonał, dotychczasowy tekst.
const refusalReplies = {
  '42501': rejected('42501', 403),
  '55000': rejected('55000', 400),
  '23505': rejected('23505', 409),
  '22P02': rejected('22P02', 400),
  P0001: rejected('P0001', 400),
  '57014': rejected('57014', 500),
  PGRST205: rejected('PGRST205', 404),
  PGRST204: rejected('PGRST204', 400),
  PT404: rejected('PT404', 404),
  PT429: rejected('PT429', 429),
};
// Odmowy z kodem PT4xx, które mają własny tekst (dotychczasowe).
const mappedRefusals = [
  ['PT402', rejected('PT402', 402), acSession.AC_PACKAGE_MISSING_TEXT],
  ['PT409', rejected('PT409', 409), SESSION_BUSY],
  ['PT422 bez znanego komunikatu', rejected('PT422', 422), 'Sesja wymaga co najmniej jednego etapu i jednego finalisty.'],
  ['22023', rejected('22023', 400), CHECK_FIELDS],
];

// [nazwa, wywołanie, nazwa funkcji zapisu w bazie]
const writes = [
  ['createAcSession', (a, prev = {}) => a.createAcSession(route, prev, form({ title: 'Sesja', competencies: 'Diagnoza\nKomunikacja' })), 'ac_session_create'],
  ['addAcSessionStage', (a, prev = {}) => a.addAcSessionStage(route, prev, form({ kind: acSession.acStageTypes[0][0], revision: ids.definition(0), title: 'Etap' })), 'ac_session_add_stage'],
  ['removeLastAcSessionStage', (a, prev = {}) => a.removeLastAcSessionStage(route, prev, form({})), 'ac_session_remove_last_stage'],
  ['addAcSessionFinalist', (a, prev = {}) => a.addAcSessionFinalist(route, prev, form({ application: ids.applicationA })), 'ac_session_add_finalist'],
  ['removeAcSessionFinalist', (a, prev = {}) => a.removeAcSessionFinalist(route, ids.applicationA, prev, form({})), 'ac_session_remove_finalist'],
  ['setAcSessionStatus open', (a, prev = {}) => a.setAcSessionStatus(route, 'open', prev, form({})), 'ac_session_set_status'],
  ['setAcSessionStatus closed', (a, prev = {}) => a.setAcSessionStatus(route, 'closed', prev, form({})), 'ac_session_set_status'],
  ['assignAcSessionPair', (a, prev = {}) => a.assignAcSessionPair(route, ids.stage(0), ids.applicationA, prev, form({ first: ids.owner, second: ids.recruiter })), 'ac_session_assign_pair'],
  ['recordAcSessionEntry', (a, prev = {}) => a.recordAcSessionEntry(route, ids.applicationA, ids.stage(0), 'first_attempt', prev, form({ work: 'Syntetyczna praca.' })), 'ac_session_record_entry'],
  ['recordAcReconciliation', (a, prev = {}) => a.recordAcReconciliation(route, ids.pair(0), prev, form(reconciliation)), 'ac_record_reconciliation'],
  ['confirmAcReconciliation', (a, prev = {}) => a.confirmAcReconciliation(route, ids.pair(0), prev, form({ verdict: 'confirmed' })), 'ac_confirm_reconciliation'],
];

function form(fields) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.append(name, value);
  return data;
}
const criteria = sessionPayload().stages[0].definition.criteria.length;
const reconciliation = { outcome: Array(criteria).fill('discrepancy'), rating: Array(criteria).fill(''), note: Array(criteria).fill('Syntetyczne uzasadnienie.') };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const root = fileURLToPath(new URL('../', import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

// `failAt(nazwa, numer wywołania)` zwraca atrapę odpowiedzi dla zapisu albo null (sukces). Odczyty są poprawne,
// chyba że `reads` podmienia odpowiedź: find, read (atrapa fetch), access (loader dostępu), packageState (tryb live).
async function run(act, failAt = () => null, reads = {}) {
  const sent = [], counts = {}, binds = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const name = new URL(String(input)).pathname.replace('/rest/v1/rpc/', '');
      if (name === 'ac_session_find') return (reads.find ?? json(200, ids.session))();
      if (name === 'ac_session_read') return (reads.read ?? json(200, sessionPayload()))();
      sent.push(name);
      counts[name] = (counts[name] ?? 0) + 1;
      const fail = failAt(name, counts[name]);
      if (fail) return fail();
      const body = name === 'save_exercise_definition' ? ids.definition(0) : name === 'ac_session_create' ? ids.session : null;
      return json(200, body)();
    } },
  });
  const UP = '../../../../../../lib/';
  const actions = load(FILE, {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [UP + 'action-access']: { accessForSave: load => load, accessReadFailed: ACCESS_FAILED },
    [UP + 'exercise-context']: { exerciseContext: async () => (reads.access === null ? null : { client, canEdit: true, company: { id: companyId, owner_id: ids.owner },
      user: { id: ids.owner }, position: { id: ids.recruitment, updated_at: '2026-12-20T10:00:00+00:00' }, ...reads.access }) },
    [UP + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => (reads.packageState ? 'live' : 'preview') },
    [UP + 'assessment-center-package']: { loadAcPackageState: async () => reads.packageState ?? 'active' },
    [UP + 'paid-package-screens']: paidPackage,
    [UP + 'assessment-center-session']: acSession,
    [UP + 'assessment-center-session-template']: template,
    [UP + 'write-result']: writeResult,
    [UP + 'method-binding']: { bindMethodToDefinitions: async (...args) => { binds.push(args); } },
  });
  const result = await act(actions);
  return { result, sent, binds, revalidated };
}

const expectNoRaw = result => assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');

for (const [name, act, rpc] of writes) {
  for (const [replyName, reply] of Object.entries(unknownReplies)) {
    test(`${name}: ${replyName} to wynik nieznany, zapis wysłany raz`, async () => {
      const { result, sent, revalidated } = await run(act, (fn, n) => (fn === rpc && n === 1 ? reply : null));
      assert.deepEqual(result, { error: unknownText(CHECKS[name]), unknown: true });
      expectNoRaw(result);
      assert.deepEqual(sent, [rpc]);
      assert.deepEqual(revalidated, []);
    });
  }

  for (const [code, reply] of Object.entries(refusalReplies)) {
    test(`${name}: odmowa ${code} zachowuje „Nie zapisano”, zapis wysłany raz`, async () => {
      const { result, sent, revalidated } = await run(act, (fn, n) => (fn === rpc && n === 1 ? reply : null));
      assert.deepEqual(result, { error: NOT_SAVED });
      expectNoRaw(result);
      assert.deepEqual(sent, [rpc]);
      assert.deepEqual(revalidated, []);
    });
  }

  for (const [label, reply, text] of mappedRefusals) {
    if (name === 'recordAcReconciliation' && label === '22023') continue; // ma własny tekst (SC-015 uzgodnień), sprawdzony niżej
    test(`${name}: odmowa ${label} zachowuje dotychczasowy tekst, zapis wysłany raz`, async () => {
      const { result, sent, revalidated } = await run(act, (fn, n) => (fn === rpc && n === 1 ? reply : null));
      assert.deepEqual(result, { error: text });
      expectNoRaw(result);
      assert.deepEqual(sent, [rpc]);
      assert.deepEqual(revalidated, []);
    });
  }

  test(`${name}: sukces zapisuje raz i odświeża stronę`, async () => {
    const { result, sent, revalidated } = await run(act);
    assert.deepEqual(result, { saved: true });
    assert.deepEqual(sent, [rpc]);
    assert.deepEqual(revalidated, [PATH]);
  });
}

test('recordAcReconciliation: odmowa 22023 zachowuje tekst o uzgodnionej ocenie', async () => {
  const { result, sent } = await run(writes[9][1], (fn, n) => (fn === 'ac_record_reconciliation' && n === 1 ? rejected('22023', 400) : null));
  assert.deepEqual(result, { error: 'Uzgodniona ocena musi być jedną z dwóch oddanych ocen, a rozbieżność można zapisać tylko przy różnych ocenach.' });
  assert.deepEqual(sent, ['ac_record_reconciliation']);
});

test('recordAcReconciliation: zerwane połączenie to wynik nieznany, zapis wysłany raz', async () => {
  const { result, sent } = await run(writes[9][1], (fn, n) => (fn === 'ac_record_reconciliation' && n === 1 ? throws : null));
  assert.deepEqual(result, { error: unknownText(CHECKS.recordAcReconciliation), unknown: true });
  assert.deepEqual(sent, ['ac_record_reconciliation']);
});

test('addAcSessionStage: odmowa z komunikatem bazy zachowuje dotychczasowy tekst', async () => {
  const [, act] = writes[1];
  const cases = [
    [rejected('42501', 403, 'Session is not open'), 'Sesja nie jest otwarta. W szkicu i po zamknięciu nie można dodawać ocen, uzgodnień ani zapisów.'],
    [rejected('PT409', 409, 'Stage revision already has assessments'), 'To ćwiczenie ma już przypisanych asesorów poza sesją. Zapisz nową wersję ćwiczenia i wybierz ją jako etap.'],
    [rejected('PT422', 422, 'Stage limit reached'), 'Sesja może mieć najwyżej 8 etapów.'],
  ];
  for (const [reply, text] of cases) {
    const { result, sent } = await run(act, (fn, n) => (fn === 'ac_session_add_stage' && n === 1 ? reply : null));
    assert.deepEqual(result, { error: text });
    assert.deepEqual(sent, ['ac_session_add_stage']);
  }
});

test('createAcSession: odpowiedź bez błędu zapisuje sesję i nie zgłasza wyniku nieznanego', async () => {
  const { result, sent } = await run(writes[0][1]);
  assert.deepEqual(result, { saved: true });
  assert.deepEqual(sent, ['ac_session_create']);
});

// Szablon: sesja, potem dla każdego etapu zapis definicji i dodanie etapu. Każdy zapis wysłany raz.
const templateAct = a => a.createAcSessionFromTemplate(route, {}, new FormData());
const stages = template.hrbpCaseTemplate.stages.length;
const flow = (n = stages) => Array.from({ length: n }, () => ['save_exercise_definition', 'ac_session_add_stage']).flat();

test('szablon: odmowa tworzenia sesji zachowuje „Nie zapisano”, bez etapów', async () => {
  const { result, sent, binds } = await run(templateAct, (fn, n) => (fn === 'ac_session_create' && n === 1 ? rejected('42501', 403) : null));
  assert.deepEqual(result, { error: NOT_SAVED });
  assert.deepEqual(sent, ['ac_session_create']);
  assert.equal(binds.length, 0);
});

for (const [replyName, reply] of Object.entries(unknownReplies)) {
  test(`szablon: ${replyName} przy tworzeniu sesji to wynik nieznany, bez etapów`, async () => {
    const { result, sent, revalidated } = await run(templateAct, (fn, n) => (fn === 'ac_session_create' && n === 1 ? reply : null));
    assert.deepEqual(result, { error: unknownText(CHECKS.createAcSessionFromTemplate), unknown: true });
    expectNoRaw(result);
    assert.deepEqual(sent, ['ac_session_create']);
    assert.deepEqual(revalidated, []);
  });
}

test('szablon: sesja bez danych i bez błędu to wynik nieznany, bez etapów', async () => {
  const { result, sent } = await run(templateAct, (fn, n) => (fn === 'ac_session_create' && n === 1 ? json(200, null) : null));
  assert.deepEqual(result, { error: unknownText(CHECKS.createAcSessionFromTemplate), unknown: true });
  assert.deepEqual(sent, ['ac_session_create']);
});

for (const [replyName, reply] of Object.entries(unknownReplies)) {
  test(`szablon: ${replyName} przy pierwszej definicji to wynik nieznany, bez wiązania metody`, async () => {
    const { result, sent, binds, revalidated } = await run(templateAct, (fn, n) => (fn === 'save_exercise_definition' && n === 1 ? reply : null));
    assert.deepEqual(result, { error: PARTIAL_UNKNOWN, unknown: true });
    expectNoRaw(result);
    assert.deepEqual(sent, ['ac_session_create', 'save_exercise_definition']);
    assert.equal(binds.length, 0);
    assert.deepEqual(revalidated, [PATH]);
  });
}

test('szablon: definicja bez danych i bez błędu to wynik nieznany', async () => {
  const { result, sent } = await run(templateAct, (fn, n) => (fn === 'save_exercise_definition' && n === 1 ? json(200, null) : null));
  assert.deepEqual(result, { error: PARTIAL_UNKNOWN, unknown: true });
  assert.deepEqual(sent, ['ac_session_create', 'save_exercise_definition']);
});

test('szablon: odmowa definicji (PT409) zachowuje dotychczasowy tekst częściowej sesji', async () => {
  const { result, sent, binds } = await run(templateAct, (fn, n) => (fn === 'save_exercise_definition' && n === 1 ? rejected('PT409', 409) : null));
  assert.deepEqual(result, { error: PARTIAL });
  assert.deepEqual(sent, ['ac_session_create', 'save_exercise_definition']);
  assert.equal(binds.length, 0);
});

test('szablon: wynik nieznany przy dodawaniu drugiego etapu, każdy zapis raz, metoda związana po zapisanych definicjach', async () => {
  const { result, sent, binds } = await run(templateAct, (fn, n) => (fn === 'ac_session_add_stage' && n === 2 ? throws : null));
  assert.deepEqual(result, { error: PARTIAL_UNKNOWN, unknown: true });
  expectNoRaw(result);
  assert.deepEqual(sent, ['ac_session_create', ...flow(2)]);
  assert.equal(binds.length, 1);
});

test('szablon: odmowa dodania pierwszego etapu zachowuje dotychczasowy tekst, metoda związana raz', async () => {
  const { result, sent, binds } = await run(templateAct, (fn, n) => (fn === 'ac_session_add_stage' && n === 1 ? rejected('42501', 403) : null));
  assert.deepEqual(result, { error: PARTIAL });
  assert.deepEqual(sent, ['ac_session_create', 'save_exercise_definition', 'ac_session_add_stage']);
  assert.equal(binds.length, 1);
});

test('szablon: wynik nieznany przy zapisie drugiej definicji, zapis nie jest ponawiany', async () => {
  const { result, sent, binds } = await run(templateAct, (fn, n) => (fn === 'save_exercise_definition' && n === 2 ? html(503) : null));
  assert.deepEqual(result, { error: PARTIAL_UNKNOWN, unknown: true });
  assert.deepEqual(sent, ['ac_session_create', 'save_exercise_definition', 'ac_session_add_stage', 'save_exercise_definition']);
  assert.equal(binds.length, 1);
});

test('szablon: sukces zapisuje wszystkie etapy raz i wiąże metodę', async () => {
  const { result, sent, binds, revalidated } = await run(templateAct);
  assert.deepEqual(result, { saved: true });
  assert.deepEqual(sent, ['ac_session_create', ...flow()]);
  assert.equal(binds.length, 1);
  assert.deepEqual(revalidated, [PATH]);
});

// --- SC-016ao (#972): ponowienie po wyniku nieznanym -------------------------------------------------------
const retried = [...writes, ['createAcSessionFromTemplate', (a, prev = {}) => a.createAcSessionFromTemplate(route, prev, new FormData())]];
const withText = ['createAcSession', 'addAcSessionStage', 'recordAcSessionEntry', 'recordAcReconciliation', 'confirmAcReconciliation'];
const otherErrors = [NOT_SAVED, SESSION_BUSY, PARTIAL, SAVE_FAILED];

for (const [name, act] of retried) {
  const creates = name.startsWith('createAcSession'), pair = name.endsWith('AcReconciliation');
  // Chwilowe błędy przed zapisem: [opis, odczyty, dotychczasowy tekst].
  const momentary = [
    ['odczyt dostępu', { access: null }, withText.includes(name) ? ACCESS_FAILED : SAVE_FAILED],
    ['odczyt pakietu', { packageState: 'unknown' }, paidPackage.PAID_PACKAGE_CHECK_FAILED_TEXT],
    ...(creates ? [] : [
      ['ac_session_find: zerwane połączenie', { find: throws }, SAVE_FAILED],
      ['ac_session_find: 503', { find: html(503) }, SAVE_FAILED],
    ]),
    ...(pair ? [
      ['ac_session_read: zerwane połączenie', { read: throws }, 'Nie udało się wczytać sesji.'],
      ['ac_session_read: 503', { read: html(503) }, 'Nie udało się wczytać sesji.'],
      ['ac_session_read: nieczytelne dane', { read: json(200, { broken: true }) }, 'Nie udało się zweryfikować danych sesji.'],
    ] : []),
  ];
  const UNKNOWN = unknownText(CHECKS[name]), later = text => `${text} ${EARLIER} ${CHECKS[name]}`;
  const unknownTexts = name === 'createAcSessionFromTemplate' ? [UNKNOWN, PARTIAL_UNKNOWN] : [UNKNOWN];
  for (const [label, reads, today] of momentary) {
    test(`SC-016ao ${name}: po wyniku nieznanym „${label}” zostawia ten sam tekst, także drugi raz, bez zapisu`, async () => {
      for (const text of unknownTexts) {
        const first = await run(a => act(a, { error: text, unknown: true }), undefined, reads);
        const second = await run(a => act(a, first.result), undefined, reads);
        for (const { result, sent, revalidated } of [first, second]) {
          assert.deepEqual(result, { error: text, unknown: true });
          assert.deepEqual(sent, []);
          assert.deepEqual(revalidated, []);
        }
      }
    });
    test(`SC-016ao ${name}: bez wyniku nieznanego „${label}” ma dotychczasowy tekst, bez zapisu`, async () => {
      for (const previous of [{}, ...otherErrors.map(error => ({ error }))]) {
        const { result, sent } = await run(a => act(a, previous), undefined, reads);
        assert.deepEqual(result, { error: today });
        assert.deepEqual(sent, []);
      }
    });
  }

  // Odpowiedzi, które nie są chwilowym błędem, zachowują dotychczasowy tekst. SC-016ap: stan nadal pamięta wynik nieznany,
  // a gdy strona sesji się otwiera, tekst mówi też o wcześniejszej próbie.
  const answers = [
    ['brak dostępu', { access: { canEdit: false } }, 'Brak dostępu do tej czynności.'],
    ['brak pakietu', { packageState: 'missing' }, acSession.AC_PACKAGE_MISSING_TEXT],
    ...(creates ? [] : [['brak sesji', { find: json(200, null) }, later('Nie znaleziono sesji tej rekrutacji. Odśwież stronę.')]]),
    ...(pair ? [['arkusze niegotowe', { read: json(200, { ...sessionPayload(), finalists: [] }) },
      later('Uzgodnienie jest możliwe dopiero po oddaniu obu arkuszy przez asesorów tego etapu.')]] : []),
  ];
  for (const [label, reads, text] of answers) {
    test(`SC-016ao ${name}: po wyniku nieznanym „${label}” nie udaje chwilowego błędu, bez zapisu`, async () => {
      const { result, sent } = await run(a => act(a, { error: UNKNOWN, unknown: true }), undefined, reads);
      assert.deepEqual(result, { error: text, unknown: true });
      assert.deepEqual(sent, []);
    });
  }

  test(`SC-016ao ${name}: po wyniku nieznanym odmowa bazy przy ponowieniu mówi też o wcześniejszej próbie`, async () => {
    const { result, sent } = await run(a => act(a, { error: UNKNOWN, unknown: true }), () => rejected('42501', 403));
    assert.deepEqual(result, { error: later(RETRY_REFUSED), unknown: true });
    assert.equal(sent.length, 1);
  });
}

test('SC-016ao: błędnie wypełniony formularz po wyniku nieznanym mówi, co poprawić, i o wcześniejszej próbie, bez zapisu', async () => {
  const previous = { error: 'Nie wiemy, czy zapis się udał.', unknown: true };
  for (const [act, text, name] of [
    [a => a.addAcSessionStage(route, previous, form({})), 'Wybierz rodzaj etapu i ćwiczenie Assessment Center.', 'addAcSessionStage'],
    [a => a.addAcSessionFinalist(route, previous, form({})), 'Wybierz osobę z shortlisty.', 'addAcSessionFinalist'],
    [a => a.confirmAcReconciliation(route, ids.pair(0), previous, form({})), 'Wybierz: potwierdzam albo nie zgadzam się.', 'confirmAcReconciliation'],
  ]) {
    const { result, sent } = await run(act);
    assert.deepEqual(result, { error: `${text} ${EARLIER} ${CHECKS[name]}`, unknown: true });
    assert.deepEqual(sent, []);
  }
});
