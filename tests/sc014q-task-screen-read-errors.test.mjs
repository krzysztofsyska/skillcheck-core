// SC-014q (issue #823): ekran zadań kandydata odróżnia nieudany odczyt oddanych testów albo dostępu do testu
// (zdanie z ponowieniem) od funkcji, której nie ma w bazie, i od odmowy (dotychczasowe zdania).
// Strona, lib/competency-staff, lib/competency-access i lib/behavior-assessment działają naprawdę; atrapami są
// kontekst zgłoszenia, klient bazy, nawigacja, formularze i sprawdzenie pakietu. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as staff from '../lib/competency-staff.ts';
import * as staffAccess from '../lib/competency-access.ts';
import * as staffResponse from '../lib/competency-staff-response.ts';
import * as behaviorAssessment from '../lib/behavior-assessment.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as screeningClosed from '../lib/screening-closed.ts';

const LIB = '../../../../../../../../lib/';
const id = suffix => `90000000-0000-4000-8000-0000000000${suffix}`;
const companyId = id('c1'), recruitmentId = id('a1'), applicationId = id('b1');
const definitionId = id('d3'), attemptId = id('f1'), afterId = id('01');
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';
const base = `/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${applicationId}`;

const failure = code => ({ data: null, error: { code, message: RAW, details: RAW, hint: RAW } });
// 57014: przekroczony czas; pusty kod i brak kodu: błąd sieci; PT409 i 55P03: blokada wiersza.
const TEMPORARY = ['57014', '', 'XX000', 'PT409', '55P03', undefined];
const LASTING = ['PGRST202', '42883', 'PT404', '42501', 'PT402'];

const NO_ATTEMPTS = '<p>Odczyt prób jest niedostępny.</p>';
const NO_ACCESS = '<p role="status">Zarządzanie dostępem jest niedostępne w tym środowisku.</p>';
const alert = (text, query = '') => `<p role="alert">${text} <a href="${base}/exercises${query}">Spróbuj ponownie</a></p>`;
const ATTEMPTS = 'Nie udało się wczytać oddanych testów.';
const ACCESS = 'Nie udało się wczytać dostępu do testu, więc nie można nim teraz zarządzać.';
const BOTH = 'Nie udało się wczytać oddanych testów ani dostępu do testu.';
const FORM = '<form data-grant="true"></form>';
const TASK = '<h2>Test planowania — wersja 3</h2>';

const definition = { title: 'Test planowania', kind: 'competency_test', instructions: 'Zaplanuj działanie', expectedOutput: 'Plan',
  durationMinutes: 20, criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] };
const answer = { attemptId, workSample: 'Plan: cel i ryzyka.', definitionId, companyId, applicationId, recruitmentId, reviews: [] };

const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, mocks) {
  const absolute = root + file;
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}

const link = { __esModule: true, default: props => createElement('a', { href: props.href }, props.children) };
const navigation = { notFound() { throw new Error('notFound'); } };

/** list, access: odpowiedź zastępująca udany odczyt. */
async function render({ canEdit = true, allowed = true, list, access, search = {} } = {}) {
  const calls = [];
  const row = { id: definitionId, company_id: companyId, recruitment_id: recruitmentId, version: 3, definition };
  const client = {
    from() {
      const query = { select: () => query, eq: () => query, order: () => query, limit: () => query, gt: () => query,
        maybeSingle: async () => ({ data: row, error: null }),
        then: (resolve, reject) => Promise.resolve({ data: [row], error: null }).then(resolve, reject) };
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'list_competency_test_attempts') return list ?? { data: [{ id: attemptId, state: 'submitted', version: 3 }], error: null };
      if (name === 'list_competency_test_access') return access ?? { data: { cancelled: false, shortlisted: true, access: [] }, error: null };
      if (name === 'read_competency_test_response') return { data: answer, error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  const page = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/exercises/page.tsx', {
    'next/link': link, 'next/navigation': navigation,
    [LIB + 'behavior-context']: { loadBehaviorContext: async () => ({ client, canEdit, candidate: { first_name: 'Anna', last_name: 'Nowak' },
      application: { status: 'in_progress' }, recruitment: { status: 'open' }, position: { status: 'active' } }) },
    [LIB + 'behavior-assessment']: behaviorAssessment,
    [LIB + 'exercise-context']: { exerciseUuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
    [LIB + 'competency-staff-response']: staffResponse,
    [LIB + 'competency-staff']: staff,
    [LIB + 'competency-access']: staffAccess,
    [LIB + 'screening-closed']: screeningClosed,
    [LIB + 'polish-date-time']: polishDateTime,
    '../../../competency-forms': { CompetencyGrantForm: () => createElement('form', { 'data-grant': true }), CompetencyReviewForm: () => null },
    [LIB + 'individual-questions']: { loadCandidateIndividualQuestions: async () => null },
    '../../../candidate-individual-questions': { CandidateIndividualQuestions: () => null },
    [LIB + 'candidate-report-competency']: { competencyScreensMode: () => 'live',
      competencyScreenAccess: async mode => ({ allowed: mode === 'live' && allowed, refusal: mode === 'live' && !allowed ? 'Brak pakietu.' : null }) },
  });
  const element = await page.default({ params: Promise.resolve({ companyId, recruitmentId, applicationId }), searchParams: Promise.resolve(search) });
  return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), calls };
}

const count = (html, text) => html.split(text).length - 1;
function clean(html, label) {
  assert.ok(!html.includes(RAW), `${label}: surowy błąd`);
  assert.ok(html.includes(TASK), `${label}: lista zadań zostaje`);
}

test('udane odczyty: oddany test i formularz dostępu jak dotąd, bez komunikatu', async () => {
  const { html, calls } = await render();
  clean(html, 'sukces');
  assert.ok(html.includes('Odpowiedź kandydata · wersja zadania 3') && html.includes(FORM), html);
  assert.ok(!html.includes('role="alert"') && !html.includes('Spróbuj ponownie') && !html.includes('niedostępn'), html);
  assert.deepEqual(calls, ['list_competency_test_attempts', 'list_competency_test_access']);
});

test('chwilowy błąd odczytu oddanych testów: zdanie z ponowieniem, dostęp działa', async () => {
  for (const code of TEMPORARY) {
    const { html } = await render({ list: failure(code) });
    clean(html, code);
    assert.ok(html.includes(alert(ATTEMPTS)), `${code}: ${html}`);
    assert.equal(count(html, 'role="alert"'), 1);
    assert.ok(!html.includes(NO_ATTEMPTS) && !html.includes('Brak oddanych testów') && html.includes(FORM), code);
  }
});

test('chwilowy błąd odczytu dostępu: zdanie z ponowieniem, bez formularza, oddane testy zostają', async () => {
  for (const code of TEMPORARY) {
    const { html } = await render({ access: failure(code) });
    clean(html, code);
    assert.ok(html.includes(alert(ACCESS)), `${code}: ${html}`);
    assert.equal(count(html, 'role="alert"'), 1);
    assert.ok(!html.includes(NO_ACCESS) && !html.includes('<form') && !html.includes('shortliście'), code);
    assert.ok(html.includes('Odpowiedź kandydata · wersja zadania 3'), code);
  }
});

test('oba odczyty nieudane: jedno zdanie, nie dwa', async () => {
  for (const code of TEMPORARY) {
    const { html } = await render({ list: failure(code), access: failure('57014') });
    clean(html, code);
    assert.ok(html.includes(alert(BOTH)), `${code}: ${html}`);
    assert.equal(count(html, 'Nie udało się'), 1);
    assert.equal(count(html, 'Spróbuj ponownie'), 1);
    assert.ok(!html.includes('<form') && !html.includes(NO_ACCESS) && !html.includes(NO_ATTEMPTS), code);
  }
});

test('brak funkcji w bazie i odmowa: dotychczasowe zdania, bez „spróbuj ponownie”', async () => {
  for (const code of LASTING) {
    const { html } = await render({ list: failure(code), access: failure(code) });
    clean(html, code);
    assert.ok(html.includes(NO_ATTEMPTS) && html.includes(NO_ACCESS), `${code}: ${html}`);
    assert.ok(!html.includes('role="alert"') && !html.includes('<form'), code);
  }
});

test('jeden odczyt chwilowo nieudany, drugi trwale niedostępny: każdy ma swoje zdanie', async () => {
  const first = (await render({ list: failure('57014'), access: failure('PGRST202') })).html;
  assert.ok(first.includes(alert(ATTEMPTS)) && first.includes(NO_ACCESS), first);
  const second = (await render({ list: failure('PT404'), access: failure('57014') })).html;
  assert.ok(second.includes(NO_ATTEMPTS) && second.includes(alert(ACCESS)), second);
});

test('ponowienie zostaje na tej samej stronie listy zadań', async () => {
  const { html } = await render({ access: failure('57014'), search: { after: afterId } });
  assert.ok(html.includes(alert(ACCESS, `?after=${afterId}`)), html);
});

test('widz i firma bez pakietu: żadnego odczytu i żadnego z tych zdań', async () => {
  for (const options of [{ canEdit: false }, { allowed: false }]) {
    const { html, calls } = await render({ ...options, list: failure('57014'), access: failure('57014') });
    clean(html, JSON.stringify(options));
    assert.deepEqual(calls, []);
    assert.ok(!html.includes('Nie udało się') && !html.includes('niedostępn'), html);
  }
});

test('strona oddanego testu (?attempt=) bez zmian', async () => {
  const search = { attempt: attemptId };
  const failed = (await render({ search, list: failure('57014'), access: failure('57014') })).html;
  assert.ok(failed.includes('Nie udało się wczytać oddanego testu.') && !failed.includes(TASK), failed);
  const { html } = await render({ search, access: failure('57014') });
  assert.ok(html.includes('Raport z testu kompetencji') && html.includes(NO_ACCESS) && !html.includes('role="alert"'), html);
});
