// R3 SC-016ag (issue #815): gdy listy asesorów (company_members) nie da się wczytać, ekran sesji Assessment Center mówi to,
// zamiast twierdzić, że brakuje dwóch asesorów. Strona renderowana naprawdę; atrapy tylko dla sesji (companyAccess), bazy,
// akcji i konfiguracji podglądu. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as paidPackage from '../lib/paid-package-screens.ts';
import * as acPairs from '../lib/assessment-center-pair.ts';
import * as acSession from '../lib/assessment-center-session.ts';
import * as acSessionExport from '../lib/assessment-center-session-export.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as exerciseDefinition from '../lib/exercise-definition.ts';
import * as exerciseIdentity from '../lib/exercise-context-identity.ts';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const viewerId = '90000000-0000-4000-8000-000000000012';
const recruitmentDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const pageDir = recruitmentDir + 'assessment-center/';
const PATH = `/dashboard/${companyId}/recruitments/${ids.recruitment}/assessment-center`;
const READ_FAILED = `<p role="alert">Nie udało się wczytać listy asesorów. <a href="${PATH}">Spróbuj ponownie</a></p>`;
const TOO_FEW = '<p>Do niezależnej oceny potrzeba dwóch asesorów z dostępem do rekrutacji.</p>';
const ASSIGN = 'Przypisz dwóch niezależnych asesorów';
const DB_ERROR = 'permission denied for table company_members';
// Pary bez asesorów w sesji testowej: jedna u pierwszego finalisty, cztery u drugiego.
const UNASSIGNED = 5;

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

const member = (user_id, role) => ({ company_id: companyId, user_id, role, created_at: '2026-11-01T00:00:00+00:00' });
const TEAMS = {
  'sam właściciel': [],
  'właściciel i jeden rekruter': [member(ids.recruiter, 'recruiter')],
  'właściciel i osoba tylko do odczytu': [member(viewerId, 'viewer')],
};

/** `teamFails`: odczyt company_members kończy się błędem bazy. */
function fakeClient({ members, teamFails, state, role, recruitmentStatus }) {
  const user = { id: role === 'owner' ? ids.owner : ids.recruiter };
  const own = { company_id: companyId, recruitment_id: ids.recruitment };
  const people = [ids.applicationA, ids.applicationB].map((application, n) => ({ application, candidate: `${viewerId.slice(0, -2)}3${n}` }));
  const data = {
    companies: [{ id: companyId, owner_id: ids.owner }],
    company_members: members,
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: recruitmentStatus }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    applications: people.map(p => ({ ...own, id: p.application, candidate_id: p.candidate, status: 'new' })),
    candidates: people.map((p, n) => ({ id: p.candidate, company_id: companyId, first_name: 'Osoba', last_name: `Numer${n}` })),
    recruitment_shortlist_entries: people.map(p => ({ ...own, application_id: p.application, removed_at: null })),
    latest_exercise_definitions: [],
  };
  const query = table => {
    const tests = [];
    let order = null, limit = Infinity;
    const result = () => {
      if (table === 'company_members' && teamFails) return { data: null, error: { code: 'XX000', message: DB_ERROR } };
      const rows = data[table].filter(row => tests.every(check => check(row)));
      if (order) rows.sort((a, b) => (a[order] < b[order] ? -1 : 1));
      return { data: rows.slice(0, limit), error: null };
    };
    const builder = {
      select: () => builder,
      order: column => { order = column; return builder; },
      limit: value => { limit = value; return builder; },
      gt: (column, value) => { tests.push(row => row[column] > value); return builder; },
      eq: (column, value) => { tests.push(row => row[column] === value); return builder; },
      in: (column, values) => { tests.push(row => values.includes(row[column])); return builder; },
      is: (column, value) => { tests.push(row => (row[column] ?? null) === value); return builder; },
      maybeSingle: async () => { const { data: rows, error } = result(); return { data: rows?.[0] ?? null, error }; },
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return builder;
  };
  return {
    from: query, user,
    async rpc(rpc) {
      if (rpc === 'ac_session_find') return { data: ids.session, error: null };
      if (rpc === 'ac_session_read') return { data: sessionPayload({ status: state }), error: null };
      if (rpc === 'ac_assessor_display_names') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      throw new Error(`unexpected rpc ${rpc}`);
    },
  };
}

async function render({ members = [], teamFails = false, state = 'open', role = 'owner', recruitmentStatus = 'open' } = {}) {
  const client = fakeClient({ members, teamFails, state, role, recruitmentStatus });
  const company = { id: companyId, owner_id: ids.owner };
  const navigation = { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } };
  // Prawdziwe exerciseContext (reguła editable), z atrapą sesji logowania i firmy.
  const exerciseContext = load('lib/exercise-context.ts', { 'next/navigation': navigation,
    './company-access': { companyAccess: async () => ({ client, company, user: client.user, canEdit: true }) },
    './exercise-context-identity': exerciseIdentity });
  const mod = load(pageDir + 'page.tsx', {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': navigation,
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
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}
const count = (html, text) => html.split(text).length - 1;
// Identyfikatory kont nie trafiają do tekstu strony, a błąd bazy nigdzie.
const noLeak = html => {
  const text = html.replace(/<[^>]*>/g, ' ');
  for (const id of [ids.owner, ids.recruiter, viewerId]) assert.ok(!text.includes(id), 'identyfikator konta w tekście');
  assert.ok(!html.includes(DB_ERROR), 'surowy błąd bazy');
};
const restVisible = html => {
  for (const part of ['<h2>Plan pokrycia kompetencji</h2>', '<h2>Finaliści</h2>', '<h2>Raport sesji</h2>', 'Osoba Numer0', 'Osoba Numer1', 'Zamknięcie sesji'])
    assert.ok(html.includes(part), part);
};

for (const [team, members] of Object.entries(TEAMS)) {
  test(`nieudany odczyt, ${team}: komunikat o odczycie zamiast „potrzeba dwóch asesorów”, bez formularza`, async () => {
    const html = await render({ members, teamFails: true });
    assert.ok(!html.includes(TOO_FEW), 'fałszywe „potrzeba dwóch asesorów”');
    assert.equal(count(html, READ_FAILED), UNASSIGNED);
    assert.ok(!html.includes(ASSIGN) && !html.includes('name="first"'));
    restVisible(html);
    noLeak(html);
  });
}

for (const team of ['sam właściciel', 'właściciel i osoba tylko do odczytu']) {
  test(`udany odczyt, ${team}: nadal „potrzeba dwóch asesorów”`, async () => {
    const html = await render({ members: TEAMS[team] });
    assert.equal(count(html, TOO_FEW), UNASSIGNED);
    assert.ok(!html.includes('listy asesorów') && !html.includes(ASSIGN));
  });
}

test('udany odczyt, właściciel i jeden rekruter: formularz przypisania', async () => {
  const html = await render({ members: TEAMS['właściciel i jeden rekruter'] });
  assert.equal(count(html, ASSIGN), UNASSIGNED);
  assert.ok(!html.includes(TOO_FEW) && !html.includes('listy asesorów'));
});

for (const [label, options] of [
  ['ogląda rekruter', { role: 'recruiter', members: TEAMS['właściciel i jeden rekruter'] }],
  ['sesja zamknięta', { state: 'closed' }],
  ['rekrutacja zamknięta', { recruitmentStatus: 'closed' }],
]) {
  test(`nieudany odczyt, ${label}: bez komunikatu o asesorach i bez formularza, jak dotąd`, async () => {
    const html = await render({ ...options, teamFails: true });
    assert.ok(!html.includes('listy asesorów') && !html.includes(TOO_FEW) && !html.includes(ASSIGN));
    assert.equal(count(html, 'Asesorzy: '), UNASSIGNED);
    noLeak(html);
  });
}

// supabase-js bez throwOnError zamienia odrzucony fetch na wynik z błędem, więc loadAcTeam daje null, a nie wyjątek.
test('odrzucone połączenie: prawdziwy klient supabase-js, loadAcTeam zwraca null', async () => {
  const client = createClient('http://supabase.invalid', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); } },
  });
  assert.equal(await acSessionExport.loadAcTeam(client, companyId), null);
});

test('arkusze asesorów (bez zmiany kodu): po nieudanym odczycie nie twierdzą, że brakuje asesorów', async () => {
  const UP = '../../../../../lib/';
  const client = {
    from: () => fakeClient({ members: [], teamFails: true, state: 'open', role: 'owner', recruitmentStatus: 'open' }).from('company_members'),
    rpc: async () => ({ data: null, error: null }),
  };
  const context = { client, canEdit: true, user: { id: ids.owner }, company: { id: companyId, owner_id: ids.owner },
    application: { status: 'new' }, recruitment: { status: 'open' }, position: { status: 'active' } };
  const { PairedAssessorSheets } = load(recruitmentDir + 'paired-assessor-sheets.tsx', {
    [UP + 'behavior-context']: { loadBehaviorContext: async () => context },
    [UP + 'behavior-assessment']: behavior,
    [UP + 'screening-closed']: screeningClosed,
    [UP + 'assessment-center-pair']: acPairs,
    [UP + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => true, assessmentCenterScreensMode: () => 'preview' },
    [UP + 'assessment-center-package']: { AC_PACKAGE_MISSING_TEXT: acSession.AC_PACKAGE_MISSING_TEXT, loadAcPackageState: async () => 'active' },
    [UP + 'paid-package-screens']: paidPackage,
    [UP + 'assessment-center-session-export']: acSessionExport,
    [UP + 'polish-date-time']: polishDateTime,
    './paired-assessor-actions': { assignAssessmentCenterPair: () => {}, submitAssessmentCenterSheet: () => {} },
    './paired-assessor-form': {},
  });
  const html = renderToStaticMarkup(await PairedAssessorSheets({ route: { companyId, recruitmentId: ids.recruitment,
    applicationId: ids.applicationA, definitionId: ids.definition(0) }, definition: { kind: 'assessment_center' } }));
  assert.equal(html, '<p>Nie udało się wczytać asesorów.</p>');
});
