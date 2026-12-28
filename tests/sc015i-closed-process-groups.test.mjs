// ROADMAP R2 SC-015i (issue #751): zapisana grupa preselekcji zakończonego procesu mówi, dlaczego nie da
// się zrobić nowej analizy, zamiast o nią prosić. Dane fikcyjne. Strona rekrutacji, strona paczki, raport
// i CSV działają naprawdę; klient to atrapa w kształcie PostgREST (filtry, kolumny, limit wierszy, błędy).
// To nie jest dowód RLS. Ranking wpisujemy ręcznie tak, jak liczy go baza
// (20261009081908_screening_ranking_shortlist.sql): po zamknięciu procesu powód to `stale`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { bulkProgressCore } from '../lib/cv-bulk-actions.ts';
import { loadScreeningReport } from '../lib/screening-report-source.ts';
import { screeningReportCsv } from '../lib/screening-report.ts';
import { analysis, application, company, fixture, recruitment, timestamp, uuid } from './helpers/screening-report-fixture.mjs';

// Oczekiwane zdania wpisane ręcznie, nie wzięte z implementacji.
const TODAY = 'Wynik nieaktualny — wymaga ponownej analizy';
const UNREVIEWED = 'Wynik aktualny — punkty pokażemy po sprawdzeniu przez człowieka';
const CLOSED = {
  application: 'Wynik nieaktualny. Zgłoszenie jest zakończone lub wycofane. Nowej analizy nie można teraz uruchomić.',
  recruitment: 'Wynik nieaktualny. Rekrutacja jest wstrzymana lub zamknięta. Nowej analizy nie można teraz uruchomić.',
  position: 'Wynik nieaktualny. Stanowisko jest zarchiwizowane. Nowej analizy nie można teraz uruchomić.',
};
// Statusy z typów bazy: nowy status od razu trafia do testu.
const types = readFileSync(new URL('../lib/supabase/database.types.ts', import.meta.url), 'utf8');
const statusesWith = marker => {
  const union = [...types.matchAll(/\bstatus: ((?:"\w+"(?: \| )?)+);/g)].map(m => m[1].match(/\w+/g)).filter(s => s.includes(marker));
  assert.ok(union.length, `brak statusów z „${marker}”`);
  return union[0];
};
const APPLICATION_STATUSES = statusesWith('withdrawn');
const RECRUITMENT_STATUSES = statusesWith('paused');
const POSITION_STATUSES = statusesWith('archived');
assert.deepEqual([...APPLICATION_STATUSES].sort(), ['hired', 'in_progress', 'new', 'rejected', 'withdrawn']);
assert.deepEqual([...RECRUITMENT_STATUSES].sort(), ['closed', 'draft', 'open', 'paused']);
assert.deepEqual([...POSITION_STATUSES].sort(), ['active', 'archived', 'draft']);

const batch = uuid(20), changed = uuid(30), neighbour = uuid(31), unreviewed = uuid(32);
const NAMES = { [application]: 'Celina Aktualna', [changed]: 'Zenon Badany', [neighbour]: 'Sara Sąsiednia', [unreviewed]: 'Nina Niesprawdzona' };
const POINTS = { [application]: 71, [changed]: 82, [neighbour]: 83, [unreviewed]: 84 };
const analysisOf = id => id === application ? analysis : uuid(Number(id.slice(-4)) + 100);

// Cztery zgłoszenia: aktualne po ocenie człowieka, dwa ze zmienionym CV i jedno bez oceny człowieka.
function scenario({ applicationStatus = 'new', recruitmentStatus = 'open', positionStatus = 'active' } = {}) {
  const data = fixture();
  const processOpen = ['draft', 'open'].includes(recruitmentStatus) && positionStatus !== 'archived';
  data.recruitments[0].status = recruitmentStatus;
  data.positions[0].status = positionStatus;
  const outdated = { analysis_id: null, review_id: null, rank: null, rankable: false, eligibility_reason: 'stale', raw_score: null,
    coverage: null, total_criteria: 0, known_criteria: 0, meets_count: 0, suggested_shortlist: false };
  const base = data.get_screening_ranking[0];
  for (const id of [changed, neighbour, unreviewed]) {
    data.applications.push({ ...data.applications[0], id, status: id === changed ? applicationStatus : 'in_progress' });
    data.get_screening_ranking.push({ ...base, ...outdated, application_id: id,
      ...(id === unreviewed && processOpen ? { eligibility_reason: 'no_human_review', analysis_id: analysisOf(id) } : {}) });
  }
  // Każde zgłoszenie ma kandydata, jak w bazie (klucz obcy): strona rekrutacji zgłasza brakującego jako błąd odczytu.
  data.applications.forEach((a, n) => { a.candidate_id = uuid(60 + n); });
  data.candidates = data.applications.map(a => ({ id: a.candidate_id, company_id: company, first_name: 'Osoba', last_name: 'Z listy' }));
  if (!processOpen) Object.assign(base, outdated);
  const ids = Object.keys(NAMES);
  data.get_preselection_groups = ids.map(id => ({ application_id: id, candidate_id: uuid(60), candidate_name: NAMES[id], has_phone: true,
    group_key: 'passed', source: 'auto', raw_score: POINTS[id], coverage: 0.93, updated_at: timestamp,
    application_status: data.applications.find(a => a.id === id).status, analysis_id: analysisOf(id) }));
  data.cv_bulk_batch_status = { batch: { id: batch, recruitment_id: recruitment, status: 'completed', declared_files: ids.length,
    reserved_slots: ids.length, completed_at: timestamp },
  items: ids.map((id, n) => ({ id: uuid(200 + n), position: n + 1, file_name: `cv${n}.pdf`, phase: 'done', error_reason: null, ocr_used: false,
    application_id: id, candidate_name: NAMES[id], has_phone: true, group_key: 'passed', raw_score: POINTS[id],
    duplicate_of_application: null, group_analysis_id: analysisOf(id) })) };
  return data;
}

const SCALAR = new Set(['get_preselection_groups', 'cv_bulk_batch_status']);
/** cap: największa liczba wierszy, jaką odda jedna odpowiedź; fail: tabela, której odczyt się nie udaje. */
function clientFor(data, { cap = 1000, fail = null } = {}) {
  const reads = [];
  const query = (name, args) => {
    const q = { name, args, columns: '*', eq: {}, in: {}, gt: {}, orders: [], from: 0, to: Infinity, single: false };
    const chain = {
      select(columns = '*') { q.columns = columns; return this; },
      eq(key, value) { q.eq[key] = value; return this; },
      in(key, values) { q.in[key] = values; return this; },
      gt(key, value) { q.gt[key] = value; return this; },
      is(key, value) { q.eq[key] = value; return this; },
      order(key, options) { q.orders.push([key, options?.ascending === false ? -1 : 1]); return this; },
      limit(n) { q.to = q.from + n - 1; return this; },
      range(from, to) { q.from = from; q.to = to; return this; },
      maybeSingle() { q.single = true; return this; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          reads.push(q);
          if (fail && fail(q)) return { data: null, error: { code: 'XX000', message: 'SECRET' } };
          if (SCALAR.has(name)) return { data: structuredClone(data[name]), error: null };
          let rows = (data[name] ?? []).filter(row => Object.entries(q.eq).every(([k, v]) => row[k] === v)
            && Object.entries(q.in).every(([k, v]) => v.includes(row[k])) && Object.entries(q.gt).every(([k, v]) => row[k] > v));
          rows.sort((a, b) => {
            for (const [k, sign] of q.orders) if (a[k] !== b[k]) return a[k] < b[k] ? -sign : sign;
            return 0;
          });
          rows = rows.slice(q.from, Math.min(q.to + 1, q.from + cap));
          if (q.columns !== '*') rows = rows.map(row => Object.fromEntries(q.columns.split(',').map(key => [key, row[key]])));
          return { data: structuredClone(q.single ? rows[0] ?? null : rows), error: null };
        }).then(resolve, reject);
      },
    };
    return chain;
  };
  return { reads, auth: { getUser: async () => ({ data: { user: { id: uuid(50) } }, error: null }) },
    from: name => query(name), rpc: (name, args) => query(name, args) };
}

const ROOT = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
function load(file, client) {
  const absolute = fileURLToPath(new URL('../' + ROOT + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  const mocks = {
    'next/link': { __esModule: true, default: ({ children, href }) => createElement('a', { href }, children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    './assessment-forms': { StageForm: () => null, StageControls: () => null },
    './recruitment-forms': { RecruitmentNameForm: () => null, RecruitmentStatusForm: () => null },
    './actions': { movePreselectionGroup: async () => ({}) },
    '../actions': { bulkProgress: async () => null },
  };
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = name => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (name.endsWith('/company-access')) return { companyAccess: async id => {
      assert.equal(id, company); return { client, canEdit: false };
    } };
    if (name.endsWith('/submit-button')) return { SubmitButton: () => null };
    if (name.endsWith('.module.css')) return { __esModule: true, default: {} };
    if (name.includes('/lib/')) return req(name + '.ts');
    if (name === './bulk/groups') return load('bulk/groups.tsx', client);
    if (name === './progress') return load('bulk/[batchId]/progress.tsx', client);
    return req(name);
  };
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}
const html = element => renderToStaticMarkup(element).replace(/<!-- -->/g, '');
const params = extra => ({ params: Promise.resolve({ companyId: company, recruitmentId: recruitment, ...extra }) });
const renderRecruitment = async client => html(await load('page.tsx', client).default(params()));
const renderBatch = async client => html(await load('bulk/[batchId]/page.tsx', client).default(params({ batchId: batch })));
const poll = client => bulkProgressCore({ access: async () => ({ client, canEdit: false }), pump: async () => {}, aiEnabled: () => true },
  company, recruitment, batch);

/** Wiersz (li albo tr) kandydata jako zwykły tekst. */
function rowOf(page, name) {
  const rows = page.split(/<(?:li|tr)>/).filter(part => part.includes(`>${name}<`));
  assert.equal(rows.length, 1, `jeden wiersz: ${name}`);
  return rows[0].split(/<\/(?:li|tr)>/)[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
}

/** Każde miejsce, które pokazuje zapisane grupy: nazwa → (id zgłoszenia → tekst wiersza). */
async function everywhere(data, options) {
  const recruitmentPage = await renderRecruitment(clientFor(data, options));
  const batchPage = await renderBatch(clientFor(data, options));
  const polled = await poll(clientFor(data, options));
  const { BatchProgress } = load('bulk/[batchId]/progress.tsx', null);
  const polledPage = html(createElement(BatchProgress, { companyId: company, recruitmentId: recruitment, batchId: batch, initial: polled, billingHref: '/b' }));
  const report = await loadScreeningReport(clientFor(data, options), company, recruitment);
  const reportPage = html(createElement(load('report/report-view.tsx', null).ScreeningReportView, { report, basePath: '/r' }));
  const csv = screeningReportCsv(report);
  const csvGroups = csv.slice(csv.indexOf('Preselekcja automatyczna')).split('\r\n');
  return {
    'strona rekrutacji': id => rowOf(recruitmentPage, NAMES[id]),
    'strona paczki': id => rowOf(batchPage, NAMES[id]),
    'odświeżanie paczki': id => rowOf(polledPage, NAMES[id]),
    raport: id => rowOf(reportPage, NAMES[id]),
    CSV: id => csvGroups.find(line => line.startsWith(`"${id}"`)),
  };
}

const CLOSED_TEXTS = Object.values(CLOSED);
async function check(data, expected, label, options) {
  for (const [place, row] of Object.entries(await everywhere(data, options))) {
    for (const [id, text] of Object.entries(expected)) {
      const line = row(id), where = `${label} / ${place} / ${NAMES[id]}: ${line}`;
      if (text) assert.ok(line.includes(text), where);
      for (const other of [TODAY, UNREVIEWED, ...CLOSED_TEXTS]) if (other !== text) assert.ok(!line.includes(other), where);
      // Punkty nieaktualnej i niesprawdzonej grupy są ukryte jak dotąd; aktualnej — widoczne.
      assert.equal(new RegExp(`\\b${POINTS[id]}\\b`).test(line.replace(id, '')), text === null, where);
    }
  }
}

const openExpected = { [application]: null, [changed]: TODAY, [neighbour]: TODAY, [unreviewed]: UNREVIEWED };
const allSay = text => Object.fromEntries(Object.keys(NAMES).map(id => [id, text]));

test('SC-015i: otwarty proces ze zmienionym CV — tekst jak dotąd, na ekranach i w CSV', async () => {
  for (const recruitmentStatus of ['draft', 'open']) for (const positionStatus of ['draft', 'active']) for (const applicationStatus of ['new', 'in_progress']) {
    await check(scenario({ recruitmentStatus, positionStatus, applicationStatus }), openExpected, `${recruitmentStatus}/${positionStatus}/${applicationStatus}`);
  }
});

test('SC-015i: rekrutacja wstrzymana albo zamknięta — powód zamiast prośby o analizę', async () => {
  const closed = RECRUITMENT_STATUSES.filter(s => !['draft', 'open'].includes(s));
  assert.equal(closed.length, 2);
  for (const recruitmentStatus of closed) await check(scenario({ recruitmentStatus }), allSay(CLOSED.recruitment), recruitmentStatus);
});

test('SC-015i: stanowisko zarchiwizowane — powód zamiast prośby o analizę', async () => {
  await check(scenario({ positionStatus: 'archived' }), allSay(CLOSED.position), 'archived');
});

test('SC-015i: zakończone zgłoszenie w otwartej rekrutacji — powód tylko w jego wierszu', async () => {
  const closed = APPLICATION_STATUSES.filter(s => !['new', 'in_progress'].includes(s));
  assert.equal(closed.length, 3);
  for (const applicationStatus of closed) {
    await check(scenario({ applicationStatus }), { ...openExpected, [changed]: CLOSED.application }, applicationStatus);
  }
});

test('SC-015i: kolejność powodów — zgłoszenie, rekrutacja, stanowisko', async () => {
  await check(scenario({ applicationStatus: 'withdrawn', recruitmentStatus: 'closed', positionStatus: 'archived' }),
    { ...allSay(CLOSED.recruitment), [changed]: CLOSED.application }, 'wszystko zamknięte');
});

test('SC-015i: statusy czytane tylko w obrębie firmy i rekrutacji, i tylko dla nieaktualnych grup', async () => {
  const client = clientFor(scenario({ applicationStatus: 'withdrawn' }));
  await poll(client);
  const positions = client.reads.filter(q => q.name === 'positions');
  assert.deepEqual(positions.map(q => q.eq), [{ company_id: company, id: uuid(9) }]);
  const applications = client.reads.filter(q => q.name === 'applications');
  assert.deepEqual(applications.map(q => [q.columns, q.eq, q.in]),
    [['id,status', { company_id: company, recruitment_id: recruitment }, { id: [changed, neighbour] }]]);
  // Bez nieaktualnych grup nie ma dodatkowych odczytów.
  const current = scenario();
  current.cv_bulk_batch_status.items = current.cv_bulk_batch_status.items.filter(i => i.application_id === application);
  const quiet = clientFor(current);
  assert.equal((await poll(quiet)).items[0].group_state, 'current');
  assert.ok(!quiet.reads.some(q => ['positions', 'applications'].includes(q.name)));
});

test('SC-015i: ponad limit wierszy jednej odpowiedzi — każdy wiersz paczki ma właściwy powód', async () => {
  const data = scenario();
  const many = Array.from({ length: 230 }, (_, n) => uuid(5000 + n));
  data.applications.push(...many.map((id, n) => ({ ...data.applications[0], id, status: n % 2 ? 'rejected' : 'new' })));
  data.get_screening_ranking = many.map(id => ({ application_id: id, analysis_id: null, eligibility_reason: 'stale' }));
  data.cv_bulk_batch_status.items = many.map(id => ({ application_id: id, group_key: 'passed', group_analysis_id: uuid(1) }));
  const { items } = await poll(clientFor(data, { cap: 100 }));
  assert.deepEqual(items.map(i => i.closed_notice), many.map((_, n) => n % 2 ? CLOSED.application : undefined));
});

test('SC-015i: nieudany albo niepełny odczyt statusu nie wraca po cichu do starego tekstu', async () => {
  const data = scenario({ recruitmentStatus: 'closed' });
  const positionFails = { fail: q => q.name === 'positions' };
  const statusFails = { fail: q => q.name === 'applications' && 'id' in q.in };
  await assert.rejects(renderRecruitment(clientFor(data, positionFails)), /Nie udało się wczytać stanowiska/);
  await assert.rejects(renderBatch(clientFor(data, positionFails)), /Nie udało się wczytać stanowiska/);
  await assert.rejects(renderBatch(clientFor(data, statusFails)), /Nie udało się wczytać zgłoszeń/);
  await assert.rejects(loadScreeningReport(clientFor(data, positionFails), company, recruitment), error => error.code === 'failed');
  // Odświeżanie: null znaczy „nie udało się odświeżyć” (lib/cv-bulk-poll.ts), strona zostawia ostatni wynik.
  assert.equal(await poll(clientFor(data, positionFails)), null);
  assert.equal(await poll(clientFor(data, statusFails)), null);
  data.applications = data.applications.filter(a => a.id !== neighbour);
  assert.equal(await poll(clientFor(data)), null, 'brakujący status zgłoszenia');
});
