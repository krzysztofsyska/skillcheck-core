// ROADMAP R2 SC-015g (issue #745): raport kandydata wycofanego zgłoszenia nie pokazuje linku do CSV
// (zamiast tego zdanie, że plik nie może być pobrany), bo pobranie i tak kończy się 403.
// Strona raportu renderowana naprawdę; ładowanie raportu i sekcje są atrapami. Funkcje z
// lib/candidate-report-export.ts są prawdziwe. Atrapa klienta honoruje filtry eq i wybór kolumn.
// Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as candidateReport from '../lib/candidate-report.ts';
import * as candidateReportExport from '../lib/candidate-report-export.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as screeningClosed from '../lib/screening-closed.ts';

const id = digit => `${digit.repeat(8)}-1111-4222-8333-444444444444`;
const ids = {
  company: id('a'),
  otherCompany: id('b'),
  recruitmentA: id('c'),
  recruitmentB: id('d'),
  positionA: id('e'),
  positionB: id('f'),
  user: id('9'),
  owner: id('8'),
  anna: id('1'),
  jan: id('2'),
  appAnnaA: id('3'),
  appAnnaB: id('4'),
  appJanA: id('5'),
  appOtherCompany: id('6'),
};
const L = '../../../../../../../../lib/';
const PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/report/page.tsx';
const base = `/dashboard/${ids.company}`;
const exportHref = application => `${base}/recruitments/${ids.recruitmentA}/applications/${application}/report/export`;
const route = { companyId: ids.company, recruitmentId: ids.recruitmentA, applicationId: ids.appAnnaA };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

// Dane fikcyjne. Anna ma zgłoszenie w rekrutacji A (status zmienny w testach) i w rekrutacji B;
// Jan ma zgłoszenie tylko w rekrutacji A. Historia eksportu ma jeden wpis od rekrutera (Ty).
function fixtures({ status = 'in_progress', extraApplications = [] } = {}) {
  return {
    applications: [
      { id: ids.appAnnaA, company_id: ids.company, recruitment_id: ids.recruitmentA, candidate_id: ids.anna, status },
      { id: ids.appJanA, company_id: ids.company, recruitment_id: ids.recruitmentA, candidate_id: ids.jan, status: 'withdrawn' },
      ...extraApplications,
    ],
    rpcs: {
      list_candidate_report_exports: [{
        exported_at: '2027-01-03T09:30:00Z', actor_id: ids.user, actor_role: 'recruiter', is_me: true,
      }],
    },
  };
}

// Atrapa klienta: eq filtruje wiersze, select wybiera kolumny, maybeSingle zwraca pierwszy wiersz.
// failure: 'error' zwraca błąd odczytu, 'throw' rzuca wyjątek przy odczycie zgłoszeń.
function fakeClient(tables, failure) {
  return {
    from(name) {
      let rows = [...(tables[name] ?? [])];
      let columns = null;
      const project = list => (columns ? list.map(row => Object.fromEntries(columns.map(c => [c, row[c]]))) : list);
      const query = {
        select(selected = '*') { columns = selected === '*' ? null : selected.split(',').map(c => c.trim()); return query; },
        order() { return query; },
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
        maybeSingle: async () => {
          if (name === 'applications' && failure === 'throw') throw new Error('awaria sieci');
          if (name === 'applications' && failure === 'error') return { data: null, error: { message: 'błąd odczytu' } };
          return { data: project(rows)[0] ?? null, error: null };
        },
        then(resolve, reject) { return Promise.resolve({ data: project(rows), error: null }).then(resolve, reject); },
      };
      return query;
    },
    async rpc(name) {
      if (name in (tables.rpcs ?? {})) return { data: tables.rpcs[name], error: null };
      throw new Error('unexpected rpc ' + name);
    },
  };
}

const report = {
  recruitmentName: 'Analityk danych', positionTitle: 'Analityk', generatedAt: '2027-01-05T10:00:00Z',
  analysisStatus: null, legacyAnalysis: false, reanalysisRequested: false, stale: false,
  summary: { requiredTotal: 0, requiredSupported: 0, requiredGaps: 0, requiredPending: 0, unmarkedTotal: 0, additionalTotal: 0 },
  analysisVersion: null, documentVersion: null, requirements: [],
};

async function renderReport({ tables = fixtures(), failure, canEdit = true, applicationId = ids.appAnnaA } = {}) {
  const mod = load(PAGE, {
    [L + 'company-access']: {
      companyAccess: async () => ({
        client: fakeClient(tables, failure), canEdit, company: { id: ids.company, owner_id: ids.owner }, user: { id: ids.user },
      }),
    },
    [L + 'brand-server']: { brandedTitle: async () => 'Raport kandydata' },
    [L + 'screening-flow']: { ScreeningNotFoundError: class extends Error {} },
    [L + 'screening-ui']: screeningUi,
    [L + 'screening-closed']: screeningClosed,
    [L + 'candidate-report']: {
      ...candidateReport,
      loadCandidateReport: async () => report,
    },
    [L + 'candidate-report-export']: candidateReportExport,
    [L + 'candidate-report-competency']: { loadCompetencyReportSection: async () => ({ kind: 'hidden' }) },
    [L + 'candidate-report-exercises']: { loadExercisesReportSection: async () => ({ kind: 'unavailable', message: 'Ćwiczenia niedostępne.' }) },
    [L + 'candidate-report-stages']: { loadStagesReportSection: async () => ({ kind: 'unavailable', message: 'Etapy niedostępne.' }) },
    [L + 'requirement-flags']: requirementFlags,
    '../screening/screening.module.css': { default: {} },
    './candidate-report-print.module.css': { default: {} },
    '../../../report/print-button': { PrintReportButton: () => null },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitmentA, applicationId }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

const { candidateReportWithdrawnMessage } = candidateReportExport;

test('wycofane zgłoszenie: zamiast linku CSV jest zdanie o niedostępnym pliku, historia zostaje', async () => {
  const html = await renderReport({ tables: fixtures({ status: 'withdrawn' }) });
  assert.ok(html.includes(candidateReportWithdrawnMessage), 'brak zdania o niedostępnym CSV');
  assert.ok(html.includes('role="status"') && html.includes(candidateReportWithdrawnMessage));
  assert.ok(!html.includes(exportHref(ids.appAnnaA)), 'brak adresu eksportu CSV');
  assert.ok(!html.includes('Pobierz CSV'), 'brak linku „Pobierz CSV”');
  assert.ok(!html.includes('Każde pobranie jest zapisywane'));
  assert.ok(html.includes('<summary>Historia eksportu</summary>'), 'historia eksportu nadal jest');
  assert.ok(html.includes('Ty (rekruter)'), 'wpis historii nadal jest');
  assert.ok(html.includes('Raport kandydata'), 'treść raportu nadal jest');
});

test('każdy inny status: link CSV jest, zdania o wycofaniu nie ma', async () => {
  for (const status of ['new', 'in_progress', 'rejected', 'hired']) {
    const html = await renderReport({ tables: fixtures({ status }) });
    assert.ok(html.includes(`href="${exportHref(ids.appAnnaA)}" download="">Pobierz CSV`), `status ${status}: brak linku`);
    assert.ok(html.includes('Każde pobranie jest zapisywane (kto i kiedy).'), `status ${status}`);
    assert.ok(!html.includes(candidateReportWithdrawnMessage), `status ${status}: zdanie nie powinno się pojawić`);
  }
});

test('błąd odczytu statusu, wyjątek albo brak zgłoszenia: link CSV zostaje', async () => {
  const cases = [
    ['błąd odczytu', { tables: fixtures({ status: 'withdrawn' }), failure: 'error' }],
    ['wyjątek', { tables: fixtures({ status: 'withdrawn' }), failure: 'throw' }],
    ['brak wiersza', { tables: { ...fixtures(), applications: [] } }],
  ];
  for (const [name, options] of cases) {
    const html = await renderReport(options);
    assert.ok(html.includes(`href="${exportHref(ids.appAnnaA)}" download="">Pobierz CSV`), `${name}: brak linku`);
    assert.ok(!html.includes(candidateReportWithdrawnMessage), `${name}: zdanie nie powinno się pojawić`);
  }
});

test('wycofanie w innej rekrutacji albo w innej firmie nie wpływa na link', async () => {
  const tables = fixtures({
    status: 'in_progress',
    extraApplications: [
      // Ta sama osoba wycofana w innej rekrutacji tej samej firmy.
      { id: ids.appAnnaB, company_id: ids.company, recruitment_id: ids.recruitmentB, candidate_id: ids.anna, status: 'withdrawn' },
      // Ta sama osoba wycofana w innej firmie (inne zgłoszenie, inna rekrutacja).
      { id: ids.appOtherCompany, company_id: ids.otherCompany, recruitment_id: ids.recruitmentB, candidate_id: ids.anna, status: 'withdrawn' },
    ],
  });
  const html = await renderReport({ tables });
  assert.ok(html.includes(`href="${exportHref(ids.appAnnaA)}" download="">Pobierz CSV`), 'link zgłoszenia otwartego zostaje');
  assert.ok(!html.includes(candidateReportWithdrawnMessage));
});
