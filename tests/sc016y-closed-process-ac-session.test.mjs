// R3 SC-016y (issue #761): ekran sesji Assessment Center w zakończonym procesie (rekrutacja wstrzymana
// lub zamknięta, stanowisko zarchiwizowane) mówi, dlaczego nie da się niczego zapisać, i nie pokazuje
// formularza, którego baza i tak odmówi (private.ac_session_lock, private.ac_lock_application).
// Strona renderowana naprawdę; atrapy tylko dla sesji (companyAccess), bazy (klient z tabelami i RPC),
// akcji oraz konfiguracji podglądu i pakietu. Dane syntetyczne.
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

const RECRUITMENT_CLOSED = 'Rekrutacja jest wstrzymana lub zamknięta.';
const POSITION_ARCHIVED = 'Stanowisko jest zarchiwizowane.';
const SESSION_NOTE = 'W tej sesji nie można teraz niczego zapisać ani zmienić.';
const PLANNING_NOTE = 'Nie można teraz zaplanować sesji.';
const OWNER_PLANS = 'Sesję planuje właściciel firmy.';
const NO_SESSION_OWNER_ROLE = 'Dla tej rekrutacji nie zaplanowano jeszcze sesji. Sesję planuje właściciel firmy.';
const LINK_TEXT = 'Oddaj swój niezależny arkusz';
const PLAIN_TEXT = 'Twój niezależny arkusz nie został oddany.';
const CSV = 'Pobierz CSV';
const REPORT = '<h2>Raport sesji</h2>';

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

/** Minimalny klient: tabele z filtrami eq/in/is, RPC sesji i nazw; bez prawdziwej bazy. */
function fakeClient({ status, recruitment, position, role }) {
  const user = role === 'owner' ? { id: ids.owner } : { id: ids.recruiter };
  const data = {
    company_members: [{ company_id: companyId, user_id: ids.recruiter, role: 'recruiter', created_at: '2026-11-01T00:00:00+00:00' }],
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: recruitment }],
    positions: [{ id: positionId, company_id: companyId, status: position }],
    applications: [
      { id: ids.applicationA, company_id: companyId, recruitment_id: ids.recruitment, candidate_id: candidateA, status: 'in_progress' },
      { id: ids.applicationB, company_id: companyId, recruitment_id: ids.recruitment, candidate_id: candidateB, status: 'in_progress' },
    ],
    candidates: [
      { id: candidateA, company_id: companyId, first_name: 'Anna', last_name: 'Syntetyczna' },
      { id: candidateB, company_id: companyId, first_name: 'Beata', last_name: 'Testowa' },
    ],
    recruitment_shortlist_entries: [ids.applicationA, ids.applicationB].map(application_id => ({
      company_id: companyId, recruitment_id: ids.recruitment, application_id, removed_at: null })),
    latest_exercise_definitions: [],
  };
  const query = table => {
    const filters = [];
    const rows = () => (data[table] ?? []).filter(row => filters.every(([column, test]) => test(row[column])));
    const builder = {
      select: () => builder, order: () => builder, limit: () => builder,
      gt: (column, value) => { filters.push([column, cell => cell > value]); return builder; },
      eq: (column, value) => { filters.push([column, cell => cell === value]); return builder; },
      in: (column, values) => { filters.push([column, cell => values.includes(cell)]); return builder; },
      is: (column, value) => { filters.push([column, cell => (cell ?? null) === value]); return builder; },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve, reject) => Promise.resolve({ data: rows(), error: null }).then(resolve, reject),
    };
    return builder;
  };
  return {
    from: query,
    async rpc(name) {
      if (name === 'ac_session_find') return { data: status === 'none' ? null : ids.session, error: null };
      if (name === 'ac_session_read') return { data: sessionPayload({ status }), error: null };
      if (name === 'ac_assessor_display_names') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      throw new Error(`unexpected rpc ${name}`);
    },
    user,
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

async function render({ role = 'owner', state = 'open', recruitment = 'open', position = 'active' } = {}) {
  const client = fakeClient({ status: state, recruitment, position, role });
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
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

const count = (html, text) => html.split(text).length - 1;

const closedCases = [
  { name: 'rekrutacja wstrzymana', recruitment: 'paused', position: 'active', reason: RECRUITMENT_CLOSED },
  { name: 'rekrutacja zamknięta', recruitment: 'closed', position: 'active', reason: RECRUITMENT_CLOSED },
  { name: 'stanowisko zarchiwizowane', recruitment: 'open', position: 'archived', reason: POSITION_ARCHIVED },
];
const states = ['none', 'draft', 'open', 'closed'];

// Matrix: sesja (brak, szkic, otwarta, zamknięta) × powód procesu × rola. Bez żadnego formularza.
for (const state of states) for (const closed of closedCases) for (const role of ['owner', 'recruiter']) {
  test(`${role}, ${closed.name}, sesja ${state}: powód, bez formularzy`, async () => {
    const html = await render({ role, state, recruitment: closed.recruitment, position: closed.position });
    assert.equal(count(html, '<form'), 0, 'żaden formularz przy zamkniętym procesie');
    assert.ok(!html.includes('Zamknij sesję') && !html.includes('Otwórz sesję') && !html.includes('Zaplanuj sesję'));
    if (state === 'closed') {
      assert.equal(count(html, closed.reason), 0, 'zamknięta sesja: bez powodu');
      assert.ok(!html.includes(SESSION_NOTE) && !html.includes(PLANNING_NOTE));
    } else if (state === 'none') {
      assert.equal(count(html, closed.reason), 1);
      assert.ok(html.includes(`<p role="status">Dla tej rekrutacji nie zaplanowano jeszcze sesji. ${closed.reason} ${PLANNING_NOTE}</p>`), html);
      assert.ok(!html.includes(OWNER_PLANS), 'nie ma zdania „Sesję planuje właściciel firmy”');
      assert.ok(!html.includes(CSV) && !html.includes(REPORT), 'bez sesji nie ma CSV ani raportu');
    } else {
      assert.equal(count(html, closed.reason), 1);
      const note = `<p role="status">${closed.reason} ${SESSION_NOTE}</p>`;
      assert.ok(html.includes(note), html);
      assert.ok(html.indexOf(note) < html.indexOf(CSV), 'uwaga tuż pod statusem, przed linkiem CSV');
      assert.ok(html.includes(CSV) && html.includes(REPORT), 'raport i CSV są, gdy sesja istnieje');
      assert.ok(!html.includes(LINK_TEXT) && html.includes(PLAIN_TEXT), 'oddanie arkusza niedostępne w zamkniętym procesie');
    }
  });
}

test('proces otwarty, właściciel, sesja otwarta: bez powodu, zamknięcie dostępne', async () => {
  const html = await render({ role: 'owner', state: 'open' });
  for (const text of [RECRUITMENT_CLOSED, POSITION_ARCHIVED, SESSION_NOTE, PLANNING_NOTE]) assert.ok(!html.includes(text), text);
  assert.ok(html.includes('>Zamknij sesję</button>'));
  assert.ok(html.includes(`>${LINK_TEXT}</a>`), 'arkusz własny do oddania w procesie otwartym');
  assert.ok(!html.includes(PLAIN_TEXT));
});

test('proces otwarty, właściciel, szkic: formularze szkicu zostają', async () => {
  const html = await render({ role: 'owner', state: 'draft' });
  assert.ok(html.includes('>Otwórz sesję</button>'));
  assert.ok(html.includes('>Usuń ostatni etap</button>'));
  assert.ok(!html.includes(SESSION_NOTE));
});

test('proces otwarty, właściciel, bez sesji: formularz planowania', async () => {
  const html = await render({ role: 'owner', state: 'none' });
  assert.ok(html.includes('<h2>Zaplanuj sesję</h2>'));
  assert.ok(html.includes('>Utwórz sesję</button>'));
  assert.ok(!html.includes(PLANNING_NOTE) && !html.includes(OWNER_PLANS));
});

test('proces otwarty, rekruter, bez sesji: dotychczasowe zdanie', async () => {
  const html = await render({ role: 'recruiter', state: 'none' });
  assert.ok(html.includes(`<p>${NO_SESSION_OWNER_ROLE}</p>`), html);
  assert.ok(!html.includes(PLANNING_NOTE));
  assert.equal(count(html, '<form'), 0);
});

test('proces otwarty, rekruter, sesja otwarta: bez powodu i bez zamknięcia', async () => {
  const html = await render({ role: 'recruiter', state: 'open' });
  assert.ok(!html.includes('>Zamknij sesję</button>'));
  assert.ok(!html.includes(SESSION_NOTE));
  assert.ok(html.includes(CSV));
});

test('sesja zamknięta: link oddania zostaje jak dotąd', async () => {
  const html = await render({ role: 'owner', state: 'closed' });
  assert.ok(html.includes(`>${LINK_TEXT}</a>`));
  assert.ok(!html.includes(SESSION_NOTE));
});

test('sesja otwarta: link oddania w procesie otwartym, a przy wstrzymanej rekrutacji zwykły tekst', async () => {
  const open = await render({ role: 'recruiter', state: 'open', recruitment: 'open', position: 'active' });
  assert.ok(open.includes(`>${LINK_TEXT}</a>`));
  const paused = await render({ role: 'recruiter', state: 'open', recruitment: 'paused', position: 'active' });
  assert.ok(!paused.includes(LINK_TEXT) && paused.includes(PLAIN_TEXT));
});
