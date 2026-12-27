// SC-014h (issue #755): pytania indywidualne w zakończonym procesie mówią, dlaczego ich nie ma, zamiast
// prosić o ponowną analizę, której nie da się uruchomić. Dane fikcyjne. Loadery używają domyślnej
// zależności (prawdziwy loadScreeningContext), klient to atrapa w kształcie PostgREST, komponenty są
// renderowane naprawdę.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prepareScreening } from '../lib/screening.ts';
import * as individualQuestions from '../lib/individual-questions.ts';

const { loadShortlistIndividualQuestions, loadCandidateIndividualQuestions } = individualQuestions;

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1);
const recruitmentId = uuid(2);
const applicationId = uuid(3);
const T = '2026-11-04T10:00:00Z';
const QUESTION = 'Jak wyglądała terminowość dostaw w poprzedniej pracy?';
const args = { companyId, recruitmentId, canEdit: true, flag: 'true' };

// Oczekiwane zdania wpisane ręcznie, nie wzięte z implementacji.
const CLOSED = {
  application: 'Zgłoszenie jest zakończone lub wycofane. Nowej analizy nie można teraz uruchomić. Dlatego nie pokazujemy pytań.',
  recruitment: 'Rekrutacja jest wstrzymana lub zamknięta. Nowej analizy nie można teraz uruchomić. Dlatego nie pokazujemy pytań.',
  position: 'Stanowisko jest zarchiwizowane. Nowej analizy nie można teraz uruchomić. Dlatego nie pokazujemy pytań.',
};
const OUTDATED = 'Analiza CV jest nieaktualna albo nowsza niż wpis na shortliście. Sprawdź analizę ponownie i zaktualizuj shortlistę.';
const UNAVAILABLE = 'Nie udało się wczytać spójnych danych. Odśwież stronę.';
const NOT_SHORTLISTED = 'Kandydat nie jest na shortliście.';

const CASES = [
  ['zgłoszenie rejected', { application: 'rejected' }, CLOSED.application],
  ['zgłoszenie hired', { application: 'hired' }, CLOSED.application],
  ['zgłoszenie withdrawn', { application: 'withdrawn' }, CLOSED.application],
  ['rekrutacja paused', { recruitment: 'paused' }, CLOSED.recruitment],
  ['rekrutacja closed', { recruitment: 'closed' }, CLOSED.recruitment],
  ['stanowisko archived', { position: 'archived' }, CLOSED.position],
];

// Odcisk liczymy z OTWARTEGO stanu, a potem zmieniamy statusy: to zamknięcie unieważnia analizę.
function scenario({ application = 'in_progress', recruitment = 'open', position = 'active', analysis = true, cvChanged = false } = {}) {
  const data = {
    applications: [{ id: applicationId, company_id: companyId, recruitment_id: recruitmentId, candidate_id: uuid(4),
      status: 'in_progress', updated_at: T }],
    recruitments: [{ id: recruitmentId, company_id: companyId, position_id: uuid(5), status: 'open', updated_at: T }],
    positions: [{ id: uuid(5), company_id: companyId, title: 'Kurier', status: 'active', tasks: ['Dostarczanie przesyłek'],
      kpis: ['Terminowość dostaw'], required_behaviors: [], required_competencies: [], updated_at: T }],
    candidate_documents: [{ id: uuid(6), company_id: companyId, candidate_id: uuid(4), version: 1, status: 'reviewed',
      reviewed_by: uuid(7), reviewed_at: T, created_at: T, redacted_text: 'Dostarczanie przesyłek.' }],
    candidates: [{ id: uuid(4), company_id: companyId, first_name: 'Testowa', last_name: 'Osoba' }],
    recruitment_shortlist_entries: [{ company_id: companyId, recruitment_id: recruitmentId, application_id: applicationId,
      analysis_id: uuid(8), review_id: uuid(9), removed_at: null, selected_at: T }],
    screening_analysis_versions: [],
    screening_criterion_results: [],
    screening_result_reviews: [],
  };
  const fingerprint = prepareScreening({ companyId, application: data.applications[0], recruitment: data.recruitments[0],
    position: data.positions[0], document: data.candidate_documents[0] }).fingerprint;
  data.applications[0].status = application;
  data.recruitments[0].status = recruitment;
  data.positions[0].status = position;
  if (analysis) {
    data.screening_analysis_versions.push({ id: uuid(8), company_id: companyId, application_id: applicationId,
      recruitment_id: recruitmentId, analysis_version: 1, execution_status: 'completed', input_fingerprint: fingerprint,
      stale_at: null, latest_review_version: 1 });
    data.screening_criterion_results.push({ id: uuid(100), analysis_id: uuid(8), company_id: companyId,
      criterion_id: 'task:1', criterion_kind: 'task', criterion_order: 1, criterion_text_snapshot: 'Dostarczanie przesyłek',
      verdict: 'missing', missing_info: 'Brak informacji o terminowości.', suggested_question: QUESTION,
      human_status: 'accepted', human_verdict: null, human_missing_info: null, human_suggested_question: null });
    data.screening_result_reviews.push({ id: uuid(9), analysis_id: uuid(8), company_id: companyId, review_version: 1,
      disposition: 'approved' });
  }
  if (cvChanged) data.candidate_documents[0] = { ...data.candidate_documents[0], version: 2, redacted_text: 'Nowe CV.' };
  return data;
}

// Atrapa w kształcie PostgREST: filtry działają, select wybiera kolumny, `failing` zwraca błąd dla tabeli.
function fakeClient(data, failing = []) {
  const calls = [];
  return {
    calls,
    from(table) {
      const q = { table, filters: [], eqs: [], order: [], limit: Infinity, single: false, columns: '*' };
      calls.push(q);
      return {
        select(columns = '*') { q.columns = columns; return this; },
        eq(key, value) { q.eqs.push([key, value]); q.filters.push(row => row[key] === value); return this; },
        is(key, value) { q.filters.push(row => row[key] === value); return this; },
        in(key, values) { q.filters.push(row => values.includes(row[key])); return this; },
        order(key, options) { q.order.push([key, options?.ascending === false]); return this; },
        limit(value) { q.limit = value; return this; },
        maybeSingle() { q.single = true; return this; },
        then(resolve, reject) {
          return Promise.resolve().then(() => {
            if (failing.includes(table)) return { data: null, error: { code: '42501' } };
            let rows = (data[table] ?? []).filter(row => q.filters.every(match => match(row)));
            for (const [key, descending] of [...q.order].reverse()) {
              rows = [...rows].sort((a, b) => String(a[key]).localeCompare(String(b[key])) * (descending ? -1 : 1));
            }
            rows = rows.slice(0, q.limit);
            if (q.columns !== '*') rows = rows.map(row => Object.fromEntries(q.columns.split(',').map(key => [key, row[key]])));
            return { data: structuredClone(q.single ? rows[0] ?? null : rows), error: null };
          }).then(resolve, reject);
        },
      };
    },
  };
}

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

const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const mocks = {
  '../../../../../lib/individual-questions': individualQuestions,
  'next/link': { default: ({ href, children }) => createElement('a', { href }, children) },
};
const { IndividualQuestionsSection } = load(DIR + 'individual-questions-section.tsx', mocks);
const { CandidateIndividualQuestions } = load(DIR + 'candidate-individual-questions.tsx', mocks);
const html = element => renderToStaticMarkup(element).replace(/<!-- -->/g, '');

// Oba ekrany dla tych samych danych: lista shortlisty i strona jednego kandydata.
async function both(data, failing) {
  const listClient = fakeClient(data, failing);
  const singleClient = fakeClient(data, failing);
  const list = await loadShortlistIndividualQuestions(listClient, args);
  const single = await loadCandidateIndividualQuestions(singleClient, { ...args, applicationId });
  for (const call of [...listClient.calls, ...singleClient.calls]) {
    assert.ok(call.eqs.some(([key, value]) => key === 'company_id' && value === companyId), `${call.table} scoped to company`);
  }
  return [
    { name: 'lista', result: list.candidates[0], client: listClient,
      markup: html(createElement(IndividualQuestionsSection, { companyId, recruitmentId, ...list })) },
    { name: 'kandydat', result: single, client: singleClient,
      markup: html(createElement(CandidateIndividualQuestions, { result: single })) },
  ];
}

const status = text => `<p role="status">${text}</p>`;

function assertClosed(screen, label, message) {
  assert.equal(screen.result.status, 'closed_process', label);
  assert.deepEqual(screen.result.questions, [], label);
  assert.ok(screen.markup.includes(status(message)), `${label}: ${screen.markup}`);
  assert.ok(!screen.markup.includes('Sprawdź analizę ponownie'), label);
  assert.ok(!screen.markup.includes('zaktualizuj shortlistę'), label);
  assert.ok(!screen.markup.includes(QUESTION) && !screen.markup.includes('<ol>'), label);
  // Po rozpoznaniu zamkniętego procesu nie czytamy sprawdzeń ani wymagań analizy.
  assert.ok(!screen.client.calls.some(call => ['screening_result_reviews', 'screening_criterion_results'].includes(call.table)), label);
}

for (const [name, change, message] of CASES) {
  test(`SC-014h: ${name} — powód zamiast prośby o ponowną analizę, bez pytań`, async () => {
    for (const screen of await both(scenario(change))) assertClosed(screen, `${name}, ${screen.name}`, message);
  });

  test(`SC-014h: ${name}, bez analizy — ten sam powód`, async () => {
    for (const screen of await both(scenario({ ...change, analysis: false }))) {
      assertClosed(screen, `${name} bez analizy, ${screen.name}`, message);
    }
  });
}

test('SC-014h: otwarty proces z niezmienionym CV pokazuje pytania', async () => {
  for (const screen of await both(scenario())) {
    assert.equal(screen.result.status, 'ready', screen.name);
    assert.ok(screen.markup.includes(QUESTION), screen.name);
    assert.ok(!screen.markup.includes('Nowej analizy nie można teraz uruchomić'), screen.name);
  }
});

test('SC-014h: otwarty proces ze zmienionym CV zachowuje dzisiejszy tekst', async () => {
  for (const screen of await both(scenario({ cvChanged: true }))) {
    assert.equal(screen.result.status, 'outdated', screen.name);
    assert.ok(screen.markup.includes(status(OUTDATED)), screen.name);
    assert.ok(!screen.markup.includes(QUESTION), screen.name);
  }
});

test('SC-014h: błąd odczytu kontekstu — brak spójnych danych, bez pytań', async () => {
  for (const screen of await both(scenario(), ['recruitments'])) {
    assert.equal(screen.result.status, 'unavailable', screen.name);
    assert.ok(screen.markup.includes(status(UNAVAILABLE)), screen.name);
    assert.ok(!screen.markup.includes(QUESTION), screen.name);
  }
});

test('SC-014h: kandydat spoza shortlisty bez zmian, także w zakończonym procesie', async () => {
  const data = scenario({ application: 'rejected' });
  data.recruitment_shortlist_entries = [];
  const client = fakeClient(data);
  const single = await loadCandidateIndividualQuestions(client, { ...args, applicationId });
  assert.equal(single.status, 'not_shortlisted');
  assert.ok(html(createElement(CandidateIndividualQuestions, { result: single })).includes(status(NOT_SHORTLISTED)));
  assert.deepEqual(client.calls.map(call => call.table), ['recruitment_shortlist_entries']);
  assert.deepEqual(await loadShortlistIndividualQuestions(fakeClient(data), args), { candidates: [], truncated: false });
});
