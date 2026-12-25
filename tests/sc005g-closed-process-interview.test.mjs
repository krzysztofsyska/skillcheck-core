// SC-005g (issue #750): ekran „Przygotowanie do rozmowy" zakończonego procesu mówi, dlaczego nie da się
// zrobić nowej analizy, zamiast twierdzić, że CV albo wymagania się zmieniły. Dane fikcyjne.
// Strona renderowana naprawdę; loader i moduły lib są prawdziwe, a klient to atrapa w kształcie
// PostgREST (taka sama jak w tests/sc015h-closed-process-report.test.mjs). Komponenty głosowe są atrapami.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { prepareScreening } from '../lib/screening.ts';
import * as closed from '../lib/screening-closed.ts';
import * as screeningFlow from '../lib/screening-flow.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as interviewGaps from '../lib/interview-gaps.ts';
import * as gapQuestion from '../lib/gap-question.ts';

const { closedProcessReason, closedProcessNotice, closedProcessStaleText } = closed;

const id = n => `0000000${n}-0000-4000-8000-00000000000${n}`;
const route = { companyId: id(1), recruitmentId: id(2), applicationId: id(3) };
const T = '2026-11-04T10:00:00Z';
const LICENCE = 'Prawo jazdy kategorii B';
const CV = 'Dostarczanie przesyłek, terminowość dostaw, prawo jazdy kategorii B.';
const CV_CHANGED = 'Nowe CV: dostarczanie przesyłek i prawo jazdy kategorii B.';
const QUESTION = 'Jak wyglądała terminowość dostaw w poprzedniej pracy?';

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
const PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/interview/page.tsx';
const CHANGED_NOTE = 'Materiał (CV lub wymagania) zmienił się po analizie';
const CHANGED_LINK = 'Uruchom analizę ponownie';
const INVITE = 'Uruchom';
const FIRST_RUN = 'Uruchom analizę';
const STALE_SENTENCE = `${closedProcessStaleText} Pytania mogą być nieaktualne.`;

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

// Zgłoszenie z analizą. Odcisk liczymy z OTWARTEGO stanu (jak w produkcji, zanim proces się zamknie),
// a potem zmieniamy statusy. Dzięki temu zamknięcie, a nie przypadek, czyni analizę nieaktualną.
// analysis: 'none' | 'current' | 'legacy' | 'cv-changed' | 'pending'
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
    const pending = analysis === 'pending';
    data.screening_analysis_versions.push({ id: id(8), company_id: route.companyId, application_id: route.applicationId,
      recruitment_id: route.recruitmentId, analysis_version: 1, execution_status: pending ? 'processing' : 'completed',
      input_fingerprint: fingerprint, stale_at: null, candidate_document_version: 1, latest_review_version: 1 });
    // Jedno wymaganie bez potwierdzenia w CV: pojawia się pytanie na rozmowę.
    data.screening_criterion_results = analysis === 'legacy' || pending ? [] : [{ id: id(9), analysis_id: id(8),
      company_id: route.companyId, criterion_id: 'competency:1', criterion_kind: 'competency', criterion_order: 1,
      criterion_text_snapshot: LICENCE, verdict: 'missing', evidence: [], missing_info: 'Brak informacji o terminowości.',
      suggested_question: QUESTION, human_status: 'unreviewed', human_verdict: null, human_missing_info: null,
      human_suggested_question: null, human_evidence: null }];
    data.screening_result_reviews = [{ analysis_id: id(8), company_id: route.companyId, review_version: 1, disposition: 'approved' }];
  }
  if (analysis === 'cv-changed') {
    data.candidate_documents[0] = { ...data.candidate_documents[0], version: 2, redacted_text: CV_CHANGED };
  }
  return data;
}

// Strona renderowana naprawdę. Loader i moduły lib są prawdziwe, a klient dostaje dane scenariusza.
async function renderPage(data) {
  const client = loaderClient(data);
  const mod = load(PAGE, {
    [L + 'company-access']: {
      companyAccess: async () => ({ client, canEdit: true, company: { id: route.companyId, owner_id: id(9) }, user: { id: id(10) } }),
    },
    [L + 'screening']: { prepareScreening },
    [L + 'screening-flow']: screeningFlow,
    [L + 'screening-ui']: screeningUi,
    [L + 'screening-closed']: closed,
    [L + 'interview-gaps']: interviewGaps,
    [L + 'gap-question']: gapQuestion,
    [L + 'voice/plan-preview']: { voicePlanPreviewEnabled: () => false },
    [L + 'voice/order-check']: {
      loadVoiceOrderCheck: async () => null, voiceOrderAllowed: () => false,
      voiceOrderMessages: {}, voicePoolLabel: () => '',
    },
    './voice-order-panel': { VoiceOrderPanel: () => null },
    '../screening/screening.module.css': { default: {} },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId: route.companyId, recruitmentId: route.recruitmentId, applicationId: route.applicationId }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

const countOf = (text, part) => text.split(part).length - 1;
const questionsPart = html => html.slice(html.indexOf('<h2>Tematy do wyjaśnienia</h2>'), html.indexOf('<h2>Dalsze kroki</h2>'));

test('SC-005g parytet: closedProcessReason = to, co rzuca prepareScreening, dla każdej kombinacji statusów', () => {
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

test('SC-005g: zakończone zgłoszenie (withdrawn, rejected, hired) pokazuje powód raz, bez zaproszenia i bez zmiany CV', async () => {
  for (const application of ['withdrawn', 'rejected', 'hired']) {
    const html = await renderPage(scenario({ application, analysis: 'current' }));
    const name = `zgłoszenie ${application}`;
    assert.equal(countOf(html, closedProcessNotice(REASON.application)), 1, `${name}: powód raz`);
    assert.ok(!html.includes(INVITE), `${name}: brak zaproszenia do analizy`);
    assert.ok(!html.includes(CHANGED_NOTE), `${name}: brak zdania o zmianie CV`);
    assert.ok(html.includes(STALE_SENTENCE), `${name}: wynik nie jest pokazany jako aktualny`);
  }
});

test('SC-005g: rekrutacja wstrzymana i zamknięta, stanowisko zarchiwizowane — powód raz, bez zaproszenia', async () => {
  const cases = [
    ['rekrutacja paused', { recruitment: 'paused' }, REASON.recruitment],
    ['rekrutacja closed', { recruitment: 'closed' }, REASON.recruitment],
    ['stanowisko archived', { position: 'archived' }, REASON.position],
  ];
  for (const [name, change, reason] of cases) {
    const html = await renderPage(scenario({ ...change, analysis: 'current' }));
    assert.equal(countOf(html, closedProcessNotice(reason)), 1, `${name}: powód raz`);
    assert.ok(!html.includes(INVITE), `${name}: brak zaproszenia do analizy`);
    assert.ok(!html.includes(CHANGED_NOTE), `${name}: brak zdania o zmianie CV`);
    assert.ok(html.includes(STALE_SENTENCE), `${name}: wynik nie jest pokazany jako aktualny`);
  }
});

test('SC-005g: otwarty proces ze zmienionym CV zachowuje dzisiejszy tekst i link, bez zamkniętego zdania', async () => {
  const html = await renderPage(scenario({ analysis: 'cv-changed' }));
  assert.ok(html.includes(CHANGED_NOTE), 'tekst o zmianie CV zostaje');
  assert.ok(html.includes(CHANGED_LINK), 'link zostaje');
  assert.ok(html.includes('href="/dashboard/'), 'link prowadzi do ekranu analizy');
  assert.ok(!html.includes(closedProcessStaleText), 'nie ma zdania o zakończonym procesie');
  assert.ok(!html.includes('Nowej analizy nie można teraz uruchomić'));
  assert.equal(countOf(html, 'role="status" class="notice"'), 0, 'brak zamkniętego zdania w notice');
});

test('SC-005g: brak analizy — zakończony proces bez zaproszenia, otwarty z zaproszeniem', async () => {
  const closedHtml = await renderPage(scenario({ application: 'withdrawn', analysis: 'none' }));
  assert.equal(countOf(closedHtml, closedProcessNotice(REASON.application)), 1, 'zakończony: powód raz');
  assert.ok(closedHtml.includes('Dla tego zgłoszenia nie ma jeszcze zestawienia dowodów.'));
  assert.ok(!closedHtml.includes(INVITE), 'zakończony: brak zaproszenia');

  const openHtml = await renderPage(scenario({ analysis: 'none' }));
  assert.ok(openHtml.includes('Dla tego zgłoszenia nie ma jeszcze zestawienia dowodów. <a'), 'otwarty: zdanie z linkiem');
  assert.ok(openHtml.includes(FIRST_RUN), 'otwarty: zaproszenie zostaje');
  assert.ok(!openHtml.includes('Nowej analizy nie można teraz uruchomić'));
});

test('SC-005g: starszy typ analizy — zakończony proces bez zaproszenia, otwarty z linkiem', async () => {
  const closedHtml = await renderPage(scenario({ recruitment: 'closed', analysis: 'legacy' }));
  assert.ok(closedHtml.includes('Ostatnia analiza jest starszego typu i nie zawiera zestawienia dowodów.'));
  assert.ok(!closedHtml.includes('Uruchom nową analizę'), 'zakończony: brak linku');
  assert.equal(countOf(closedHtml, closedProcessNotice(REASON.recruitment)), 1);

  const openHtml = await renderPage(scenario({ analysis: 'legacy' }));
  assert.ok(openHtml.includes('Ostatnia analiza jest starszego typu i nie zawiera zestawienia dowodów. <a'));
  assert.ok(openHtml.includes('Uruchom nową analizę'), 'otwarty: link zostaje');
});

test('SC-005g: trwająca analiza przy otwartym procesie zachowuje link „Sprawdź stan analizy”', async () => {
  const html = await renderPage(scenario({ analysis: 'pending' }));
  assert.ok(html.includes('Zestawienie dowodów nie jest jeszcze gotowe.'));
  assert.ok(html.includes('Sprawdź stan analizy'));
  assert.ok(!html.includes('Nowej analizy nie można teraz uruchomić'));
});

test('SC-005g: pytania na rozmowę są takie same przy zakończonym i otwartym procesie', async () => {
  const open = await renderPage(scenario({ analysis: 'current' }));
  const openChanged = await renderPage(scenario({ analysis: 'cv-changed' }));
  const closedHtml = await renderPage(scenario({ application: 'withdrawn', analysis: 'current' }));
  const closedChanged = await renderPage(scenario({ application: 'rejected', analysis: 'cv-changed' }));
  const questions = questionsPart(open);
  assert.ok(questions.includes(QUESTION), 'pytanie jest na stronie');
  assert.equal(questionsPart(closedHtml), questions, 'zakończony proces: te same pytania');
  assert.equal(questionsPart(openChanged), questions, 'otwarty proces ze zmienionym CV: te same pytania');
  assert.equal(questionsPart(closedChanged), questions, 'zakończony proces ze zmienionym CV: te same pytania');
});
