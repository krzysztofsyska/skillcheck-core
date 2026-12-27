// R3 SC-016aa (issue #769): „Dodaj finalistę z shortlisty” proponuje tylko osoby, które baza przyjmie.
// ac_session_add_finalist woła private.ac_lock_application, a ta odmawia przy zgłoszeniu innym niż new / in_progress.
// Strona renderowana naprawdę; atrapy tylko dla sesji (companyAccess), bazy, akcji i konfiguracji podglądu.
// Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as paidPackage from '../lib/paid-package-screens.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as acSessionExport from '../lib/assessment-center-session-export.ts';
import * as exerciseDefinition from '../lib/exercise-definition.ts';
import * as exerciseIdentity from '../lib/exercise-context-identity.ts';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const pageDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/';

const people = [
  [ids.applicationA, '90000000-0000-4000-8000-0000000000e1', 'Anna', 'Syntetyczna'],
  [ids.applicationB, '90000000-0000-4000-8000-0000000000e2', 'Beata', 'Testowa'],
  ['90000000-0000-4000-8000-0000000000f3', '90000000-0000-4000-8000-0000000000e3', 'Celina', 'Fikcyjna'],
  ['90000000-0000-4000-8000-0000000000f4', '90000000-0000-4000-8000-0000000000e4', 'Daria', 'Przykładowa'],
  ['90000000-0000-4000-8000-0000000000f5', '90000000-0000-4000-8000-0000000000e5', 'Ewa', 'Zmyślona'],
];
const [celina, daria, ewa] = people.slice(2).map(([id]) => id);
const finalistIds = [ids.applicationA, ids.applicationB];
const ADD = '<legend>Dodaj finalistę z shortlisty</legend>';
const NOBODY = 'Na shortliście nie ma kolejnych osób do dodania.';
const FINISHED = 'Zgłoszenie zakończone lub wycofane';
const reason = names => `<p>${FINISHED}, więc nie można dodać do sesji: ${names}.</p>`;
const STATUS_UNKNOWN = '<p role="alert">Nie udało się sprawdzić statusu zgłoszeń. Odśwież stronę.</p>';

const root = fileURLToPath(new URL('../', import.meta.url));

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

const action = async () => ({});
const actions = {
  addAcSessionFinalist: action, addAcSessionStage: action, assignAcSessionPair: action, confirmAcReconciliation: action,
  createAcSession: action, createAcSessionFromTemplate: action, recordAcReconciliation: action, recordAcSessionEntry: action,
  removeAcSessionFinalist: action, removeLastAcSessionStage: action, setAcSessionStatus: action,
};
const forms = load(pageDir + 'forms.tsx', { './actions': {} });

/** Minimalny klient: tabele z filtrami eq/in/is, zapis zapytań o zgłoszenia, RPC sesji; bez prawdziwej bazy. */
function fakeClient({ state, recruitment, role, statuses, listed, failStatusOf }) {
  const user = role === 'owner' ? { id: ids.owner } : { id: ids.recruiter };
  const data = {
    company_members: [{ company_id: companyId, user_id: ids.recruiter, role: 'recruiter', created_at: '2026-11-01T00:00:00+00:00' }],
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: recruitment }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    applications: people.map(([id, candidate_id]) => ({ id, company_id: companyId, recruitment_id: ids.recruitment, candidate_id, status: statuses[id] ?? 'new' })),
    candidates: people.map(([, id, first_name, last_name]) => ({ id, company_id: companyId, first_name, last_name })),
    recruitment_shortlist_entries: listed.map(application_id => ({ company_id: companyId, recruitment_id: ids.recruitment, application_id, removed_at: null })),
    latest_exercise_definitions: [],
  };
  const statusReads = [];
  const query = table => {
    const filters = {}, tests = [];
    let isStatusRead = false;
    const result = () => {
      if (isStatusRead) { statusReads.push(filters); if (filters.id.some(id => failStatusOf.includes(id))) return { data: null, error: { code: 'XX000', message: 'read failed' } }; }
      return { data: (data[table] ?? []).filter(row => tests.every(check => check(row))), error: null };
    };
    const builder = {
      select: columns => { isStatusRead = table === 'applications' && columns.split(',').includes('status'); return builder; },
      order: () => builder, limit: () => builder,
      gt: (column, value) => { tests.push(row => row[column] > value); return builder; },
      eq: (column, value) => { filters[column] = value; tests.push(row => row[column] === value); return builder; },
      in: (column, values) => { filters[column] = values; tests.push(row => values.includes(row[column])); return builder; },
      is: (column, value) => { tests.push(row => (row[column] ?? null) === value); return builder; },
      maybeSingle: async () => { const { data: rows, error } = result(); return { data: rows?.[0] ?? null, error }; },
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return builder;
  };
  return {
    from: query, user, statusReads,
    async rpc(name) {
      if (name === 'ac_session_find') return { data: ids.session, error: null };
      if (name === 'ac_session_read') return { data: sessionPayload({ status: state }), error: null };
      if (name === 'ac_assessor_display_names') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      throw new Error(`unexpected rpc ${name}`);
    },
  };
}

/** Prawdziwe exerciseContext (reguła editable), z atrapą sesji logowania i firmy. */
function exerciseContextFor(client, role) {
  const company = { id: companyId, owner_id: ids.owner };
  const canEdit = company.owner_id === client.user.id || role === 'recruiter';
  const companyAccess = async () => ({ client, company, user: client.user, canEdit });
  const navigation = { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } };
  return load('lib/exercise-context.ts', { 'next/navigation': navigation, './company-access': { companyAccess },
    './exercise-context-identity': exerciseIdentity });
}

async function render({ role = 'owner', state = 'open', recruitment = 'open', statuses = {}, listed = people.map(([id]) => id), failStatusOf = [] } = {}) {
  const client = fakeClient({ state, recruitment, role, statuses, listed, failStatusOf });
  const exerciseContext = exerciseContextFor(client, role);
  const mod = load(pageDir + 'page.tsx', {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    '../../../../../../lib/exercise-context': exerciseContext,
    '../../../../../../lib/polish-date-time': polishDateTime,
    '../../../../../../lib/assessment-center-preview': { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' },
    '../../../../../../lib/paid-package-screens': paidPackage,
    '../../../../../../lib/assessment-center-package': { AC_PACKAGE_MISSING_TEXT: acSession.AC_PACKAGE_MISSING_TEXT, loadAcPackageState: async () => 'active' },
    '../../../../../../lib/exercise-definition': exerciseDefinition,
    '../../../../../../lib/assessment-center-session': acSession,
    '../../../../../../lib/assessment-center-session-export': acSessionExport,
    '../../../../../../lib/screening-closed': screeningClosed,
    './actions': actions,
    './forms': forms,
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId, recruitmentId: ids.recruitment }),
    searchParams: Promise.resolve({}),
  });
  const html = renderToStaticMarkup(element).replace(/<!-- -->/g, '');
  const select = html.match(/<select name="application">(.*?)<\/select>/s)?.[1] ?? '';
  const options = Array.from(select.matchAll(/<option value="([^"]+)"/g), match => match[1]);
  return { html, options, articles: html.match(/<article>.*?<\/article>/gs) ?? [], statusReads: client.statusReads };
}

const count = (html, text) => html.split(text).length - 1;

for (const state of ['draft', 'open']) {
  test(`${state}: trwające zgłoszenia są na liście, bez dodatkowego zdania (kontrola)`, async () => {
    const { html, options } = await render({ state, statuses: { [daria]: 'in_progress' } });
    assert.deepEqual(options, [celina, daria, ewa]);
    assert.ok(!html.includes(FINISHED) && !html.includes(NOBODY) && !html.includes(STATUS_UNKNOWN));
  });

  for (const status of ['rejected', 'hired', 'withdrawn']) {
    test(`${state}, zgłoszenie ${status}: osoby nie ma na liście, jedno zdanie podaje ją i powód`, async () => {
      const before = await render({ state });
      const { html, options, articles } = await render({ state, statuses: { [celina]: status } });
      assert.deepEqual(options, [daria, ewa]);
      assert.equal(count(html, ADD), 1);
      assert.equal(count(html, reason('Celina Fikcyjna')), 1);
      assert.equal(count(html, FINISHED), 1);
      assert.equal(articles.length, 2);
      assert.deepEqual(articles, before.articles, 'obecni finaliści bez zmian');
    });
  }

  test(`${state}, zostały tylko zakończone zgłoszenia: powód zamiast „nie ma kolejnych osób”`, async () => {
    const { html, options } = await render({ state, statuses: { [celina]: 'rejected', [daria]: 'hired', [ewa]: 'withdrawn' } });
    assert.deepEqual(options, []);
    assert.ok(!html.includes(ADD) && !html.includes(NOBODY));
    assert.equal(count(html, reason('Celina Fikcyjna, Daria Przykładowa, Ewa Zmyślona')), 1);
  });

  test(`${state}, na shortliście są tylko obecni finaliści: komunikat jak dotąd, bez dodatkowego odczytu`, async () => {
    const { html, statusReads } = await render({ state, listed: finalistIds });
    assert.equal(count(html, NOBODY), 1);
    assert.ok(!html.includes(FINISHED) && !html.includes(ADD));
    assert.deepEqual(statusReads.map(read => read.id), [finalistIds]);
  });

  for (const [name, failStatusOf] of [['osób do dodania', [celina]], ['wszystkich', [celina, ids.applicationA]]]) {
    test(`${state}, nieudany odczyt statusu ${name}: jeden komunikat, nikt nie jest nazwany zakończonym`, async () => {
      const { html, options } = await render({ state, statuses: { [celina]: 'rejected' }, failStatusOf });
      assert.deepEqual(options, [celina, daria, ewa]);
      assert.equal(count(html, STATUS_UNKNOWN), 1);
      assert.ok(!html.includes(FINISHED));
    });
  }
}

test('status osób do dodania czytany raz, tylko z tej firmy i rekrutacji', async () => {
  const { statusReads } = await render();
  assert.deepEqual(statusReads.filter(read => read.id.includes(celina)),
    [{ company_id: companyId, recruitment_id: ids.recruitment, id: [celina, daria, ewa] }]);
});

for (const [name, options] of [['rekruter', { role: 'recruiter' }], ['sesja zamknięta', { state: 'closed' }], ['rekrutacja zamknięta', { recruitment: 'closed' }]]) {
  test(`${name}: nie ma formularza dodania, więc nie ma też zdania ani odczytu`, async () => {
    const { html, statusReads } = await render({ ...options, statuses: { [celina]: 'rejected' } });
    assert.ok(!html.includes(ADD) && !html.includes(FINISHED) && !html.includes(NOBODY));
    assert.ok(statusReads.every(read => !read.id.includes(celina)));
  });
}
