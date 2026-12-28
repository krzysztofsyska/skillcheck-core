// ROADMAP R1 SC-014y (issue #960): profil metody stanowiska. Po zerwanym połączeniu, błędzie bez kodu albo 5xx
// zapis szkicu albo zatwierdzenia mógł przejść w bazie, więc nie wolno pisać „nie udało się”. Odmową jest tylko kod
// z bazy (klasy 22, 23, 42, 55, P0, 57014 i PT4xx: PT409 to konflikt szkicu). Zatwierdzenie bez odpowiedzi: szkic jest
// zapisany, a numer szkicu wraca do formularza. Prawdziwa akcja saveMethodProfile, prawdziwe companyAccess i accessForSave;
// atrapy tylko dla klienta bazy i next/cache. Zapis wysłany raz. Dane syntetyczne.
// SC-014z (issue #966): ponowienie po wyniku nieznanym, przy którym na chwilę nie da się odczytać firmy, uprawnień
// albo stanowiska, nadal mówi, że wyniku nie znamy, zamiast „nie zapisano”, i nie wysyła zapisu.
// SC-014ab (issue #988): pamięć nieznanego wyniku (szkicu albo zatwierdzenia) i numer szkicu przechodzą przez każdy
// kolejny nieudany wynik, aż do potwierdzonego zapisu.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as method from '../lib/method-profile.ts';
import * as writeResult from '../lib/write-result.ts';

const RAW = 'synthetic raw database message';
const DRAFT_UNKNOWN = 'Nie wiemy, czy szkic został zapisany. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.';
const APPROVAL_UNKNOWN = 'Szkic został zapisany, ale nie wiemy, czy profil został zatwierdzony. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.';
const DRAFT_FAILED = 'Nie udało się zapisać profilu metody. Twoje odpowiedzi pozostały w formularzu.';
const INVALID = 'Sprawdź pola formularza: któreś jest za długie albo ma niepoprawną treść.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const ARCHIVED = 'Stanowisko jest zarchiwizowane, więc profilu metody nie można już zmieniać.';
const CONFLICT = 'Szkic zmienił się w innym oknie. Odśwież stronę; Twoje odpowiedzi pozostały w formularzu.';
const INCOMPLETE = 'Nie można zatwierdzić: Dla każdej kompetencji podaj co najmniej jedno kryterium.';

const companyId = '10000000-0000-4000-8000-000000000001', positionId = '10000000-0000-4000-8000-000000000002';
const approvedId = '10000000-0000-4000-8000-000000000003';
const path = `/dashboard/${companyId}/positions/${positionId}/metoda`;
const requireNext = createRequire(import.meta.url);
const navigation = requireNext('next/navigation');

// Odpowiedzi bazy na zapis (data + error tak, jak zwraca klient Supabase). Bez kodu albo z pustym kodem = brak odpowiedzi.
const dropped = { data: null, error: { message: RAW } };
const emptyCode = { data: null, error: { code: '', message: RAW, details: RAW, hint: null } };
const unavailable = { data: null, error: { message: RAW, details: null, hint: null } };
const connection = { data: null, error: { code: '08006', message: RAW, details: RAW, hint: null } };
const noNumber = { data: null, error: null };
const notNumber = { data: 'nie liczba', error: null };
const noUuid = { data: '', error: null };
const unknownReplies = {
  'zerwane połączenie (bez kodu)': dropped,
  'pusty kod': emptyCode,
  '503 bez kodu': unavailable,
  'kod połączenia 08006 (spoza klas odrzucenia)': connection,
};
const rejections = {
  '22023 method_profile_invalid': { data: null, error: { code: '22023', message: 'method_profile_invalid', details: RAW, hint: null } },
  '42501 method_forbidden': { data: null, error: { code: '42501', message: 'method_forbidden', details: RAW, hint: null } },
  '55000 method_position_archived': { data: null, error: { code: '55000', message: 'method_position_archived', details: RAW, hint: null } },
  'PT409 method_draft_changed': { data: null, error: { code: 'PT409', message: 'method_draft_changed', details: RAW, hint: null } },
  '57014 (przekroczony czas)': { data: null, error: { code: '57014', message: RAW, details: RAW, hint: null } },
  'P0001 z surowym komunikatem': { data: null, error: { code: 'P0001', message: RAW, details: RAW, hint: null } },
};
const rejectionTexts = {
  '22023 method_profile_invalid': INVALID, '42501 method_forbidden': READ_ONLY, '55000 method_position_archived': ARCHIVED,
  'PT409 method_draft_changed': CONFLICT, '57014 (przekroczony czas)': DRAFT_FAILED, 'P0001 z surowym komunikatem': DRAFT_FAILED,
};
const approvalRejections = {
  ...rejections,
  '22023 method_profile_incomplete:matrix.criteria': { data: null, error: { code: '22023', message: 'method_profile_incomplete:matrix.criteria', details: RAW, hint: null } },
};
const approvalRejectionTexts = { ...rejectionTexts, '22023 method_profile_incomplete:matrix.criteria': INCOMPLETE };
const saveOk = { data: 3, error: null };
const approveOk = { data: approvedId, error: null };

const complete = method.proposeMethodProfile({ title: 'Specjalista', description: 'Cel', tasks: [], kpis: ['Wynik'],
  autonomy_level: 3, required_competencies: ['Planowanie'] }, 'specialist').content;

function formFor(intent) {
  const form = new FormData();
  for (const name of ['goal', 'expectedOutcome', 'constraints', 'responsibilityLevel']) form.set(name, complete[name]);
  form.set('rows', String(complete.matrix.length)); form.set('expectedRevision', '2'); form.set('intent', intent);
  complete.matrix.forEach((item, index) => {
    for (const name of ['competency', 'evidence', 'method', 'justification', 'limits']) form.set(`matrix.${index}.${name}`, item[name]);
    form.set(`matrix.${index}.criteria`, item.criteria.join('\n'));
  });
  return form;
}

const rows = {
  companies: { id: companyId, owner_id: 'owner' },
  company_members: { role: 'recruiter' },
  positions: { required_competencies: ['Planowanie'] },
};

// Prawdziwa akcja z atrapą klienta: `draft` i `approval` to odpowiedzi RPC, `state` to poprzedni wynik formularza,
// `reads` nadpisuje wynik odczytu tabeli. Zapisuje wszystkie wysłane wywołania.
async function perform(intent, { draft = saveOk, approval = approveOk, state = {}, reads = {}, fields = {}, position = positionId } = {}) {
  const calls = [], revalidated = [], payloads = [];
  const form = formFor(intent);
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: 'user' } } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; }, maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name, args) {
      calls.push(name);
      payloads.push(args);
      return structuredClone(name === 'method_profile_save_draft' ? draft : approval);
    },
  };
  const next = { 'next/cache': { revalidatePath: target => revalidated.push(target) }, 'next/navigation': navigation };
  const { saveMethodProfile } = load('app/dashboard/[companyId]/positions/[positionId]/metoda/actions.ts', { ...next,
    '../../../../../../lib/action-access': load('lib/action-access.ts', next),
    '../../../../../../lib/company-access': load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } }),
    '../../../../../../lib/method-profile': method,
    '../../../../../../lib/write-result': writeResult });
  const run = { calls, revalidated, payloads };
  const log = console.error;
  console.error = () => {};
  try { run.result = await saveMethodProfile(companyId, position, state, form); }
  catch (error) { run.thrown = error; }
  finally { console.error = log; }
  return run;
}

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

const assertNoRaw = run => assert.ok(!JSON.stringify(run.result ?? {}).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');

// --- zapis szkicu (intent=save) ----------------------------------------------

for (const [name, reply] of Object.entries(unknownReplies)) {
  test(`szkic, ${name}: wynik nieznany, zapis wysłany raz, zatwierdzenie nie idzie`, async () => {
    const run = await perform('save', { draft: reply });
    assert.deepEqual(run.result, { error: DRAFT_UNKNOWN, unknown: 'draft' });
    assertNoRaw(run);
    assert.deepEqual(run.calls, ['method_profile_save_draft']);
    assert.deepEqual(run.revalidated, []);
  });
}
for (const [name, reply] of [['brak liczby w wyniku', noNumber], ['nieliczbowy wynik', notNumber]]) {
  test(`szkic, ${name} bez błędu: wynik nieznany, nie odmowa`, async () => {
    const run = await perform('save', { draft: reply });
    assert.deepEqual(run.result, { error: DRAFT_UNKNOWN, unknown: 'draft' });
    assert.deepEqual(run.calls, ['method_profile_save_draft']);
    assert.deepEqual(run.revalidated, []);
  });
}
for (const [name, reply] of Object.entries(rejections)) {
  test(`szkic, odmowa ${name}: dotychczasowy tekst, zapis wysłany raz`, async () => {
    const run = await perform('save', { draft: reply });
    assert.deepEqual(run.result, { error: rejectionTexts[name] });
    assertNoRaw(run);
    assert.deepEqual(run.calls, ['method_profile_save_draft']);
    assert.deepEqual(run.revalidated, []);
  });
}
test('szkic: sukces zachowuje dotychczasowy wynik', async () => {
  const run = await perform('save');
  assert.deepEqual(run.result, { saved: true, revision: 3 });
  assert.deepEqual(run.calls, ['method_profile_save_draft']);
  assert.deepEqual(run.revalidated, [path]);
});

// --- zatwierdzenie (intent=approve) -----------------------------------------

for (const [name, reply] of Object.entries(unknownReplies)) {
  test(`zatwierdzenie, szkic ${name}: wynik nieznany dla szkicu, zatwierdzenie nie idzie`, async () => {
    const run = await perform('approve', { draft: reply });
    assert.deepEqual(run.result, { error: DRAFT_UNKNOWN, unknown: 'draft' });
    assertNoRaw(run);
    assert.deepEqual(run.calls, ['method_profile_save_draft']);
    assert.deepEqual(run.revalidated, []);
  });
}
for (const [name, reply] of Object.entries(rejections)) {
  test(`zatwierdzenie, szkic odmówiony ${name}: dotychczasowy tekst, zatwierdzenie nie idzie`, async () => {
    const run = await perform('approve', { draft: reply });
    assert.deepEqual(run.result, { error: rejectionTexts[name] });
    assertNoRaw(run);
    assert.deepEqual(run.calls, ['method_profile_save_draft']);
  });
}
for (const [name, reply] of Object.entries(unknownReplies)) {
  test(`zatwierdzenie, ${name}: szkic zapisany, zatwierdzenie nieznane, numer szkicu wraca`, async () => {
    const run = await perform('approve', { approval: reply });
    assert.deepEqual(run.result, { error: APPROVAL_UNKNOWN, revision: 3, unknown: 'approval' });
    assertNoRaw(run);
    assert.deepEqual(run.calls, ['method_profile_save_draft', 'method_profile_approve']);
    assert.deepEqual(run.revalidated, []);
  });
}
for (const [name, reply] of [['brak identyfikatora w wyniku', noUuid], ['brak danych bez błędu', noNumber]]) {
  test(`zatwierdzenie, ${name}: nie odmowa, szkic zapisany, numer szkicu wraca`, async () => {
    const run = await perform('approve', { approval: reply });
    assert.deepEqual(run.result, { error: APPROVAL_UNKNOWN, revision: 3, unknown: 'approval' });
    assert.deepEqual(run.calls, ['method_profile_save_draft', 'method_profile_approve']);
    assert.deepEqual(run.revalidated, []);
  });
}
for (const [name, reply] of Object.entries(approvalRejections)) {
  test(`zatwierdzenie, odmowa ${name}: dotychczasowy tekst, szkic zapisany, numer wraca`, async () => {
    const run = await perform('approve', { approval: reply });
    assert.deepEqual(run.result, { error: approvalRejectionTexts[name], revision: 3 });
    assertNoRaw(run);
    assert.deepEqual(run.calls, ['method_profile_save_draft', 'method_profile_approve']);
    assert.deepEqual(run.revalidated, []);
  });
}
test('zatwierdzenie: sukces nadal przekierowuje', async () => {
  const run = await perform('approve');
  assert.ok(String(run.thrown?.digest).includes(`;${path}?zapisano=zatwierdzono;`), String(run.thrown?.digest));
  assert.deepEqual(run.calls, ['method_profile_save_draft', 'method_profile_approve']);
  assert.deepEqual(run.revalidated, [path]);
});

// --- SC-014z (#966): ponowienie po wyniku nieznanym, gdy odczyt przed zapisem na chwilę się nie udaje -------

const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const POSITION_FAILED = 'Nie udało się wczytać stanowiska. Twoje odpowiedzi pozostały w formularzu.';
const momentary = { data: null, error: { code: '57014', message: RAW } };
const noCode = { data: null, error: { message: RAW } };
const EARLIER = {
  draft: 'Wcześniejsza próba mogła zapisać szkic. Skopiuj odpowiedzi, odśwież stronę i sprawdź zapisany szkic.',
  approval: 'Wcześniejsza próba zapisała szkic i mogła też zatwierdzić profil. Skopiuj odpowiedzi, odśwież stronę i sprawdź obowiązującą wersję.',
  both: 'Wcześniejsze próby mogły zapisać szkic i zatwierdzić profil. Skopiuj odpowiedzi, odśwież stronę i sprawdź szkic oraz obowiązującą wersję.',
};
const unknownStates = { 'nieznany szkic': { error: DRAFT_UNKNOWN, unknown: 'draft' }, 'nieznane zatwierdzenie': { error: APPROVAL_UNKNOWN, revision: 3, unknown: 'approval' } };
const otherStates = { 'pusty stan': {}, 'po innym błędzie': { error: CONFLICT }, 'po zapisie': { saved: true, revision: 3 } };
const failingReads = [
  ...['save', 'approve'].flatMap(intent => ['companies', 'company_members'].map(table => [intent, table, momentary, ACCESS_FAILED])),
  ['approve', 'positions', momentary, POSITION_FAILED],
  ['approve', 'positions', noCode, POSITION_FAILED],
];

for (const [intent, table, reply, today] of failingReads) {
  const label = `${intent}, błąd odczytu ${table}${reply.error.code ? '' : ' bez kodu'}`;
  for (const [name, state] of Object.entries(unknownStates)) {
    test(`${label}, ${name}: ponowienie i kolejne mówią to samo, bez zapisu`, async () => {
      let previous = state;
      for (let attempt = 0; attempt < 2; attempt++) {
        const run = await perform(intent, { state: previous, reads: { [table]: reply } });
        assert.deepEqual(run.result, state);
        assertNoRaw(run);
        assert.deepEqual(run.calls, []);
        assert.deepEqual(run.revalidated, []);
        previous = run.result;
      }
    });
  }
  for (const [name, state] of Object.entries(otherStates)) {
    test(`${label}, ${name}: dotychczasowy tekst, bez zapisu`, async () => {
      const run = await perform(intent, { state, reads: { [table]: reply } });
      assert.deepEqual(run.result, { error: today });
      assert.deepEqual(run.calls, []);
    });
  }
}

for (const [name, reply] of [['brak wiersza', { data: null, error: null }], ['22P02', { data: null, error: { code: '22P02', message: RAW } }]]) {
  test(`approve, stanowisko: ${name} to nie chwilowy błąd, także po wyniku nieznanym`, async () => {
    const run = await perform('approve', { state: unknownStates['nieznany szkic'], reads: { positions: reply } });
    assert.deepEqual(run.result, { error: `${POSITION_FAILED} ${EARLIER.draft}`, unknown: 'draft' });
    assert.deepEqual(run.calls, []);
  });
}

// --- SC-014ab (#988): pamięć nieznanego wyniku przez kolejne nieudane próby ---------------------------------

const BOTH_UNKNOWN = 'Nie wiemy, czy szkic został zapisany ani czy wcześniejsza próba zatwierdziła profil. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.';
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const APPROVAL_REFUSED = 'Nowy szkic został zapisany, ale ta próba zatwierdzenia została odrzucona.';
const CONFLICT_AGAIN = 'Profil metody zmienił się po wczytaniu tego formularza: przez Twoją wcześniejszą próbę albo w innym oknie.';
const TOO_LONG = 'x'.repeat(method.METHOD_LIMITS.profileText + 1);
const viewer = { company_members: { data: { role: 'viewer' }, error: null } };
const remembered = {
  draft: { error: DRAFT_UNKNOWN, unknown: 'draft' },
  approval: { error: APPROVAL_UNKNOWN, revision: 3, unknown: 'approval' },
  both: { error: BOTH_UNKNOWN, revision: 3, unknown: 'both' },
};
const again = (texts, general) => Object.fromEntries(Object.entries(texts)
  .map(([name, text]) => [name, text === CONFLICT ? CONFLICT_AGAIN : text === DRAFT_FAILED ? general : text]));

for (const [kind, state] of Object.entries(remembered)) {
  const { error: base, ...kept } = state;
  for (const [name, reply] of Object.entries(rejections)) for (const intent of ['save', 'approve']) {
    test(`po nieznanym (${kind}), ${intent}, szkic odmówiony ${name}: mówi o wcześniejszej próbie i pamięta`, async () => {
      const run = await perform(intent, { state, draft: reply });
      assert.deepEqual(run.result, { error: `${again(rejectionTexts, RETRY_REFUSED)[name]} ${EARLIER[kind]}`, ...kept });
      assertNoRaw(run);
      assert.deepEqual(run.calls, ['method_profile_save_draft']);
      assert.deepEqual(run.revalidated, []);
    });
  }
  test(`po nieznanym (${kind}): błędy pól mówią o wcześniejszej próbie, bez zapisu`, async () => {
    const plain = await perform('save', { fields: { goal: TOO_LONG } });
    assert.deepEqual(Object.keys(plain.result), ['error']);
    const long = await perform('save', { state, fields: { goal: TOO_LONG } });
    assert.deepEqual(long.result, { error: `${plain.result.error} ${EARLIER[kind]}`, ...kept });
    const missing = await perform('approve', { state, fields: { goal: '' } });
    assert.deepEqual(missing.result, { error: `Nie można jeszcze zatwierdzić. Uzupełnij cel stanowiska. ${EARLIER[kind]}`, ...kept });
    assert.deepEqual([...long.calls, ...missing.calls], []);
  });
  test(`po nieznanym (${kind}): zły numer szkicu albo stanowisko wraca do tekstu o nieznanym wyniku, bez zapisu`, async () => {
    for (const options of [{ fields: { expectedRevision: 'x' } }, { position: 'zly' }]) {
      const run = await perform('save', { state, ...options });
      assert.deepEqual(run.result, { error: base, ...kept });
      assert.deepEqual(run.calls, []);
    }
  });
  test(`po nieznanym (${kind}): brak uprawnień to sama odmowa, ale pamięć zostaje`, async () => {
    const run = await perform('save', { state, reads: viewer });
    assert.deepEqual(run.result, { error: READ_ONLY, ...kept });
    assert.deepEqual(run.calls, []);
  });
  test(`po nieznanym (${kind}): pamięć przechodzi przez błąd pola, brak uprawnień, odmowę i chwilowy błąd odczytu`, async () => {
    let previous = state;
    for (const options of [{ fields: { goal: TOO_LONG } }, { reads: viewer }, { draft: rejections['57014 (przekroczony czas)'] }]) {
      previous = (await perform('save', { state: previous, ...options })).result;
      assert.deepEqual({ ...previous, error: '' }, { ...kept, error: '' });
    }
    const run = await perform('save', { state: previous, reads: { companies: momentary } });
    assert.deepEqual(run.result, state);
  });
  test(`po nieznanym (${kind}): potwierdzony zapis szkicu kończy pamięć`, async () => {
    const run = await perform('save', { state });
    assert.deepEqual(run.result, { saved: true, revision: 3 });
  });
  test(`po nieznanym (${kind}): szkic znów bez odpowiedzi`, async () => {
    const run = await perform('approve', { state, draft: dropped });
    assert.deepEqual(run.result, remembered[kind === 'draft' ? 'draft' : 'both']);
    assert.deepEqual(run.calls, ['method_profile_save_draft']);
  });
  test(`po nieznanym (${kind}): szkic zapisany, zatwierdzenie bez odpowiedzi, wraca nowy numer`, async () => {
    const run = await perform('approve', { state, draft: { data: 5, error: null }, approval: dropped });
    assert.deepEqual(run.result, { error: APPROVAL_UNKNOWN, revision: 5, unknown: 'approval' });
  });
  for (const [name, reply] of Object.entries(approvalRejections)) {
    test(`po nieznanym (${kind}): szkic zapisany, zatwierdzenie odmówione ${name}, wraca nowy numer`, async () => {
      const run = await perform('approve', { state, draft: { data: 5, error: null }, approval: reply });
      // Szkic jest już potwierdzony, więc nieznane może być tylko wcześniejsze zatwierdzenie.
      assert.deepEqual(run.result, kind === 'draft' ? { error: approvalRejectionTexts[name], revision: 5 }
        : { error: `${again(approvalRejectionTexts, APPROVAL_REFUSED)[name]} ${EARLIER.approval}`, revision: 5, unknown: 'approval' });
      assertNoRaw(run);
      assert.deepEqual(run.calls, ['method_profile_save_draft', 'method_profile_approve']);
    });
  }
}

test('pamięć nieznanego wyniku nie zmienia tego, co idzie do bazy', async () => {
  const first = await perform('approve'), retry = await perform('approve', { state: remembered.approval });
  assert.equal(first.payloads.length, 2);
  assert.deepEqual(retry.payloads, first.payloads);
});
