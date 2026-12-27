// R3 SC-016ae (issue #799): lista ćwiczeń przy dodawaniu etapu w szkicu sesji Assessment Center.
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
import { hrbpCaseTemplate } from '../lib/assessment-center-session-template.ts';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const foreignCompany = '90000000-0000-4000-8000-0000000000c2';
const foreignRecruitment = '90000000-0000-4000-8000-0000000000e2';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const pageDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/';
const NO_EXERCISE = 'Aby dodać etap, najpierw';
const READ_FAILED = '<p role="alert">Nie udało się wczytać wszystkich ćwiczeń Assessment Center. Odśwież stronę.</p>';
const UNREADABLE = 'Co najmniej jednego ćwiczenia nie da się odczytać, więc nie można go tu wybrać.';

const uuid = (kind, n) => `9${kind}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** Ćwiczenie nr n: kolejność exercise_id rośnie z n, kolejność id wersji maleje (żeby test odróżniał jedną od drugiej). */
const exercise = (n, kind = 'assessment_center', rest = {}) => ({
  id: uuid(5, 9999 - n), exercise_id: uuid(6, n), company_id: companyId, recruitment_id: ids.recruitment, version: 1 + (n % 3),
  definition: { ...hrbpCaseTemplate.stages[0].definition, kind, title: `Ćwiczenie ${n}` }, ...rest,
});
/** `size` definicji: same testy kompetencji, a ćwiczenie Assessment Center na końcu. */
const lastIsAc = size => Array.from({ length: size }, (_, n) => exercise(n + 1, n + 1 === size ? 'assessment_center' : 'competency_test'));
const option = row => [row.id, `${row.definition.title} — wersja ${row.version}`];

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

/**
 * Klient: filtry eq/in/is/gt, order, limit; najwyżej `rowLimit` definicji w odpowiedzi (API obcina bez błędu).
 * `fail` dostaje numer odczytu definicji i zwraca true, gdy ma się nie udać.
 */
function fakeClient({ definitions, state = 'draft', role = 'owner', recruitmentStatus = 'open', rowLimit = 1000, fail = () => false }) {
  const user = { id: role === 'owner' ? ids.owner : ids.recruiter };
  const data = {
    companies: [{ id: companyId, owner_id: ids.owner }],
    company_members: [{ company_id: companyId, user_id: ids.recruiter, role: 'recruiter', created_at: '2026-11-01T00:00:00+00:00' }],
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: recruitmentStatus }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    applications: [], candidates: [], recruitment_shortlist_entries: [],
    latest_exercise_definitions: definitions,
  };
  const reads = [];
  const query = table => {
    const read = { table, columns: '', filters: {} }, tests = [];
    let order = null, limit = Infinity;
    const result = () => {
      if (table === 'latest_exercise_definitions') {
        reads.push(read);
        assert.ok(reads.length < 500, 'odczyt definicji się nie kończy');
        if (fail(reads.length)) return { data: null, error: { code: 'XX000', message: 'read failed' } };
      }
      const rows = data[table].filter(row => tests.every(check => check(row)));
      if (order) rows.sort((a, b) => (a[order] < b[order] ? -1 : 1));
      return { data: rows.slice(0, Math.min(limit, rowLimit)), error: null };
    };
    const builder = {
      select: columns => { read.columns = columns; return builder; },
      order: column => { order = column; return builder; },
      limit: value => { limit = value; return builder; },
      gt: (column, value) => { tests.push(row => row[column] > value); return builder; },
      eq: (column, value) => { read.filters[column] = value; tests.push(row => row[column] === value); return builder; },
      in: (column, values) => { tests.push(row => values.includes(row[column])); return builder; },
      is: (column, value) => { tests.push(row => (row[column] ?? null) === value); return builder; },
      maybeSingle: async () => { const { data: rows, error } = result(); return { data: rows?.[0] ?? null, error }; },
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return builder;
  };
  const payload = { ...sessionPayload({ status: state }), finalists: [] };
  return {
    from: query, user, reads,
    async rpc(rpc) {
      if (rpc === 'ac_session_find') return { data: ids.session, error: null };
      if (rpc === 'ac_session_read') return { data: payload, error: null };
      if (rpc === 'ac_assessor_display_names') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      throw new Error(`unexpected rpc ${rpc}`);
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

async function render(options) {
  const { role = 'owner' } = options;
  const client = fakeClient(options);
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
  const select = html.match(/<select name="revision">(.*?)<\/select>/s)?.[1] ?? '';
  const choices = Array.from(select.matchAll(/<option value="([^"]+)"[^>]*>([^<]*)</g), match => [match[1], match[2]]);
  return { html, choices, reads: client.reads };
}

test('0 ćwiczeń: strona proponuje utworzenie ćwiczenia, bez komunikatu o błędzie', async () => {
  const { html, choices } = await render({ definitions: [] });
  assert.deepEqual(choices, []);
  assert.ok(html.includes(NO_EXERCISE));
  assert.ok(!html.includes(READ_FAILED) && !html.includes(UNREADABLE));
});

for (const size of [1, 100, 101, 250]) {
  test(`definicje: ${size}, ćwiczenie Assessment Center na końcu: można je wybrać`, async () => {
    const definitions = lastIsAc(size);
    const { html, choices } = await render({ definitions });
    assert.deepEqual(choices, [option(definitions.at(-1))]);
    assert.ok(!html.includes(NO_EXERCISE) && !html.includes(READ_FAILED) && !html.includes(UNREADABLE));
  });
}

test('100 ćwiczeń Assessment Center: te same opcje w tej samej kolejności co widok bazy (exercise_id)', async () => {
  const definitions = Array.from({ length: 100 }, (_, n) => exercise(n + 1));
  assert.deepEqual((await render({ definitions })).choices, definitions.map(option));
});

test('kolejność jest stała, gdy baza zwraca wiersze w innej kolejności', async () => {
  const definitions = Array.from({ length: 130 }, (_, n) => exercise(n + 1));
  assert.deepEqual((await render({ definitions: definitions.toReversed() })).choices, definitions.map(option));
});

test('limit wierszy API niższy niż porcja: żadne ćwiczenie nie znika', async () => {
  const definitions = Array.from({ length: 30 }, (_, n) => exercise(n + 1));
  for (const rowLimit of [1, 7]) assert.deepEqual((await render({ definitions, rowLimit })).choices, definitions.map(option));
});

test('nieudany odczyt: jeden komunikat, nigdy „utwórz ćwiczenie”', async () => {
  const { html, choices } = await render({ definitions: lastIsAc(1), fail: () => true });
  assert.equal(html.split(READ_FAILED).length - 1, 1);
  assert.ok(!html.includes(NO_EXERCISE));
  assert.deepEqual(choices, []);
});

test('nieudana druga porcja: wczytane ćwiczenia można wybrać, a strona mówi, że to nie wszystkie', async () => {
  const definitions = Array.from({ length: 130 }, (_, n) => exercise(n + 1));
  const { html, choices } = await render({ definitions, fail: read => read === 2 });
  assert.deepEqual(choices, definitions.slice(0, 100).map(option));
  assert.equal(html.split(READ_FAILED).length - 1, 1);
});

test('ćwiczenie, którego nie da się odczytać: strona to mówi, także obok poprawnych; nigdy „utwórz ćwiczenie”', async () => {
  const good = exercise(1);
  for (const definition of [{ kind: 'assessment_center', title: 'Uszkodzone' }, {}, null]) {
    const broken = exercise(2, 'assessment_center', { definition });
    const only = await render({ definitions: [broken] });
    assert.equal(only.html.split(UNREADABLE).length - 1, 1);
    assert.ok(!only.html.includes(NO_EXERCISE) && !only.html.includes(READ_FAILED));
    const both = await render({ definitions: [good, broken] });
    assert.deepEqual(both.choices, [option(good)]);
    assert.equal(both.html.split(UNREADABLE).length - 1, 1);
  }
});

test('uszkodzony test kompetencji nie dotyczy tej listy: bez komunikatu', async () => {
  const { html } = await render({ definitions: [exercise(1, 'competency_test', { definition: { kind: 'competency_test' } })] });
  assert.ok(html.includes(NO_EXERCISE) && !html.includes(UNREADABLE));
});

test('ćwiczenie użyte już w sesji nie jest proponowane drugi raz', async () => {
  const used = exercise(1, 'assessment_center', { id: ids.definition(0) }), free = exercise(2);
  assert.deepEqual((await render({ definitions: [used, free] })).choices, [option(free)]);
});

test('inna rekrutacja i inna firma w danych: ich ćwiczeń nie ma na liście, a każdy odczyt ma oba filtry', async () => {
  const own = Array.from({ length: 101 }, (_, n) => exercise(2 * n + 1));
  const definitions = own.flatMap((row, n) => [row, exercise(2 * n + 2, 'assessment_center', n % 2 ? { recruitment_id: foreignRecruitment } : { company_id: foreignCompany })]);
  const { choices, reads } = await render({ definitions });
  assert.deepEqual(choices, own.map(option));
  assert.ok(reads.length > 1);
  for (const read of reads) assert.deepEqual(read.filters, { company_id: companyId, recruitment_id: ids.recruitment });
});

test('kto nie może dodać etapu, nie widzi komunikatów o ćwiczeniach, a strona ich nie czyta', async () => {
  for (const options of [{ role: 'recruiter' }, { state: 'open' }, { state: 'closed' }, { recruitmentStatus: 'closed' }]) {
    const { html, reads } = await render({ definitions: lastIsAc(1), fail: () => true, ...options });
    assert.ok(!html.includes(READ_FAILED) && !html.includes(NO_EXERCISE), JSON.stringify(options));
    assert.equal(reads.length, 0, JSON.stringify(options));
  }
});
