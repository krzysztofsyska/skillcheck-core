// R3 SC-016af (issue #804): shortlista i statusy zgłoszeń na ekranie sesji Assessment Center przy kilkuset osobach.
// Strona renderowana naprawdę; atrapy tylko dla sesji (companyAccess), bazy, akcji i konfiguracji podglądu. Dane syntetyczne.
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
const foreignCompany = '90000000-0000-4000-8000-0000000000c2';
const foreignRecruitment = '90000000-0000-4000-8000-0000000000e2';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const pageDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/';
const OFF_SHORTLIST = 'Ta osoba nie jest już na shortliście.';
const OFF_BEFORE_OPENING = 'Poza shortlistą: ';
const LIST_FAILED = '<p role="alert">Nie udało się sprawdzić shortlisty. Odśwież stronę.</p>';
const STATUS_FAILED = '<p role="alert">Nie udało się sprawdzić statusu zgłoszeń. Odśwież stronę.</p>';
const NOBODY = '<p>Na shortliście nie ma kolejnych osób do dodania.</p>';
const FINISHED = 'Zgłoszenie zakończone lub wycofane, więc nie można dodać do sesji: ';
// Założenie atrapy, nie pomiar: zapytanie z dłuższą listą identyfikatorów ma za długi adres i kończy się błędem.
const MAX_IDS = 100;

const uuid = (kind, n) => `0${kind}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (n, status = 'new') => ({ application: uuid(1, n), candidate: uuid(2, n), first: 'Osoba', last: `Numer${n}`, status });
// Identyfikatory zgłoszeń finalistów są większe niż pozostałych, więc na shortliście są w ostatnich wierszach.
const anna = { application: ids.applicationA, candidate: uuid(3, 1), first: 'Anna', last: 'Syntetyczna', status: 'new' };
const beata = { application: ids.applicationB, candidate: uuid(3, 2), first: 'Beata', last: 'Testowa', status: 'new' };
const others = size => Array.from({ length: size }, (_, n) => person(n + 1));
const name = p => `${p.first} ${p.last}`;
const option = p => [p.application, name(p)];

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
 * Klient: filtry eq/in/is/gt, order, limit; najwyżej `rowLimit` wierszy w odpowiedzi (API obcina bez błędu); lista
 * dłuższa niż MAX_IDS = błąd. `fail(rodzaj, numer odczytu tego rodzaju, odczyt)` zwraca true, gdy odczyt ma się nie udać.
 * `foreign`: wpisy shortlisty innej firmy albo rekrutacji.
 */
function fakeClient({ listed, finalists = [anna, beata], state = 'draft', role = 'owner', rowLimit = 1000, fail = () => false, foreign = [] }) {
  const user = { id: role === 'owner' ? ids.owner : ids.recruiter };
  const people = Array.from(new Set([...listed, ...finalists]));
  const own = { company_id: companyId, recruitment_id: ids.recruitment };
  const data = {
    companies: [{ id: companyId, owner_id: ids.owner }],
    company_members: [{ company_id: companyId, user_id: ids.recruiter, role: 'recruiter', created_at: '2026-11-01T00:00:00+00:00' }],
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: 'open' }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    applications: [...people.map(p => ({ ...own, id: p.application, candidate_id: p.candidate, status: p.status })),
      ...foreign.map(row => ({ company_id: row.company_id, recruitment_id: row.recruitment_id, id: row.application_id, candidate_id: uuid(2, 9999), status: 'new' }))],
    candidates: people.map(p => ({ id: p.candidate, company_id: companyId, first_name: p.first, last_name: p.last })),
    recruitment_shortlist_entries: [...foreign, ...listed.map(p => ({ ...own, application_id: p.application, removed_at: null }))],
    latest_exercise_definitions: [],
  };
  const reads = { shortlist: [], status: [] };
  const query = table => {
    const read = { columns: '', filters: {} }, tests = [];
    let order = null, limit = Infinity;
    const result = () => {
      const kind = table === 'recruitment_shortlist_entries' ? 'shortlist' : table === 'applications' && read.columns.includes('status') ? 'status' : null;
      if (kind) {
        reads[kind].push(read);
        assert.ok(reads[kind].length < 2000, `odczyt (${kind}) się nie kończy`);
        if (fail(kind, reads[kind].length, read)) return { data: null, error: { code: 'XX000', message: 'read failed' } };
      }
      if (read.filters.id?.length > MAX_IDS && Array.isArray(read.filters.id)) return { data: null, error: { code: '414', message: 'URI too long' } };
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
      in: (column, values) => { read.filters[column] = values; tests.push(row => values.includes(row[column])); return builder; },
      is: (column, value) => { read.filters[column] = value; tests.push(row => (row[column] ?? null) === value); return builder; },
      maybeSingle: async () => { const { data: rows, error } = result(); return { data: rows?.[0] ?? null, error }; },
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return builder;
  };
  const payload = sessionPayload({ status: state });
  payload.finalists = payload.finalists.slice(0, finalists.length);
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
  const select = html.match(/<select name="application">(.*?)<\/select>/s)?.[1] ?? '';
  const choices = Array.from(select.matchAll(/<option value="([^"]+)"[^>]*>([^<]*)</g), match => [match[1], match[2]]);
  return { html, choices, reads: client.reads };
}
const count = (html, text) => html.split(text).length - 1;
const noFalseAlarm = html => assert.ok(!html.includes(OFF_SHORTLIST) && !html.includes(OFF_BEFORE_OPENING), 'fałszywe „nie jest już na shortliście”');
const noFailure = html => assert.ok(!html.includes(LIST_FAILED) && !html.includes(STATUS_FAILED));

for (const state of ['draft', 'open']) {
  test(`${state}: shortlista dłuższa niż limit wierszy API, finalista w ostatnim wierszu: nadal jest na shortliście`, async () => {
    const { html, choices } = await render({ state, listed: [...others(1200), anna, beata], rowLimit: 1000 });
    noFalseAlarm(html); noFailure(html);
    assert.equal(choices.length, 1200);
  });
}

test('0 osób na shortliście: finaliści są poza nią naprawdę, a strona nie mówi o błędzie', async () => {
  const { html, choices } = await render({ listed: [] });
  assert.equal(count(html, OFF_SHORTLIST), 2);
  assert.equal(count(html, NOBODY), 1);
  assert.deepEqual(choices, []);
  noFailure(html);
});

test('1 osoba na shortliście: finalista bez ostrzeżenia, teksty jak dotąd', async () => {
  const { html, choices } = await render({ listed: [anna], finalists: [anna] });
  noFalseAlarm(html); noFailure(html);
  assert.equal(count(html, NOBODY), 1);
  assert.deepEqual(choices, []);
});

for (const size of [51, 450]) {
  test(`${size} osób na shortliście: wszystkie do wyboru w stałej kolejności, zakończone zgłoszenie z końca listy nazwane`, async () => {
    const people = others(size - 2);
    people[people.length - 1].status = 'rejected';
    const listed = [...people, anna, beata];
    for (const rows of [listed, listed.toReversed()]) {
      const { html, choices, reads } = await render({ listed: rows });
      noFalseAlarm(html); noFailure(html);
      assert.deepEqual(choices, people.slice(0, -1).map(option));
      assert.equal(count(html, `${FINISHED}${name(people.at(-1))}.`), 1);
      assert.ok(reads.status.every(read => read.filters.id.length <= 50), 'statusy w małych paczkach');
    }
  });
}

test('limit wierszy niższy niż paczka: nikt nie znika, także status finalisty', async () => {
  const people = others(80);
  people[60].status = 'withdrawn';
  const finished = { ...beata, status: 'rejected' };
  for (const rowLimit of [1, 7, 49]) {
    const { html, choices } = await render({ listed: [...people, anna, finished], finalists: [anna, finished], rowLimit });
    noFalseAlarm(html); noFailure(html);
    assert.deepEqual(choices, people.filter(p => p.status === 'new').map(option));
    assert.equal(count(html, `${FINISHED}${name(people[60])}.`), 1);
    assert.equal(count(html, 'Zgłoszenie tej osoby jest zakończone lub wycofane.'), 1);
  }
});

test('osoba naprawdę zdjęta z shortlisty jest nadal oznaczona przy długiej liście', async () => {
  const { html } = await render({ listed: [...others(450), anna] });
  assert.equal(count(html, OFF_SHORTLIST), 1);
  assert.equal(count(html, `${OFF_BEFORE_OPENING}${name(beata)}.`), 1);
});

for (const [which, failed] of [['pierwsza', 1], ['druga', 2]]) {
  test(`nieudana ${which} paczka shortlisty: istniejący komunikat, nigdy „nie jest już na shortliście”`, async () => {
    for (const state of ['draft', 'open']) {
      const { html, choices } = await render({ state, listed: [...others(450), anna, beata], fail: (kind, n) => kind === 'shortlist' && n === failed });
      assert.equal(count(html, LIST_FAILED), 1);
      noFalseAlarm(html);
      assert.ok(!html.includes(NOBODY));
      assert.deepEqual(choices, []);
    }
  });
}

test('nieudana druga paczka statusów: istniejący komunikat, wszyscy o nieznanym statusie zostają na liście', async () => {
  const people = others(120);
  people[0].status = people[60].status = 'rejected';
  const { html, choices } = await render({ listed: [...people, anna, beata],
    fail: (kind, _, read) => kind === 'status' && read.filters.id.includes(people[60].application) });
  assert.equal(count(html, STATUS_FAILED), 1);
  assert.equal(count(html, `${FINISHED}${name(people[0])}.`), 1);
  assert.deepEqual(choices, people.slice(1).map(option));
  noFalseAlarm(html);
});

test('inna firma i inna rekrutacja w danych: ich osób nie ma na liście, a każdy odczyt ma oba filtry', async () => {
  const people = others(120);
  const foreign = Array.from({ length: 240 }, (_, n) => ({ application_id: uuid(1, 1000 + n), removed_at: null,
    company_id: n % 2 ? foreignCompany : companyId, recruitment_id: n % 2 ? ids.recruitment : foreignRecruitment }));
  // Beata jest na shortliście tylko w innej rekrutacji i innej firmie: to nie czyni jej osobą z tej shortlisty.
  foreign.push({ ...foreign[0], application_id: beata.application }, { ...foreign[1], application_id: beata.application });
  const { html, choices, reads } = await render({ listed: [...people, anna], foreign });
  assert.deepEqual(choices, people.map(option));
  assert.equal(count(html, OFF_SHORTLIST), 1);
  assert.ok(reads.shortlist.length > 1 && reads.status.length > 1);
  for (const read of [...reads.shortlist, ...reads.status]) {
    assert.equal(read.filters.company_id, companyId);
    assert.equal(read.filters.recruitment_id, ids.recruitment);
  }
  for (const read of reads.shortlist) assert.deepEqual([read.columns, read.filters.removed_at], ['application_id', null]);
});

test('sesja zamknięta nie czyta shortlisty ani statusów; rekruter czyta statusy samych finalistów', async () => {
  const listed = [...others(60), anna, beata];
  const closed = await render({ state: 'closed', listed });
  assert.deepEqual([closed.reads.shortlist.length, closed.reads.status.length], [0, 0]);
  const { html, reads } = await render({ role: 'recruiter', listed });
  noFalseAlarm(html);
  assert.deepEqual(reads.status.map(read => read.filters.id), [[anna.application, beata.application]]);
});
