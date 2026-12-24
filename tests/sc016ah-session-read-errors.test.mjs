// R3 SC-016ah (issue #827): gdy sesji Assessment Center nie da się na chwilę odczytać, ekran i plik CSV mówią to,
// zamiast twierdzić, że sesje nie są jeszcze dostępne. Strona i trasa CSV uruchamiane naprawdę; atrapy tylko dla
// logowania (companyAccess, createClient), bazy, akcji i konfiguracji podglądu. Dane syntetyczne.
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
const auditId = '90000000-0000-4000-8000-0000000000b1';
const pageDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/';
const PATH = `/dashboard/${companyId}/recruitments/${ids.recruitment}/assessment-center`;
const NOT_AVAILABLE = 'Sesje Assessment Center nie są jeszcze dostępne w tym środowisku.';
const READ_FAILED = `<p role="alert">Nie udało się wczytać sesji. <a href="${PATH}">Spróbuj ponownie</a></p>`;
const FILE_FAILED = 'Nie udało się przygotować pliku. Spróbuj ponownie.';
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
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

const actions = Object.fromEntries(['addAcSessionFinalist', 'addAcSessionStage', 'assignAcSessionPair', 'confirmAcReconciliation',
  'createAcSession', 'createAcSessionFromTemplate', 'recordAcReconciliation', 'recordAcSessionEntry', 'removeAcSessionFinalist',
  'removeLastAcSessionStage', 'setAcSessionStatus'].map(name => [name, async () => ({})]));
const forms = load(pageDir + 'forms.tsx', { './actions': {} });

/** `findError` / `readError`: błąd ac_session_find / ac_session_read; `none`: rekrutacja bez sesji. */
function fakeClient({ findError = null, readError = null, none = false }) {
  const people = [ids.applicationA, ids.applicationB].map((application, n) => ({ application, candidate: `90000000-0000-4000-8000-00000000003${n}` }));
  const own = { company_id: companyId, recruitment_id: ids.recruitment };
  const data = {
    companies: [{ id: companyId, owner_id: ids.owner }],
    company_members: [{ company_id: companyId, user_id: ids.recruiter, role: 'recruiter', created_at: '2026-11-01T00:00:00+00:00' }],
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: 'open' }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    applications: people.map(p => ({ ...own, id: p.application, candidate_id: p.candidate, status: 'new' })),
    candidates: people.map((p, n) => ({ id: p.candidate, company_id: companyId, first_name: 'Osoba', last_name: `Numer${n}` })),
    recruitment_shortlist_entries: people.map(p => ({ ...own, application_id: p.application, removed_at: null })),
  };
  const rpcs = [];
  return {
    rpcs, user: { id: ids.owner },
    auth: { getUser: async () => ({ data: { user: { id: ids.owner } }, error: null }) },
    from(table) {
      const tests = [];
      const result = () => ({ data: data[table].filter(row => tests.every(check => check(row))), error: null });
      const builder = {
        select: () => builder, order: () => builder, limit: () => builder,
        gt: (column, value) => { tests.push(row => row[column] > value); return builder; },
        eq: (column, value) => { tests.push(row => row[column] === value); return builder; },
        in: (column, values) => { tests.push(row => values.includes(row[column])); return builder; },
        is: (column, value) => { tests.push(row => (row[column] ?? null) === value); return builder; },
        maybeSingle: async () => ({ data: result().data[0] ?? null, error: null }),
        then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
      };
      return builder;
    },
    async rpc(name) {
      rpcs.push(name);
      if (name === 'ac_session_find') return findError ? { data: null, error: findError } : { data: none ? null : ids.session, error: null };
      if (name === 'ac_session_read') return readError ? { data: null, error: readError } : { data: sessionPayload(), error: null };
      if (name === 'ac_assessor_display_names') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      if (name === 'record_assessment_center_session_export') return { data: auditId, error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
  };
}

const UP = '../../../../../../lib/';
const preview = { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' };
async function render(options) {
  const client = fakeClient(options);
  const company = { id: companyId, owner_id: ids.owner };
  const navigation = { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } };
  const exerciseContext = load('lib/exercise-context.ts', { 'next/navigation': navigation,
    './company-access': { companyAccess: async () => ({ client, company, user: client.user, canEdit: true }) },
    './exercise-context-identity': exerciseIdentity });
  const mod = load(pageDir + 'page.tsx', {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': navigation,
    [UP + 'exercise-context']: exerciseContext,
    [UP + 'polish-date-time']: polishDateTime,
    [UP + 'assessment-center-preview']: preview,
    [UP + 'paid-package-screens']: paidPackage,
    [UP + 'assessment-center-package']: { AC_PACKAGE_MISSING_TEXT: acSession.AC_PACKAGE_MISSING_TEXT, loadAcPackageState: async () => 'active' },
    [UP + 'exercise-definition']: exerciseDefinition,
    [UP + 'assessment-center-session']: acSession,
    [UP + 'assessment-center-session-export']: acSessionExport,
    [UP + 'screening-closed']: screeningClosed,
    './actions': actions,
    './forms': forms,
  });
  const element = await mod.default({ params: Promise.resolve({ companyId, recruitmentId: ids.recruitment }) });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

async function download(options) {
  const client = fakeClient(options);
  const { GET } = load(pageDir + 'export/route.ts', {
    ['../' + UP + 'supabase/server']: { createClient: async () => client },
    ['../' + UP + 'assessment-center-preview']: preview,
    ['../' + UP + 'assessment-center-session-export']: acSessionExport,
  });
  const response = await GET(new Request('http://synthetic.invalid/'), { params: Promise.resolve({ companyId, recruitmentId: ids.recruitment }) });
  return { response, text: await response.text(), audits: client.rpcs.filter(name => name === 'record_assessment_center_session_export').length };
}
async function assertNoFile(options, status, body) {
  const { response, text, audits } = await download(options);
  assert.equal(response.status, status);
  assert.deepEqual(JSON.parse(text), body);
  assert.equal(response.headers.get('content-disposition'), null);
  assert.equal(audits, 0, 'wpis o pobraniu mimo braku pliku');
}

const failures = {
  'przekroczony czas odczytu (57014)': { findError: { code: '57014', message: DB_ERROR } },
  'zerwane połączenie (pusty kod)': { findError: { code: '', message: DB_ERROR } },
  'błąd bez kodu': { findError: { message: DB_ERROR } },
  'sesja znaleziona, odczyt nieudany': { readError: { code: '57014', message: DB_ERROR } },
};
for (const [label, options] of Object.entries(failures)) {
  test(`ekran, ${label}: nie udało się wczytać sesji, z ponowieniem i bez formularza planowania`, async () => {
    const html = await render(options);
    assert.ok(!html.includes(NOT_AVAILABLE), 'fałszywe „nie są jeszcze dostępne”');
    assert.ok(html.includes(READ_FAILED));
    assert.ok(!html.includes('<form') && !html.includes('Zaplanuj sesję') && !html.includes('nie zaplanowano'));
    assert.ok(!html.includes(DB_ERROR), 'surowy błąd bazy');
  });
  test(`CSV, ${label}: nie udało się przygotować pliku, bez pliku i bez wpisu o pobraniu`, () =>
    assertNoFile(options, 500, { error: 'failed', message: FILE_FAILED }));
}

for (const code of ['PGRST202', '42883']) {
  const options = { findError: { code, message: DB_ERROR } };
  test(`brak funkcji w bazie (${code}): ekran i CSV mówią jak dotąd, że sesje nie są jeszcze dostępne`, async () => {
    const html = await render(options);
    assert.ok(html.includes(`<p role="status">${NOT_AVAILABLE}</p>`));
    assert.ok(!html.includes('Spróbuj ponownie') && !html.includes('<form') && !html.includes(DB_ERROR));
    await assertNoFile(options, 503, { error: 'unavailable', message: NOT_AVAILABLE });
  });
}

test('brak sesji: ekran pokazuje formularz planowania, CSV odpowiada 404, jak dotąd', async () => {
  const html = await render({ none: true });
  assert.ok(html.includes('<h2>Zaplanuj sesję</h2>') && html.includes('Utwórz sesję'));
  assert.ok(!html.includes('Nie udało się') && !html.includes(NOT_AVAILABLE));
  await assertNoFile({ none: true }, 404, { error: 'not_found', message: 'Nie znaleziono sesji Assessment Center lub nie masz do niej dostępu.' });
});

test('udany odczyt: ekran pokazuje sesję, CSV wydaje plik z jednym wpisem o pobraniu, jak dotąd', async () => {
  const html = await render({});
  for (const part of ['<h2>Finaliści</h2>', '<h2>Raport sesji</h2>', 'Osoba Numer0']) assert.ok(html.includes(part), part);
  assert.ok(!html.includes('Nie udało się') && !html.includes(NOT_AVAILABLE));
  const { response, text, audits } = await download({});
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /^attachment; /);
  assert.ok(text.includes('Osoba Numer0'));
  assert.equal(audits, 1);
});
