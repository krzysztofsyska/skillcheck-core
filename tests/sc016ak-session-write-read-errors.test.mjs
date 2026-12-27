// R3 SC-016ak (issue #830): gdy ac_session_find zwróci błąd, żaden zapis w istniejącej sesji nie twierdzi,
// że sesji nie ma; mówi o chwilowym błędzie i niczego nie zapisuje. Plik akcji uruchamiany naprawdę; atrapy
// tylko dla next/cache, kontekstu ćwiczeń i bramek podglądu oraz pakietu. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as paidPackage from '../lib/paid-package-screens.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as writeResult from '../lib/write-result.ts';
import * as template from '../lib/assessment-center-session-template.ts';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const route = { companyId, recruitmentId: ids.recruitment };
const PATH = `/dashboard/${companyId}/recruitments/${ids.recruitment}/assessment-center`;
const FAILED = 'Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
const NOT_FOUND = 'Nie znaleziono sesji tej rekrutacji. Odśwież stronę.';
const DB_ERROR = 'synthetic raw database error';

const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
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

/** `find`: odpowiedź ac_session_find; `writeError`: błąd każdej funkcji zapisu. */
function setup({ find = { data: ids.session, error: null }, writeError = null } = {}) {
  const calls = [], revalidated = [];
  const client = {
    async rpc(name, args) {
      calls.push({ name, args });
      if (name === 'ac_session_find') return find;
      if (name === 'ac_session_read') return { data: sessionPayload(), error: null };
      return writeError ? { data: null, error: writeError } : { data: null, error: null };
    },
  };
  const UP = '../../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [UP + 'action-access']: { accessForSave: load => load, accessReadFailed: 'unused' },
    [UP + 'exercise-context']: { exerciseContext: async () => ({ client, canEdit: true, company: { id: companyId, owner_id: ids.owner }, user: { id: ids.owner }, position: {} }) },
    [UP + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' },
    [UP + 'assessment-center-package']: { loadAcPackageState: async () => 'active' },
    [UP + 'paid-package-screens']: paidPackage,
    [UP + 'assessment-center-session']: acSession,
    [UP + 'assessment-center-session-template']: template,
    [UP + 'method-binding']: { bindMethodToDefinitions: async () => {} },
    [UP + 'write-result']: writeResult,
  });
  return { actions, calls, revalidated };
}

const form = fields => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) for (const item of [value].flat()) data.append(name, item);
  return data;
};
const criteria = sessionPayload().stages[0].definition.criteria.length;
const reconciliation = { outcome: Array(criteria).fill('discrepancy'), rating: Array(criteria).fill(''), note: Array(criteria).fill('Syntetyczne uzasadnienie.') };

// [nazwa, wywołanie, funkcja zapisu]
const writes = [
  ['addAcSessionStage', a => a.addAcSessionStage(route, {}, form({ kind: acSession.acStageTypes[0][0], revision: ids.definition(0), title: 'Etap' })), 'ac_session_add_stage'],
  ['removeLastAcSessionStage', a => a.removeLastAcSessionStage(route, {}, form({})), 'ac_session_remove_last_stage'],
  ['addAcSessionFinalist', a => a.addAcSessionFinalist(route, {}, form({ application: ids.applicationA })), 'ac_session_add_finalist'],
  ['removeAcSessionFinalist', a => a.removeAcSessionFinalist(route, ids.applicationA, {}, form({})), 'ac_session_remove_finalist'],
  ['setAcSessionStatus open', a => a.setAcSessionStatus(route, 'open', {}, form({})), 'ac_session_set_status'],
  ['setAcSessionStatus closed', a => a.setAcSessionStatus(route, 'closed', {}, form({})), 'ac_session_set_status'],
  ['assignAcSessionPair', a => a.assignAcSessionPair(route, ids.stage(0), ids.applicationA, {}, form({ first: ids.owner, second: ids.recruiter })), 'ac_session_assign_pair'],
  ['recordAcSessionEntry', a => a.recordAcSessionEntry(route, ids.applicationA, ids.stage(0), 'first_attempt', {}, form({ work: 'Syntetyczna praca.' })), 'ac_session_record_entry'],
  ['recordAcReconciliation', a => a.recordAcReconciliation(route, ids.pair(0), {}, form(reconciliation)), 'ac_record_reconciliation'],
  ['confirmAcReconciliation', a => a.confirmAcReconciliation(route, ids.pair(0), {}, form({ verdict: 'confirmed' })), 'ac_confirm_reconciliation'],
];

async function assertNoWrite(call, options, message) {
  const { actions, calls, revalidated } = setup(options);
  const result = await call(actions);
  assert.deepEqual(result, { error: message });
  assert.deepEqual(calls.map(c => c.name), ['ac_session_find']);
  assert.deepEqual(revalidated, []);
  assert.ok(!JSON.stringify(result).includes(DB_ERROR), 'surowy błąd bazy');
}

for (const [name, call, write] of writes) {
  test(`${name}: błąd ac_session_find to chwilowy błąd, bez zapisu`, async () => {
    for (const code of ['57014', 'PGRST003', '42501', 'PGRST202', '', undefined]) {
      for (const data of [null, ids.session]) {
        await assertNoWrite(call, { find: { data, error: { code, message: DB_ERROR } } }, FAILED);
      }
    }
  });
  test(`${name}: pusta odpowiedź bez błędu to brak sesji, jak dotąd`, () =>
    assertNoWrite(call, { find: { data: null, error: null } }, NOT_FOUND));
  test(`${name}: udany zapis w znalezionej sesji`, async () => {
    const { actions, calls, revalidated } = setup();
    assert.deepEqual(await call(actions), { saved: true });
    const written = calls.at(-1);
    assert.equal(written.name, write);
    if (written.args.session !== undefined) assert.equal(written.args.session, ids.session);
    else assert.equal(written.args.pair_id, ids.pair(0));
    assert.deepEqual(revalidated, [PATH]);
  });
  test(`${name}: odmowa zapisu przez bazę (PT409) mówi jak dotąd`, async () => {
    const { actions, revalidated } = setup({ writeError: { code: 'PT409', message: DB_ERROR } });
    assert.deepEqual(await call(actions), { error: 'Stan sesji zmienił się albo zapis już istnieje. Odśwież stronę i sprawdź, co zostało zapisane.' });
    assert.deepEqual(revalidated, []);
  });
}
