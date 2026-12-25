// R3 SC-016z (issue #762): finalista sesji Assessment Center, którego własne zgłoszenie jest zakończone
// (odrzucone, zatrudnione, wycofane), ma jedno zdanie z powodem i żadnego formularza, którego baza i tak
// odmówi (private.ac_lock_application). Inni finaliści i wcześniejsze zapisy bez zmian.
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
const candidateA = '90000000-0000-4000-8000-0000000000e1', candidateB = '90000000-0000-4000-8000-0000000000e2';
const route = { companyId, recruitmentId: ids.recruitment };
const pageDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/';


const FINISHED = 'Zgłoszenie tej osoby jest zakończone lub wycofane.';
const OPEN_NOTE = `${FINISHED}</strong> W tej sesji nie da się zapisać dla niej niczego nowego. Wcześniejsze zapisy zostają.</p>`;
const DRAFT_OWNER_NOTE = `${FINISHED}</strong> Przed otwarciem sesji usuń tę osobę z sesji.</p>`;
const DRAFT_RECRUITER_NOTE = `${FINISHED}</strong> Przed otwarciem sesji poproś właściciela firmy o usunięcie tej osoby z sesji.</p>`;
const OFF_SHORTLIST = 'Ta osoba nie jest już na shortliście.';
const STATUS_UNKNOWN = 'Nie udało się sprawdzić statusu zgłoszeń. Odśwież stronę.';
const FINISHED_WARNING = 'Zakończone lub wycofane zgłoszenie: Anna Syntetyczna.';
const SHEET_LINK = 'Oddaj swój niezależny arkusz';
const SHEET_TEXT = 'Twój niezależny arkusz nie został oddany.';
const REMOVE = '<legend>Korekta listy finalistów</legend>';
const ASSIGN = 'Przypisz dwóch niezależnych asesorów';
const FINALIST_FORMS = ['Uzgodnienie ocen', 'Odpowiedź na zapis uzgodnienia', 'Zapisz pierwszą próbę', 'Informacja zwrotna asesora',
  'Zapisz poprawioną pracę', 'Dowód zmiany', 'Dodaj notatkę z konsultacji eksperta'];
const legendsFor = role => role === 'owner' ? [ASSIGN, ...FINALIST_FORMS] : FINALIST_FORMS;
const legend = text => `<legend>${text}</legend>`;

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

/** Obaj finaliści dostają te same cztery etapy, które razem pokazują wszystkie formularze finalisty. */
function payload(status, role) {
  const base = sessionPayload({ status });
  const [anna, beata] = base.finalists;
  if (status === 'draft') return { ...base, finalists: [{ ...beata, applicationId: ids.applicationA, slot: 1 }, beata] };
  const entries = anna.stages[0].entries;
  const other = role === 'owner' ? ids.recruiter : ids.owner;
  const stages = offset => [
    { stageId: ids.stage(0), entries: entries.slice(0, 1), pair: { ...anna.stages[0].pair, pairId: ids.pair(offset), reconciliation: null } },
    { stageId: ids.stage(1), entries: entries.slice(0, 2), pair: { state: 'pending', pairId: ids.pair(offset + 1), ownSubmitted: false } },
    { stageId: ids.stage(2), entries: entries.slice(0, 3), pair: { ...anna.stages[2].pair, pairId: ids.pair(offset + 2),
      reconciliation: { ...anna.stages[2].pair.reconciliation, recordedBy: other } } },
    { stageId: ids.stage(3), entries: [], pair: { state: 'unassigned' } },
  ];
  return { ...base, finalists: [{ ...anna, stages: stages(0) }, { ...beata, stages: stages(10) }] };
}

/** Minimalny klient: tabele z filtrami eq/in/is, zapis zapytań o zgłoszenia, RPC sesji; bez prawdziwej bazy. */
function fakeClient({ state, recruitment, role, anna, offShortlist, statusError }) {
  const user = role === 'owner' ? { id: ids.owner } : { id: ids.recruiter };
  const data = {
    company_members: [{ company_id: companyId, user_id: ids.recruiter, role: 'recruiter', created_at: '2026-11-01T00:00:00+00:00' }],
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: recruitment }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    applications: [
      { id: ids.applicationA, company_id: companyId, recruitment_id: ids.recruitment, candidate_id: candidateA, status: anna },
      { id: ids.applicationB, company_id: companyId, recruitment_id: ids.recruitment, candidate_id: candidateB, status: 'new' },
    ],
    candidates: [
      { id: candidateA, company_id: companyId, first_name: 'Anna', last_name: 'Syntetyczna' },
      { id: candidateB, company_id: companyId, first_name: 'Beata', last_name: 'Testowa' },
    ],
    recruitment_shortlist_entries: [ids.applicationA, ids.applicationB].filter(id => !offShortlist.includes(id)).map(application_id => ({
      company_id: companyId, recruitment_id: ids.recruitment, application_id, removed_at: null })),
    latest_exercise_definitions: [],
  };
  const statusReads = [];
  const query = table => {
    const filters = {}, tests = [];
    let isStatusRead = false;
    const result = () => {
      if (isStatusRead) { statusReads.push(filters); if (statusError) return { data: null, error: { code: 'XX000', message: 'read failed' } }; }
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
      if (name === 'ac_session_read') return { data: payload(state, role), error: null };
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

async function render({ role = 'owner', state = 'open', recruitment = 'open', anna = 'in_progress', offShortlist = [], statusError = false } = {}) {
  const client = fakeClient({ state, recruitment, role, anna, offShortlist, statusError });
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
  const articles = html.match(/<article>.*?<\/article>/gs) ?? [];
  assert.equal(articles.length, 2, 'dwoje finalistów');
  assert.ok(articles[0].includes('Anna Syntetyczna') && articles[1].includes('Beata Testowa'));
  return { html, anna: articles[0], beata: articles[1], statusReads: client.statusReads };
}

const count = (html, text) => html.split(text).length - 1;
const roles = ['owner', 'recruiter'];
const finishedStatuses = ['rejected', 'hired', 'withdrawn'];

for (const role of roles) for (const status of ['new', 'in_progress']) {
  test(`${role}, zgłoszenie ${status}, sesja otwarta: wszystkie formularze finalisty są (kontrola)`, async () => {
    const { html, anna, beata } = await render({ role, anna: status });
    for (const text of legendsFor(role)) for (const article of [anna, beata]) assert.equal(count(article, legend(text)), 1, text);
    assert.ok(anna.includes(`>${SHEET_LINK}</a>`) && !anna.includes(SHEET_TEXT));
    assert.ok(!html.includes(FINISHED) && !html.includes(STATUS_UNKNOWN));
  });
}

for (const role of roles) for (const status of finishedStatuses) {
  test(`${role}, zgłoszenie ${status}, sesja otwarta: jeden powód, bez formularzy, zapisy zostają`, async () => {
    const before = await render({ role });
    const { html, anna, beata } = await render({ role, anna: status });
    assert.equal(count(html, FINISHED), 1);
    assert.ok(anna.includes(OPEN_NOTE), anna);
    for (const text of legendsFor(role)) assert.ok(!anna.includes(legend(text)), text);
    assert.equal(count(anna, '<form'), 0);
    assert.ok(!anna.includes(SHEET_LINK) && anna.includes(SHEET_TEXT));
    for (const text of ['PierwszaProba', 'InformacjaZwrotna', 'PoprawionaPraca', 'NotatkaEksperta', 'AsesorPierwszy', 'OpisRozbieznosci']) {
      assert.ok(anna.includes(text), `wcześniejszy zapis: ${text}`);
    }
    assert.equal(beata, before.beata, 'drugi finalista bez zmian');
    assert.equal(count(html, '>Zamknij sesję</button>'), role === 'owner' ? 1 : 0, 'zamknięcie sesji bez zmian');
  });

  test(`${role}, zgłoszenie ${status}, szkic: powód i usunięcie z sesji zamiast shortlisty`, async () => {
    const before = await render({ role, state: 'draft' });
    const { html, anna, beata } = await render({ role, state: 'draft', anna: status });
    assert.equal(count(html, FINISHED), 1);
    assert.ok(anna.includes(role === 'owner' ? DRAFT_OWNER_NOTE : DRAFT_RECRUITER_NOTE), anna);
    assert.equal(count(anna, REMOVE), role === 'owner' ? 1 : 0, 'usunięcie z sesji baza dopuszcza');
    assert.equal(count(html, FINISHED_WARNING), role === 'owner' ? 1 : 0, 'ostrzeżenie przy otwieraniu sesji');
    assert.equal(count(html, '>Otwórz sesję</button>'), role === 'owner' ? 1 : 0);
    assert.equal(beata, before.beata);
    assert.ok(!before.html.includes('Zakończone lub wycofane zgłoszenie:'));
  });
}

for (const role of roles) for (const state of ['draft', 'open']) {
  test(`${role}, ${state}: zakończone zgłoszenie poza shortlistą ma jedno zdanie, bez rady o shortliście`, async () => {
    const { html, anna } = await render({ role, state, anna: 'rejected', offShortlist: [ids.applicationA] });
    assert.equal(count(anna, 'class="notice"'), 1);
    assert.ok(anna.includes(FINISHED) && !html.includes(OFF_SHORTLIST));
    assert.ok(!html.includes('Poza shortlistą:') && !anna.includes('Otwórz analizę i shortlistę'));
  });

  test(`${role}, ${state}: błąd odczytu statusu to jeden komunikat, nic nie jest uznane za zakończone`, async () => {
    const before = await render({ role, state });
    const { html, anna, beata } = await render({ role, state, anna: 'rejected', statusError: true });
    assert.equal(count(html, `<p role="alert">${STATUS_UNKNOWN}</p>`), 1);
    assert.ok(!html.includes(FINISHED) && !html.includes(FINISHED_WARNING));
    assert.equal(anna, before.anna, 'formularze bez zmian');
    assert.equal(beata, before.beata);
  });
}

test('szkic, właściciel: osobne ostrzeżenia dla zakończonego zgłoszenia i dla osoby spoza shortlisty', async () => {
  const { html, anna, beata } = await render({ state: 'draft', anna: 'withdrawn', offShortlist: [ids.applicationA, ids.applicationB] });
  assert.equal(count(html, FINISHED_WARNING), 1);
  assert.equal(count(html, 'Poza shortlistą: Beata Testowa.'), 1);
  assert.ok(anna.includes(FINISHED) && !anna.includes(OFF_SHORTLIST));
  assert.ok(beata.includes(OFF_SHORTLIST) && !beata.includes(FINISHED));
});

for (const role of roles) test(`${role}, sesja zamknięta: bez zmian i bez dodatkowego odczytu`, async () => {
  const before = await render({ role, state: 'closed' });
  const { html, statusReads } = await render({ role, state: 'closed', anna: 'rejected' });
  assert.equal(html, before.html);
  assert.ok(!html.includes(FINISHED) && html.includes(`>${SHEET_LINK}</a>`));
  assert.equal(statusReads.length, 0);
});

for (const role of roles) for (const state of ['draft', 'open']) {
  test(`${role}, ${state}, rekrutacja zamknięta: sam powód bez wskazówek, bez formularzy`, async () => {
    const { html, anna } = await render({ role, state, recruitment: 'closed', anna: 'hired' });
    assert.equal(count(html, 'Rekrutacja jest wstrzymana lub zamknięta.'), 1);
    assert.ok(anna.includes(`<p class="notice"><strong>${FINISHED}</strong></p>`), anna);
    assert.equal(count(html, '<form'), 0);
  });
}

test('status czytany raz, tylko dla finalistów tej firmy i rekrutacji', async () => {
  const { statusReads } = await render({ anna: 'rejected' });
  assert.deepEqual(statusReads, [{ company_id: companyId, recruitment_id: ids.recruitment, id: [ids.applicationA, ids.applicationB] }]);
});
