// ROADMAP R2 SC-015h (issue #747): raport zakończonego procesu mówi, dlaczego nie da się zrobić
// nowej analizy, zamiast twierdzić, że CV albo wymagania się zmieniły. Dane fikcyjne.
// Strona raportu renderowana naprawdę; loader i CSV są prawdziwe, a klient to atrapa w kształcie
// PostgREST (taka sama jak w tests/candidate-report.test.mjs). Sekcje dodatkowe są atrapami.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { prepareScreening } from '../lib/screening.ts';
import * as closed from '../lib/screening-closed.ts';
import * as candidateReport from '../lib/candidate-report.ts';
import * as candidateReportExport from '../lib/candidate-report-export.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as screeningFlow from '../lib/screening-flow.ts';
import * as screeningUi from '../lib/screening-ui.ts';

const { closedProcessReason, closedProcessNotice, closedProcessStaleText } = closed;
const { loadCandidateReport } = candidateReport;
const { candidateReportCsv } = candidateReportExport;

const id = n => `0000000${n}-0000-4000-8000-00000000000${n}`;
const route = { companyId: id(1), recruitmentId: id(2), applicationId: id(3) };
const T = '2026-11-04T10:00:00Z';
const LICENCE = 'Prawo jazdy kategorii B';
const CV = 'Dostarczanie przesyłek, terminowość dostaw, prawo jazdy kategorii B.';
const CV_CHANGED = 'Nowe CV: dostarczanie przesyłek i prawo jazdy kategorii B.';

// Oczekiwane zdania wpisane ręcznie, nie wzięte z implementacji.
const REASON = {
  application: 'Zgłoszenie jest zakończone lub wycofane.',
  recruitment: 'Rekrutacja jest wstrzymana lub zamknięta.',
  position: 'Stanowisko jest zarchiwizowane.',
};
const CLOSED_MESSAGES = Object.values(REASON);
const APPLICATION_STATUSES = ['new', 'in_progress', 'rejected', 'hired', 'withdrawn'];
const RECRUITMENT_STATUSES = ['draft', 'open', 'paused', 'closed'];
const POSITION_STATUSES = ['draft', 'active', 'archived'];
const OPEN_APPLICATION = ['new', 'in_progress'];
const OPEN_RECRUITMENT = ['draft', 'open'];

const L = '../../../../../../../../lib/';
const PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/report/page.tsx';

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

// Klient w kształcie PostgREST: eq filtruje, select wybiera kolumny, maybeSingle zwraca jeden wiersz.
function loaderClient(data) {
  function query(table) {
    const q = { eqs: [], order: null, limit: Infinity, single: false, columns: '*' };
    return {
      select(columns = '*') { q.columns = columns; return this; },
      eq(key, value) { q.eqs.push([key, value]); return this; },
      order(key, options) { q.order = [key, options?.ascending === false]; return this; },
      limit(value) { q.limit = value; return this; },
      maybeSingle() { q.single = true; return this; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          let rows = (data[table] ?? []).filter(r => q.eqs.every(([k, v]) => r[k] === v));
          if (q.order) {
            const [key, descending] = q.order;
            rows = [...rows].sort((a, b) => (typeof a[key] === 'number' && typeof b[key] === 'number'
              ? a[key] - b[key] : String(a[key]).localeCompare(String(b[key]))));
            if (descending) rows.reverse();
          }
          rows = rows.slice(0, q.limit);
          if (q.columns !== '*') rows = rows.map(row => Object.fromEntries(q.columns.split(',').map(key => [key, row[key]])));
          return structuredClone(q.single ? rows[0] ?? null : rows);
        }).then(value => ({ data: value, error: null })).then(resolve, reject);
      },
    };
  }
  return { from: table => query(table), rpc: name => query(name) };
}

function contextOf(data) {
  return {
    companyId: route.companyId, application: data.applications[0], recruitment: data.recruitments[0],
    position: data.positions[0], document: data.candidate_documents[0],
  };
}

// Zgłoszenie z aktualną analizą. Odcisk liczymy z OTWARTEGO stanu (jak w produkcji, zanim proces się zamknie),
// a potem zmieniamy statusy. Dzięki temu zamknięcie, a nie przypadek, czyni analizę nieaktualną.
// analysis: 'none' | 'current' | 'legacy' | 'reanalysis' | 'cv-changed'
function scenario({ application = 'in_progress', recruitment = 'open', position = 'active', analysis = 'current' } = {}) {
  const data = {
    applications: [{ id: route.applicationId, company_id: route.companyId, recruitment_id: route.recruitmentId,
      candidate_id: id(4), status: 'in_progress', updated_at: T }],
    recruitments: [{ id: route.recruitmentId, company_id: route.companyId, position_id: id(5), name: 'Rekrutacja testowa',
      status: 'open', updated_at: T }],
    positions: [{ id: id(5), company_id: route.companyId, title: 'Kurier', description: null, status: 'active',
      tasks: ['Dostarczanie przesyłek'], kpis: ['Terminowość dostaw'], autonomy_level: null, required_behaviors: [],
      required_competencies: [LICENCE], updated_at: T }],
    candidate_documents: [{ id: id(6), company_id: route.companyId, candidate_id: id(4), version: 1, status: 'reviewed',
      reviewed_by: id(7), reviewed_at: T, redacted_text: CV }],
    screening_analysis_versions: [],
    screening_criterion_results: [],
    screening_result_reviews: [],
    position_requirement_flags: [{ criterion_id: 'competency:1', criterion_text: LICENCE, flag: 'required' }],
  };
  const fingerprint = prepareScreening(contextOf(data)).fingerprint;
  data.applications[0].status = application;
  data.recruitments[0].status = recruitment;
  data.positions[0].status = position;
  if (analysis !== 'none') {
    data.screening_analysis_versions.push({ id: id(8), company_id: route.companyId, application_id: route.applicationId,
      recruitment_id: route.recruitmentId, analysis_version: 1, execution_status: 'completed', input_fingerprint: fingerprint,
      stale_at: null, candidate_document_version: 1, latest_review_version: 1 });
    data.screening_criterion_results = analysis === 'legacy' ? [] : [{ analysis_id: id(8), company_id: route.companyId,
      criterion_id: 'competency:1', criterion_text_snapshot: LICENCE, verdict: 'supported',
      evidence: [{ start: 0, end: 23, quote: 'prawo jazdy kategorii B' }], missing_info: null, suggested_question: null,
      human_status: 'accepted', human_verdict: null, human_missing_info: null, human_suggested_question: null, human_evidence: null }];
    data.screening_result_reviews = [{ analysis_id: id(8), company_id: route.companyId, review_version: 1,
      disposition: analysis === 'reanalysis' ? 'needs_reanalysis' : 'approved' }];
  }
  if (analysis === 'cv-changed') {
    data.candidate_documents[0] = { ...data.candidate_documents[0], version: 2, redacted_text: CV_CHANGED };
  }
  return data;
}

const CHANGED_NOTE = 'CV albo wymagania zmieniły się po tej analizie';
const INVITE = 'Uruchom';

// Strona renderowana naprawdę. Loader raportu jest prawdziwy i dostaje klienta z danymi scenariusza.
async function renderPage(data, applicationId = route.applicationId) {
  const client = loaderClient(data);
  const mod = load(PAGE, {
    [L + 'company-access']: {
      companyAccess: async () => ({ client, canEdit: true, company: { id: route.companyId, owner_id: id(9) }, user: { id: id(10) } }),
    },
    [L + 'brand-server']: { brandedTitle: async () => 'Raport kandydata' },
    [L + 'screening-flow']: screeningFlow,
    [L + 'screening-ui']: screeningUi,
    [L + 'screening-closed']: closed,
    [L + 'candidate-report']: candidateReport,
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
    params: Promise.resolve({ companyId: route.companyId, recruitmentId: route.recruitmentId, applicationId }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

const countOf = (text, part) => text.split(part).length - 1;

test('SC-015h parytet: closedProcessReason = to, co rzuca prepareScreening, dla każdej kombinacji statusów', () => {
  let closedCount = 0;
  let openCount = 0;
  for (const application of APPLICATION_STATUSES) {
    for (const recruitment of RECRUITMENT_STATUSES) {
      for (const position of POSITION_STATUSES) {
        const data = scenario({ application, recruitment, position, analysis: 'none' });
        const context = contextOf(data);
        let thrown = null;
        try { prepareScreening(context); } catch (error) { thrown = error.message; }
        const reason = closedProcessReason(context);
        const label = `${application}/${recruitment}/${position}`;
        assert.equal(reason, thrown, `${label}: powód różni się od komunikatu prepareScreening`);
        if (reason === null) { openCount += 1; continue; }
        closedCount += 1;
        assert.ok(CLOSED_MESSAGES.includes(reason), `${label}: nieoczekiwany powód ${reason}`);
      }
    }
  }
  assert.equal(openCount, OPEN_APPLICATION.length * OPEN_RECRUITMENT.length * 2, 'liczba otwartych kombinacji');
  assert.equal(closedCount, APPLICATION_STATUSES.length * RECRUITMENT_STATUSES.length * POSITION_STATUSES.length - openCount);
});

test('SC-015h parytet: kolejność warunków i zdania są takie jak w prepareScreening', () => {
  const pick = (application, recruitment, position) => closedProcessReason(contextOf(
    scenario({ application, recruitment, position, analysis: 'none' })));
  // Zgłoszenie ma pierwszeństwo przed rekrutacją i stanowiskiem.
  assert.equal(pick('withdrawn', 'closed', 'archived'), REASON.application);
  assert.equal(pick('in_progress', 'paused', 'archived'), REASON.recruitment);
  assert.equal(pick('in_progress', 'open', 'archived'), REASON.position);
  assert.equal(pick('new', 'draft', 'draft'), null);
  for (const [name, reason] of Object.entries(REASON)) assert.ok(reason.endsWith('.'), name);
  assert.equal(closedProcessNotice(REASON.position), 'Stanowisko jest zarchiwizowane. Nowej analizy nie można teraz uruchomić.');
});

const CLOSED_CASES = [
  ['zgłoszenie rejected', { application: 'rejected' }, REASON.application],
  ['zgłoszenie hired', { application: 'hired' }, REASON.application],
  ['zgłoszenie withdrawn', { application: 'withdrawn' }, REASON.application],
  ['rekrutacja paused', { recruitment: 'paused' }, REASON.recruitment],
  ['rekrutacja closed', { recruitment: 'closed' }, REASON.recruitment],
  ['stanowisko archived', { position: 'archived' }, REASON.position],
];

test('SC-015h loader: closedReason jest ustawiony, stale zostaje, liczby się nie zmieniają', async () => {
  for (const [name, change, reason] of CLOSED_CASES) {
    const report = await loadCandidateReport(loaderClient(scenario({ ...change, analysis: 'current' })), route);
    assert.equal(report.closedReason, reason, name);
    assert.equal(report.stale, true, `${name}: analiza zostaje nieaktualna`);
    assert.equal(report.analysisVersion, 1, name);
    // Porównanie z tym samym raportem po zmianie CV: wynik i liczby muszą wyjść takie same.
    const changed = await loadCandidateReport(loaderClient(scenario({ analysis: 'cv-changed' })), route);
    assert.equal(changed.closedReason, null);
    assert.equal(changed.stale, true);
    assert.deepEqual(report.summary, changed.summary, `${name}: liczby podsumowania`);
    assert.deepEqual(report.requirements.map(r => [r.id, r.status, r.mark]),
      changed.requirements.map(r => [r.id, r.status, r.mark]), `${name}: statusy wymagań`);
  }
});

test('SC-015h loader: otwarty proces bez zmian ma closedReason null, a zmieniony CV zostaje nieaktualny', async () => {
  const current = await loadCandidateReport(loaderClient(scenario({ analysis: 'current' })), route);
  assert.equal(current.closedReason, null);
  assert.equal(current.stale, false);
  const changed = await loadCandidateReport(loaderClient(scenario({ analysis: 'cv-changed' })), route);
  assert.equal(changed.closedReason, null);
  assert.equal(changed.stale, true);
});

test('SC-015h strona i CSV: zakończony proces pokazuje powód raz, bez zaproszenia do analizy', async () => {
  const notice = closedProcessNotice;
  for (const [name, change, reason] of CLOSED_CASES) {
    const data = scenario({ ...change, analysis: 'current' });
    const html = await renderPage(data);
    assert.equal(countOf(html, notice(reason)), 1, `${name}: powód na stronie raz`);
    assert.ok(!html.includes(CHANGED_NOTE), `${name}: strona nie mówi o zmianie CV`);
    assert.ok(html.includes(closedProcessStaleText), `${name}: wynik nie jest pokazany jako aktualny`);
    assert.ok(!html.includes(INVITE), `${name}: brak zaproszenia do analizy`);

    const csv = candidateReportCsv(await loadCandidateReport(loaderClient(data), route));
    assert.equal(countOf(csv, notice(reason)), 1, `${name}: powód w CSV raz`);
    assert.ok(!csv.includes(CHANGED_NOTE), `${name}: CSV nie mówi o zmianie CV`);
    assert.ok(csv.includes(closedProcessStaleText), `${name}: CSV bez zmiany wyniku`);
  }
});

test('SC-015h: otwarty proces ze zmienionym CV zachowuje dzisiejszy tekst i link, bez zamkniętego zdania', async () => {
  const data = scenario({ analysis: 'cv-changed' });
  const html = await renderPage(data);
  assert.ok(html.includes(CHANGED_NOTE), 'tekst o zmianie CV zostaje');
  assert.ok(html.includes('Uruchom analizę ponownie'), 'link zostaje');
  assert.ok(!html.includes(closedProcessStaleText));
  assert.ok(!html.includes('Nowej analizy nie można teraz uruchomić'));

  const csv = candidateReportCsv(await loadCandidateReport(loaderClient(data), route));
  assert.ok(csv.includes(CHANGED_NOTE));
  assert.ok(!csv.includes('Nowej analizy nie można teraz uruchomić'));
});

test('SC-015h: zakończony proces bez analizy, ze starym formatem albo z prośbą o powtórzenie też bez zaproszenia', async () => {
  const cases = [
    ['bez analizy', { analysis: 'none' }, 'Dla tego zgłoszenia nie ma jeszcze analizy CV.'],
    ['starszy format', { analysis: 'legacy' }, 'Zakończona analiza nie zawiera pełnej macierzy dowodów'],
    ['prośba o powtórzenie', { analysis: 'reanalysis' }, 'Rekruter odesłał tę analizę do powtórzenia'],
  ];
  for (const [name, options, sentence] of cases) {
    const data = scenario({ application: 'withdrawn', ...options });
    const html = await renderPage(data);
    assert.equal(countOf(html, closedProcessNotice(REASON.application)), 1, `${name}: powód raz`);
    assert.ok(html.includes(sentence), `${name}: zdanie o stanie zostaje`);
    assert.ok(!html.includes(INVITE), `${name}: brak zaproszenia do analizy`);
    assert.ok(!html.includes(CHANGED_NOTE), `${name}: brak zdania o zmianie CV`);

    const csv = candidateReportCsv(await loadCandidateReport(loaderClient(data), route));
    assert.equal(countOf(csv, closedProcessNotice(REASON.application)), 1, `${name}: powód w CSV raz`);
    assert.ok(csv.includes(sentence), `${name}: CSV ma to samo zdanie o stanie`);
    assert.ok(!csv.includes(INVITE), `${name}: CSV bez zaproszenia`);
  }
});

test('SC-015h: otwarty proces bez analizy i z analizą bez zakończonego procesu nie dostaje zamkniętego zdania', async () => {
  const html = await renderPage(scenario({ analysis: 'none' }));
  assert.ok(html.includes('Dla tego zgłoszenia nie ma jeszcze analizy CV.'));
  assert.ok(html.includes('Uruchom analizę'), 'zaproszenie zostaje, gdy proces jest otwarty');
  assert.ok(!html.includes('Nowej analizy nie można teraz uruchomić'));
});
