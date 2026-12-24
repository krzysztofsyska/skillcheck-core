// R3 SC-016ad (issue #795): nazwiska na ekranie sesji Assessment Center i w jej CSV przy wielu kandydatach.
// Strona renderowana naprawdę, plik z prawdziwego exportAcSession; atrapy tylko dla sesji (companyAccess), bazy,
// akcji i konfiguracji podglądu. Dane syntetyczne.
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
const positionId = '90000000-0000-4000-8000-0000000000d1';
const pageDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-center/';
const NAMES_UNKNOWN = '<p role="alert">Nie udało się wczytać wszystkich nazwisk. Osoby bez nazwiska są podpisane „Finalista”. Odśwież stronę.</p>';
const APPLICATIONS_UNKNOWN = '<p role="alert">Nie udało się wczytać zgłoszeń.</p>';
// Założenie atrapy, nie pomiar: zapytanie z dłuższą listą identyfikatorów ma za długi adres i kończy się błędem.
const MAX_IDS = 100;

const uuid = (kind, n) => `9${kind}000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const extra = n => ({ application: uuid(1, n), candidate: uuid(2, n), first: 'Osoba', last: `Numer${n}` });
const anna = { application: ids.applicationA, candidate: uuid(3, 1), first: 'Anna', last: 'Syntetyczna' };
const beata = { application: ids.applicationB, candidate: uuid(3, 2), first: 'Beata', last: 'Testowa' };
/** `size` zgłoszeń; finaliści na końcu, czyli tam, gdzie obcina limit wierszy. */
const crowd = (size, finalists = [anna, beata]) => [...Array.from({ length: size - finalists.length }, (_, n) => extra(n + 1)), ...finalists];
const name = person => `${person.first} ${person.last}`;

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
 * Klient: filtry eq/in/is/gt, order('id'), limit; najwyżej `rowLimit` wierszy zgłoszeń i kandydatów w odpowiedzi;
 * lista dłuższa niż MAX_IDS = błąd. `fail` zwraca true dla zapytania, które ma się nie udać.
 */
function fakeClient({ people, listed, finalists, role = 'owner', state = 'open', rowLimit = 1000, fail = () => false, foreign = [] }) {
  const user = role === 'owner' ? { id: ids.owner } : { id: ids.recruiter };
  const company = person => (foreign.includes(person) ? foreignCompany : companyId);
  const data = {
    companies: [{ id: companyId, owner_id: ids.owner }],
    company_members: [{ company_id: companyId, user_id: ids.recruiter, role: 'recruiter', created_at: '2026-11-01T00:00:00+00:00' }],
    recruitments: [{ id: ids.recruitment, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: 'open' }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    applications: people.map(p => ({ id: p.application, company_id: companyId, recruitment_id: ids.recruitment, candidate_id: p.candidate, status: 'new' })),
    candidates: people.map(p => ({ id: p.candidate, company_id: company(p), first_name: p.first, last_name: p.last })),
    recruitment_shortlist_entries: listed.map(p => ({ company_id: companyId, recruitment_id: ids.recruitment, application_id: p.application, removed_at: null })),
    latest_exercise_definitions: [],
  };
  const reads = [], audits = [];
  const query = table => {
    const read = { table, columns: '', filters: {} }, tests = [];
    let ordered = false, limit = Infinity;
    const result = () => {
      reads.push(read);
      if ((read.filters.id?.length > MAX_IDS && Array.isArray(read.filters.id)) || fail(read)) return { data: null, error: { code: 'XX000', message: 'read failed' } };
      const rows = data[table].filter(row => tests.every(check => check(row)));
      if (ordered) rows.sort((a, b) => (a.id < b.id ? -1 : 1));
      return { data: rows.slice(0, Math.min(limit, ['applications', 'candidates'].includes(table) ? rowLimit : Infinity)), error: null };
    };
    const builder = {
      select: columns => { read.columns = columns; return builder; },
      order: column => { ordered = column === 'id'; return builder; },
      limit: value => { limit = value; return builder; },
      gt: (column, value) => { tests.push(row => row[column] > value); return builder; },
      eq: (column, value) => { read.filters[column] = value; tests.push(row => row[column] === value); return builder; },
      in: (column, values) => { read.filters[column] = values; tests.push(row => values.includes(row[column])); return builder; },
      is: (column, value) => { tests.push(row => (row[column] ?? null) === value); return builder; },
      maybeSingle: async () => { const { data: rows, error } = result(); return { data: rows?.[0] ?? null, error }; },
      then: (resolve, reject) => Promise.resolve(result()).then(resolve, reject),
    };
    return builder;
  };
  const payload = sessionPayload({ status: state });
  payload.finalists = payload.finalists.slice(0, finalists.length);
  return {
    from: query, user, reads, audits,
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    async rpc(rpc, args) {
      if (rpc === 'ac_session_find') return { data: ids.session, error: null };
      if (rpc === 'ac_session_read') return { data: payload, error: null };
      if (rpc === 'ac_assessor_display_names') return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
      if (rpc === 'record_assessment_center_session_export') { audits.push(args); return { data: uuid(4, 1), error: null }; }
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

const setup = ({ people, finalists = [anna, beata], listed = finalists, ...rest }) => ({ people, finalists, listed, ...rest });

async function render(options) {
  const { role = 'owner' } = options;
  const client = fakeClient(setup(options));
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
  const options_ = Array.from(select.matchAll(/<option value="([^"]+)"[^>]*>([^<]*)</g), match => [match[1], match[2]]);
  const headings = (html.match(/<article>.*?<\/article>/gs) ?? []).map(article => article.match(/<h3>(.*?)<\/h3>/s)?.[1]);
  return { html, options: options_, headings, reads: client.reads };
}

async function exportCsv(options) {
  const client = fakeClient(setup(options));
  const response = await acSessionExport.exportAcSession(client, { companyId, recruitmentId: ids.recruitment }, { enabled: true });
  return { status: response.status, text: await response.text(), audits: client.audits, reads: client.reads };
}
const nameReads = reads => reads.filter(read => read.table === 'candidates' || (read.table === 'applications' && read.columns.includes('candidate_id')));
const onlyNames = read => read.table === 'candidates';
const onlyApplications = read => read.table === 'applications' && read.columns.includes('candidate_id');

for (const size of [1, 51, 450]) {
  const finalists = size === 1 ? [anna] : [anna, beata];
  const people = crowd(size, finalists);
  test(`${size} zgłoszeń: ekran pokazuje nazwiska finalistów i osoby z shortlisty`, async () => {
    const listed = [...people.slice(0, Math.min(1, size - finalists.length)), ...finalists];
    const { html, headings, options, reads } = await render({ people, finalists, listed });
    assert.equal(headings.length, finalists.length);
    finalists.forEach((person, index) => assert.ok(headings[index].includes(name(person)), headings[index]));
    assert.deepEqual(options, size === 1 ? [] : [[people[0].application, name(people[0])]]);
    assert.ok(!html.includes(NAMES_UNKNOWN));
    assert.ok(nameReads(reads).length > 0 && nameReads(reads).every(read => read.filters.company_id === companyId));
  });
  test(`${size} zgłoszeń: CSV ma nazwiska finalistów i jeden wpis o pobraniu`, async () => {
    const { status, text, audits, reads } = await exportCsv({ people, finalists });
    assert.equal(status, 200);
    for (const person of finalists) assert.ok(text.includes(`"${name(person)}"`));
    assert.ok(!text.includes('"Finalista";"9'), 'żadna osoba nie jest podpisana etykietą zastępczą');
    assert.equal(audits.length, 1);
    assert.ok(nameReads(reads).every(read => read.filters.company_id === companyId));
  });
}

test('limit wierszy niższy niż paczka: żadne nazwisko nie znika, na ekranie i w CSV', async () => {
  const people = crowd(80), listed = people;
  for (const rowLimit of [1, 7]) {
    const { html, headings, options } = await render({ people, listed, rowLimit, role: 'owner' });
    assert.ok(headings[0].includes(name(anna)) && headings[1].includes(name(beata)));
    assert.deepEqual(options.map(([, label]) => label), people.slice(0, -2).map(name));
    assert.ok(!html.includes(NAMES_UNKNOWN));
    const csv = await exportCsv({ people, rowLimit });
    assert.equal(csv.status, 200);
    assert.ok(csv.text.includes(`"${name(anna)}"`) && csv.text.includes(`"${name(beata)}"`));
  }
});

test('nieudany odczyt nazwisk: ekran mówi to raz, sesja zostaje widoczna', async () => {
  const { html, headings } = await render({ people: crowd(3), fail: onlyNames });
  assert.equal(html.split(NAMES_UNKNOWN).length - 1, 1);
  assert.equal(headings.length, 2);
  assert.ok(!html.includes(APPLICATIONS_UNKNOWN));
});

test('nieudany odczyt nazwisk: CSV odmawia, bez pliku i bez wpisu o pobraniu', async () => {
  const { status, text, audits } = await exportCsv({ people: crowd(3), fail: onlyNames });
  assert.equal(status, 500);
  assert.equal(JSON.parse(text).error, 'failed');
  assert.deepEqual(audits, []);
});

test('nieudana druga paczka nazwisk: wczytane nazwiska zostają, ekran mówi o brakujących', async () => {
  const people = crowd(80);
  const last = people[77];
  const { html, headings, options } = await render({ people, listed: people, fail: read => onlyNames(read) && read.filters.id.includes(last.candidate) });
  assert.equal(html.split(NAMES_UNKNOWN).length - 1, 1);
  assert.ok(headings[0].includes(name(anna)) && headings[1].includes(name(beata)));
  assert.deepEqual(options[0], [people[0].application, name(people[0])]);
  assert.deepEqual(options.at(-1), [last.application, 'Finalista']);
});

test('nieudany odczyt zgłoszeń, także w drugiej paczce: osobny komunikat; CSV odmawia bez wpisu', async () => {
  const people = crowd(80);
  for (const fail of [onlyApplications, read => onlyApplications(read) && (read.filters.id ?? [people[77].application]).includes(people[77].application)]) {
    const { html } = await render({ people, listed: people, fail });
    assert.ok(html.includes(APPLICATIONS_UNKNOWN) && !html.includes(NAMES_UNKNOWN));
  }
  const csv = await exportCsv({ people, fail: onlyApplications });
  assert.equal(csv.status, 500);
  assert.deepEqual(csv.audits, []);
});

test('osoby o tym samym imieniu i nazwisku: etykiety jak dotąd, każda przy swoim zgłoszeniu', async () => {
  const twin = { ...extra(1), first: anna.first, last: anna.last };
  const people = [twin, extra(2), anna, beata];
  const { headings, options } = await render({ people, listed: people });
  assert.deepEqual(options, [[twin.application, name(anna)], [extra(2).application, name(extra(2))]]);
  assert.ok(headings[0].includes(name(anna)) && headings[1].includes(name(beata)));
});

test('dane innej firmy: jej nazwisko nie trafia na ekran ani do CSV, a brak nazwiska jest powiedziany', async () => {
  const people = crowd(3);
  const { html, headings } = await render({ people, foreign: [beata] });
  assert.ok(headings[0].includes(name(anna)));
  assert.ok(!html.includes(name(beata)) && html.includes(NAMES_UNKNOWN));
  const csv = await exportCsv({ people, foreign: [beata] });
  assert.equal(csv.status, 500);
  assert.ok(!csv.text.includes(name(beata)));
  assert.deepEqual(csv.audits, []);
});

test('czytane są tylko nazwiska osób, które ekran pokazuje; CSV i rekruter czytają samych finalistów', async () => {
  const people = crowd(450), listed = [people[0], anna, beata];
  const read = reads => Array.from(new Set(reads.filter(onlyNames).flatMap(r => r.filters.id))).sort();
  const sorted = list => list.map(person => person.candidate).sort();
  assert.deepEqual(read((await render({ people, listed })).reads), sorted(listed));
  for (const reads of [(await render({ people, listed, role: 'recruiter' })).reads, (await render({ people, listed, state: 'closed' })).reads, (await exportCsv({ people, listed })).reads]) {
    assert.deepEqual(read(reads), sorted([anna, beata]));
  }
});
