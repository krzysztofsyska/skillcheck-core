// SC-014n (issue #812): strona oddanego testu kompetencji (?attempt=…) przy nieudanym odczycie listy prób,
// odpowiedzi albo wersji zadania mówi, że nie udało się go wczytać, i daje ponowienie, zamiast udawać, że strony
// nie ma. „Nie znaleziono” zostaje dla próby, której nie ma, która jest cudza, nieoddana albo niedostępna.
// Strona, lib/behavior-context, lib/company-access (role) i lib/competency-staff działają naprawdę; atrapami są
// klient bazy, nawigacja (notFound rzuca), formularze i sprawdzenie pakietu. Dane fikcyjne.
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
import { competencyScreenAccess } from '../lib/candidate-report-competency.ts';
import * as paidPackage from '../lib/paid-package-screens.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as screeningClosed from '../lib/screening-closed.ts';

const LIB = '../../../../../../../../lib/';
const id = suffix => `90000000-0000-4000-8000-0000000000${suffix}`;
const companyId = id('c1'), otherCompanyId = id('c2');
const recruitmentId = id('a1'), foreignRecruitmentId = id('a3');
const applicationId = id('b1'), otherApplicationId = id('b2'), foreignApplicationId = id('b3');
const candidateId = id('d1'), positionId = id('d2'), definitionId = id('d3');
const ownerId = id('e1'), memberId = id('e2');
const attemptId = id('f1'), otherApplicationAttemptId = id('f2'), foreignAttemptId = id('f3'),
  runningAttemptId = id('f4'), missingAttemptId = id('ff');
const staffRoles = ['owner', 'recruiter'];
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';
const WORK = 'Plan: cel i ryzyka.';
const base = `/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${applicationId}`;

const failure = code => ({ data: null, error: { code, message: RAW, details: RAW, hint: RAW } });
// 57014: przekroczony czas; pusty kod: błąd sieci w postgrest-js; PT409 i 55P03: blokada wiersza; reszta: inne błędy.
const FAILURES = ['57014', '', 'XX000', '42501', 'PT409', '55P03', 'PGRST202', undefined];

const failedPage = (attempt = attemptId) => `<main class="workspace"><section><a href="${base}/assessments">← Etapy oceny</a>`
  + '<h1>Wykonanie zadań — Anna Nowak</h1>'
  + `<p role="alert">Nie udało się wczytać oddanego testu. <a href="${base}/exercises?attempt=${attempt}">Spróbuj ponownie</a></p></section></main>`;

const definition = { title: 'Test planowania', kind: 'competency_test', instructions: 'Zaplanuj działanie', expectedOutput: 'Plan',
  durationMinutes: 20, criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] };
const answer = { attemptId, workSample: WORK, definitionId, companyId, applicationId, recruitmentId, reviews: [] };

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
const navigation = { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } };

/** list, response, version: odpowiedź zastępująca udany odczyt. paid=false: firma bez pakietu (tryb produkcyjny). */
async function render({ role = 'owner', company = companyId, recruitment = recruitmentId, application = applicationId,
  attempt = attemptId, list, response, version, form, paid = true, packageRefusal = 'Brak pakietu.' } = {}) {
  const applications = [[applicationId, companyId, recruitmentId], [otherApplicationId, companyId, recruitmentId],
    [foreignApplicationId, otherCompanyId, foreignRecruitmentId]]
    .map(([appId, company_id, recruitment_id]) => ({ id: appId, company_id, recruitment_id, candidate_id: candidateId, status: 'in_progress' }));
  const rows = {
    companies: [{ id: companyId, owner_id: ownerId }],
    company_members: role === 'owner' ? [] : [{ company_id: companyId, user_id: memberId, role }],
    applications,
    recruitments: [{ id: recruitmentId, company_id: companyId, position_id: positionId, status: 'open' }],
    candidates: [{ id: candidateId, company_id: companyId, first_name: 'Anna', last_name: 'Nowak' }],
    positions: [{ id: positionId, company_id: companyId, status: 'active' }],
    exercise_definition_entries: [{ id: definitionId, company_id: companyId, recruitment_id: recruitmentId, version: 3, definition }],
  };
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: role === 'owner' ? ownerId : memberId } } }) },
    from(table) {
      const filters = [];
      let columns;
      const found = () => rows[table].filter(row => filters.every(([c, v]) => row[c] === v));
      const query = {
        select: value => { columns = value; return query; },
        eq: (column, value) => { filters.push([column, value]); return query; },
        order: () => query, limit: () => query, gt: () => query,
        maybeSingle: async () => {
          if (columns !== 'id,version,definition') return { data: found()[0] ?? null, error: null };
          calls.push('version');
          return version ?? { data: found()[0] ?? null, error: null };
        },
        then: (resolve, reject) => Promise.resolve({ data: found(), error: null }).then(resolve, reject),
      };
      return query;
    },
    async rpc(name, args) {
      calls.push(name);
      if (name === 'list_competency_test_access') return { data: { cancelled: false, shortlisted: true, access: [] }, error: null };
      if (name === 'list_competency_test_attempts') {
        if (list) return list;
        const byApplication = { [applicationId]: [{ id: attemptId, state: 'submitted', version: 3 },
          { id: runningAttemptId, state: 'in_progress', version: 3 }],
          [otherApplicationId]: [{ id: otherApplicationAttemptId, state: 'submitted', version: 3 }] };
        return { data: byApplication[args.target] ?? [], error: null };
      }
      if (name === 'read_competency_test_response') {
        assert.equal(args.target, attemptId, 'odczytano odpowiedź spoza listy tego zgłoszenia');
        return response ?? { data: answer, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const context = load('lib/behavior-context.ts', { 'next/navigation': navigation, './company-access': access });
  const page = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/exercises/page.tsx', {
    'next/link': link, 'next/navigation': navigation,
    [LIB + 'behavior-context']: context,
    [LIB + 'behavior-assessment']: { behaviorSchemaMissing: () => false },
    [LIB + 'exercise-context']: { exerciseUuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
    [LIB + 'competency-staff-response']: staffResponse,
    [LIB + 'competency-staff']: staff,
    [LIB + 'competency-access']: staffAccess,
    [LIB + 'screening-closed']: screeningClosed,
    [LIB + 'polish-date-time']: polishDateTime,
    '../../../competency-forms': { CompetencyGrantForm: () => null, CompetencyReviewForm: form ?? (() => createElement('form', { 'data-review': true })) },
    [LIB + 'individual-questions']: { loadCandidateIndividualQuestions: async () => null },
    '../../../candidate-individual-questions': { CandidateIndividualQuestions: () => null },
    [LIB + 'candidate-report-competency']: {
      competencyScreensMode: () => (paid ? 'preview' : 'live'),
      competencyScreenAccess: async mode => ({ allowed: mode === 'preview', refusal: mode === 'live' ? packageRefusal : null,
        ...(mode === 'live' && packageRefusal === paidPackage.PAID_PACKAGE_CHECK_FAILED_TEXT ? { checkFailed: true } : {}) }),
    },
  });
  const element = await page.default({
    params: Promise.resolve({ companyId: company, recruitmentId: recruitment, applicationId: application }),
    searchParams: Promise.resolve(attempt === null ? {} : { attempt }),
  });
  return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), calls };
}

const notFound = (options, label) => assert.rejects(render(options), { message: 'notFound' }, label);

test('udany odczyt: raport, odpowiedź i formularz oceny jak dotąd, bez alertu', async () => {
  for (const role of staffRoles) {
    const { html, calls } = await render({ role });
    assert.ok(html.includes(`<li><a href="${base}/exercises?attempt=${attemptId}">Odpowiedź kandydata · wersja zadania 3</a></li></ol>`
      + '<h3>Raport z testu kompetencji</h3><p>Test planowania · wersja zadania 3</p>'), html);
    assert.ok(html.includes(`<p class="cv-text">${WORK}</p>`), role);
    assert.ok(html.includes('<p>Odpowiedź oczekuje na ocenę rekrutera.</p><form data-review="true"></form></section>'), role);
    assert.ok(!html.includes('role="alert"'), role);
    assert.deepEqual(calls, ['list_competency_test_attempts', 'list_competency_test_access', 'read_competency_test_response', 'version'], role);
  }
});

// SC-014af (#1079): poprawka oceny zaczyna się od najnowszej zapisanej oceny, a pierwsza ocena od pustego formularza.
test('formularz oceny: pierwsza ocena jest pusta, kolejna ma oceny i cytaty z najnowszej wersji', async () => {
  const { CompetencyReviewForm: form } = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/competency-forms.tsx', {
    './competency-actions': { saveCompetencyReview: async () => ({}) }, '../../../../../lib/competency-access': staffAccess });
  const review = (number, rating, evidence, score) => ({ company_id: companyId, application_id: applicationId, recruitment_id: recruitmentId,
    attempt_id: attemptId, definition_entry_id: definitionId, version: number, policy_version: 'competency-test-rubric-v1',
    coverage: 1, status: 'review_required', score, observations: [{ criterionIndex: 0, rating, evidence }] });
  const reviews = [review(1, 'below', 'Plan', 0), review(2, 'above', 'cel i ryzyka', 100)];
  const fields = html => [/<option value="(\w+)" selected="">/.exec(html)?.[1], /<textarea[^>]*>([^<]*)<\/textarea>/.exec(html)?.[1].trim(), html.includes('Pola zawierają poprzednią ocenę.')];
  assert.deepEqual(fields((await render({ form })).html), ['insufficient_data', '', false]);
  assert.deepEqual(fields((await render({ form, response: { data: { ...answer, reviews }, error: null } })).html), ['above', 'cel i ryzyka', true]);
});

test('nieudany odczyt listy, odpowiedzi albo wersji zadania: zdanie z ponowieniem, bez formularza i surowego błędu', async () => {
  for (const role of staffRoles) for (const code of FAILURES) for (const read of ['list', 'response', 'version']) {
    const { html, calls } = await render({ role, [read]: failure(code) });
    assert.equal(html, failedPage(), `${role} ${read} ${code}`);
    assert.ok(!html.includes(RAW) && !html.includes('Brak oddanych testów') && !html.includes('<form'), role);
    if (read === 'list') assert.ok(!calls.includes('read_competency_test_response'), role);
    if (read === 'response') assert.ok(!calls.includes('version'), role);
  }
});

test('nieudany odczyt listy nie zdradza próby: każdy id daje tę samą stronę, różni się tylko adres ponowienia', async () => {
  for (const attempt of [missingAttemptId, foreignAttemptId, otherApplicationAttemptId, runningAttemptId]) {
    const { html } = await render({ attempt, list: failure('57014') });
    assert.equal(html, failedPage(attempt), attempt);
  }
});

test('PT404 przy liście (brak dostępu, wycofanie) albo przy odpowiedzi: nadal „nie znaleziono”', async () => {
  for (const role of staffRoles) for (const read of ['list', 'response'])
    await notFound({ role, [read]: failure('PT404') }, `${role} ${read}`);
});

test('próba nieistniejąca, nieoddana, innego zgłoszenia i innej firmy: „nie znaleziono” bez odczytu odpowiedzi', async () => {
  for (const role of staffRoles)
    for (const attempt of [missingAttemptId, runningAttemptId, otherApplicationAttemptId, foreignAttemptId, 'zly-id'])
      await notFound({ role, attempt }, `${role} ${attempt}`);
});

test('zgłoszenie albo firma spoza dostępu: „nie znaleziono” także przy zepsutych odczytach', async () => {
  for (const role of staffRoles) {
    await notFound({ role, application: foreignApplicationId, list: failure('57014') }, `${role} cudze zgłoszenie`);
    await notFound({ role, company: otherCompanyId, recruitment: foreignRecruitmentId, application: foreignApplicationId,
      list: failure('57014') }, `${role} cudza firma`);
  }
});

test('widz i firma bez pakietu: „nie znaleziono” z id próby, bez czytania prób', async () => {
  for (const options of [{ role: 'viewer' }, { role: 'owner', paid: false }, { role: 'recruiter', paid: false }]) {
    await notFound({ ...options, list: failure('57014') }, `${options.role} ${options.paid}`);
    const { html, calls } = await render({ ...options, attempt: null });
    assert.ok(!html.includes('Oddane testy kompetencji') && !html.includes('role="alert"'), html);
    assert.deepEqual(calls, []);
  }
});

test('nieudane sprawdzenie pakietu: zdanie z ponowieniem dla każdego id, bez czytania prób; widz i błędny id bez zmian', async () => {
  const unknown = { paid: false, packageRefusal: paidPackage.PAID_PACKAGE_CHECK_FAILED_TEXT };
  for (const role of staffRoles) {
    for (const attempt of [attemptId, missingAttemptId, foreignAttemptId]) {
      const { html, calls } = await render({ ...unknown, role, attempt });
      assert.equal(html, failedPage(attempt), `${role} ${attempt}`);
      assert.deepEqual(calls, [], role);
    }
    await notFound({ ...unknown, role, attempt: 'zly-id' }, role);
  }
  // Atrapa kopiuje regułę strony: bez prawa edycji tryb ekranu to null, więc odmowa pakietu nie powstaje.
  await notFound({ ...unknown, role: 'viewer' }, 'widz');
});

test('competencyScreenAccess: checkFailed tylko przy nieudanym odczycie pakietu, nie przy jego braku', async () => {
  const answered = reply => ({ rpc: async () => reply });
  const failed = await competencyScreenAccess('live', answered(failure('57014')), companyId);
  assert.deepEqual(failed, { allowed: false, refusal: paidPackage.PAID_PACKAGE_CHECK_FAILED_TEXT, checkFailed: true });
  const missing = await competencyScreenAccess('live', answered({ data: [], error: null }), companyId);
  assert.equal(missing.allowed, false);
  assert.ok(missing.refusal && !('checkFailed' in missing), JSON.stringify(missing));
  for (const mode of ['preview', null]) assert.ok(!('checkFailed' in await competencyScreenAccess(mode, answered(failure('57014')), companyId)));
});

test('strona bez id próby: nieudany odczyt listy nie udaje oddanego testu ani jego braku (zdania: SC-014q)', async () => {
  for (const role of staffRoles) for (const code of [...FAILURES, 'PT404']) {
    const { html } = await render({ role, attempt: null, list: failure(code) });
    const lasting = ['42501', 'PGRST202', 'PT404'].includes(code);
    assert.ok(html.includes(`<h2>Oddane testy kompetencji</h2>${lasting ? '<p>Odczyt prób jest niedostępny.</p>'
      : `<p role="alert">Nie udało się wczytać oddanych testów. <a href="${base}/exercises">Spróbuj ponownie</a></p>`}</section>`), `${role} ${code}`);
    assert.ok(!html.includes('Brak oddanych testów') && !html.includes(RAW), role);
  }
});

test('udany odczyt z niezgodnymi danymi: zachowanie bez zmian', async () => {
  await notFound({ version: { data: null, error: null } }, 'brak wersji zadania');
  await notFound({ version: failure('22P02') }, 'błędny id wersji');
  await notFound({ response: { data: { ...answer, definitionId: 7 }, error: null } }, 'definitionId nie jest tekstem');
  await assert.rejects(render({ response: { data: null, error: null } }), { message: 'Brak odpowiedzi.' });
  await assert.rejects(render({ response: { data: { ...answer, applicationId: otherApplicationId }, error: null } }),
    { message: 'Niezgodne powiązanie odpowiedzi.' });
});
