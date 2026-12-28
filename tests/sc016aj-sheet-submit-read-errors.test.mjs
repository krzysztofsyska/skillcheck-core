// SC-016aj (issue #829): nieudany odczyt wersji zadania albo pary przy oddawaniu arkusza to zdanie z ponowieniem
// (wpisana treść zostaje), a nie „Odśwież stronę”; brak wersji albo inna para zostają przy dotychczasowym zdaniu.
// Akcja wykonywana naprawdę; dostęp, baza, bramki i next/cache są atrapami. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as acPairs from '../lib/assessment-center-pair.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as paidScreens from '../lib/paid-package-screens.ts';
import * as writeResult from '../lib/write-result.ts';

const FILE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/paired-assessor-actions.ts';
const UP = '../../../../../lib/';
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), definition: id('d'), pair: id('5'), other: id('3') };
const route = { companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application, definitionId: ids.definition };

const RAW = 'SYNTETYCZNY SUROWY BŁĄD';
const UNREAD = 'Nie zapisano arkusza. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const UNAVAILABLE = 'Arkusz jest niedostępny. Odśwież stronę.';
const LOCKED = 'Nie zmieniono arkusza. Mógł zostać już oddany albo dostęp został wstrzymany. Odśwież stronę, aby sprawdzić zapis.';
const UNCONFIRMED = 'Nie potwierdzono zapisu. Sprawdź dostęp i stan rekrutacji; wpisana treść pozostaje w formularzu.';

const definition = { kind: 'assessment_center', title: 'Rozmowa', instructions: 'Pomóż klientowi', expectedOutput: 'Rozwiązanie',
  durationMinutes: 20, criteria: [{ competency: 'Komunikacja', below: 'Przerywa', meets: 'Słucha', above: 'Podsumowuje' }] };
const entry = { rating: 'meets', evidence: 'Syntetyczna notatka testowa.', context: 'Rozmowa z klientem.' };
const VERSION = { data: { definition }, error: null };
const PAIR = { data: ids.pair, error: null };
const failure = (code, data = null) => ({ data, error: { ...(code === undefined ? {} : { code }), message: RAW, details: RAW, hint: RAW } });
const CODES = ['57014', 'PGRST003', '42501', 'PGRST202', '', undefined];

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

let context, calls, revalidated;
const { submitAssessmentCenterSheet } = load(FILE, {
  'next/cache': { revalidatePath: path => revalidated.push(path) },
  [UP + 'action-access']: { accessForSave: load => load, accessReadFailed: 'unused' },
  [UP + 'behavior-context']: { loadBehaviorContext: async () => context },
  [UP + 'assessment-center-pair']: acPairs,
  [UP + 'assessment-center-session']: acSession,
  [UP + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' },
  [UP + 'assessment-center-package']: { AC_PACKAGE_MISSING_TEXT: 'Brak pakietu testowy', loadAcPackageState: async () => 'active' },
  [UP + 'paid-package-screens']: paidScreens,
  [UP + 'write-result']: writeResult,
});

async function submit({ version = VERSION, pair = PAIR, saved = { data: null, error: null } } = {}) {
  calls = []; revalidated = [];
  const query = { select: () => query, eq: () => query, maybeSingle: async () => version };
  context = { canEdit: true, client: {
    from: () => query,
    rpc: async (name, args) => { calls.push({ name, args }); return name === 'ac_find_pair' ? pair : saved; },
  } };
  const form = new FormData();
  for (const [field, value] of Object.entries(entry)) form.append(field, value);
  return submitAssessmentCenterSheet(route, ids.pair, {}, form);
}

function expectRefusal(state, sentence) {
  assert.deepEqual(state, { error: sentence });
  assert.deepEqual(calls.map(call => call.name), ['ac_find_pair']);
  assert.deepEqual(revalidated, []);
  assert.ok(!JSON.stringify(state).includes(RAW));
}

for (const code of CODES) {
  test(`błąd odczytu wersji (kod ${JSON.stringify(code)}): zdanie z ponowieniem, bez zapisu`, async () => {
    for (const data of [null, VERSION.data]) expectRefusal(await submit({ version: failure(code, data) }), UNREAD);
  });
  test(`błąd ac_find_pair (kod ${JSON.stringify(code)}): zdanie z ponowieniem, bez zapisu`, async () => {
    for (const data of [null, ids.pair, ids.other]) expectRefusal(await submit({ pair: failure(code, data) }), UNREAD);
  });
  test(`błąd obu odczytów (kod ${JSON.stringify(code)}): zdanie z ponowieniem, bez zapisu`, async () => {
    expectRefusal(await submit({ version: failure(code), pair: failure(code) }), UNREAD);
    expectRefusal(await submit({ version: failure(code, VERSION.data), pair: failure(code, ids.pair) }), UNREAD);
  });
}

test('brak wersji zadania bez błędu: dotychczasowe zdanie', async () => {
  expectRefusal(await submit({ version: { data: null, error: null } }), UNAVAILABLE);
});

for (const data of [ids.other, null, '']) {
  test(`inna albo pusta para bez błędu (${JSON.stringify(data)}): dotychczasowe zdanie`, async () => {
    expectRefusal(await submit({ pair: { data, error: null } }), UNAVAILABLE);
  });
}

test('udane odczyty: jeden zapis z identyfikatorem pary i sprawdzonym arkuszem', async () => {
  assert.deepEqual(await submit(), { saved: true });
  const writes = calls.filter(call => call.name === 'ac_submit_sheet');
  assert.deepEqual(writes.map(call => call.args), [{ pair_id: ids.pair, sheet: [{ criterionIndex: 0, ...entry }] }]);
  assert.equal(revalidated.length, 1);
});

for (const [name, error, sentence] of [
  ['PT409', { code: 'PT409', message: RAW }, LOCKED],
  ['inna odmowa', { code: '42501', message: RAW }, UNCONFIRMED],
  ['poza shortlistą', { code: 'P0001', message: 'Finalist must be shortlisted' }, acSession.AC_NOT_SHORTLISTED_TEXT],
]) {
  test(`odpowiedź zapisu bez zmian: ${name}`, async () => {
    assert.deepEqual(await submit({ saved: { data: null, error } }), { error: sentence });
    assert.equal(calls.filter(call => call.name === 'ac_submit_sheet').length, 1);
    assert.deepEqual(revalidated, []);
  });
}
