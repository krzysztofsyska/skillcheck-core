// ROADMAP R1 SC-014i (issue #756): ekran testu kompetencji w zakończonym procesie mówi, dlaczego nie da się
// wydać dostępu, i nie pokazuje formularza, którego baza i tak odmówi (private.competency_eligible).
// Strona i formularz dostępu (competency-forms.tsx) renderowane naprawdę; atrapy tylko dla bazy, sesji i akcji.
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
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as screeningClosed from '../lib/screening-closed.ts';

const ids = {
  company: 'aaaaaaaa-1111-4222-8333-444444444444',
  recruitment: 'bbbbbbbb-1111-4222-8333-444444444444',
  application: 'cccccccc-1111-4222-8333-444444444444',
  definition: 'dddddddd-1111-4222-8333-444444444444',
  second: 'eeeeeeee-1111-4222-8333-444444444444',
  grant: 'ffffffff-1111-4222-8333-444444444444',
};
const base = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/applications/${ids.application}`;

const APPLICATION_CLOSED = 'Zgłoszenie jest zakończone lub wycofane.';
const RECRUITMENT_CLOSED = 'Rekrutacja jest wstrzymana lub zamknięta.';
const POSITION_ARCHIVED = 'Stanowisko jest zarchiwizowane.';
const NO_ACCESS_NOW = 'Nie można teraz wydać dostępu do testu ani zrotować linku.';
const REVOKE = 'Możesz odwołać wcześniej wydany dostęp.';
const NOT_ON_SHORTLIST = 'Tej osoby nie ma na shortliście. Nowy link do testu możesz wydać dopiero po dodaniu jej do shortlisty.';
const SCREENING_LINK = `<a href="${base}/screening">Otwórz analizę i shortlistę tej osoby</a>`;
const WITHDRAWN = 'Dostęp do testów został wycofany. Odpowiedzi i działania są niedostępne.';
const UNAVAILABLE_READ = 'Zarządzanie dostępem jest niedostępne w tym środowisku.';
const ISSUE_BUTTON = 'Wydaj dostęp do tej wersji';
const ROTATE_BUTTON = 'Rotuj link i unieważnij poprzedni';
const REVOKE_BUTTON = 'Odwołaj dostęp';

const root = fileURLToPath(new URL('../', import.meta.url));
const recruitmentDir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const pagePath = recruitmentDir + 'applications/[applicationId]/exercises/page.tsx';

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
const forms = load(recruitmentDir + 'competency-forms.tsx', {
  '../../../../../lib/competency-access': staffAccess,
  './competency-actions': { issueCompetencyGrant: action, rotateCompetencyGrant: action,
    revokeCompetencyGrant: action, saveCompetencyReview: action },
});

const grant = state => ({ grantId: ids.grant, definitionId: ids.definition, revision: 1,
  startBy: '2027-01-10T10:00:00+00:00', state, attemptId: null, deadlineAt: null });
const accessPayload = (shortlisted, access, cancelled = false) => ({ data: { cancelled, shortlisted, access }, error: null });

// Dwie wersje testu kompetencji: dostęp (jeśli jest) dotyczy pierwszej, druga nigdy go nie ma.
function client(accessResult) {
  const rows = [ids.definition, ids.second].map((id, index) => ({ id, version: index + 1, definition: {
    title: 'Test planowania', kind: 'competency_test', instructions: 'Zaplanuj działanie', expectedOutput: 'Plan',
    durationMinutes: 20, criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] } }));
  const query = { select() { return query; }, eq() { return query; }, order() { return query; }, limit() { return query; },
    gt() { return query; }, then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); } };
  return {
    from(table) { assert.equal(table, 'exercise_definition_entries'); return query; },
    async rpc(name) {
      if (name === 'list_competency_test_attempts') return { data: [], error: null };
      if (name === 'list_competency_test_access') return accessResult;
      throw new Error('unexpected rpc ' + name);
    },
  };
}

const open = { application: 'in_progress', recruitment: 'open', position: 'active' };

async function render({ statuses = open, canEdit = true, accessResult = accessPayload(true, []) } = {}) {
  const mod = load(pagePath, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    '../../../../../../../../lib/behavior-context': {
      loadBehaviorContext: async () => ({ client: client(accessResult), candidate: { first_name: 'Anna', last_name: 'Nowak' }, canEdit,
        application: { status: statuses.application }, recruitment: { status: statuses.recruitment },
        position: { status: statuses.position } }),
    },
    '../../../../../../../../lib/behavior-assessment': { behaviorSchemaMissing: () => false },
    '../../../../../../../../lib/exercise-context': { exerciseUuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
    '../../../../../../../../lib/competency-staff-response': staffResponse,
    '../../../../../../../../lib/competency-staff': staff,
    '../../../../../../../../lib/competency-access': staffAccess,
    '../../../../../../../../lib/polish-date-time': polishDateTime,
    '../../../../../../../../lib/screening-closed': screeningClosed,
    '../../../competency-forms': forms,
    '../../../../../../../../lib/individual-questions': { loadCandidateIndividualQuestions: async () => null },
    '../../../candidate-individual-questions': { CandidateIndividualQuestions: () => null },
    '../../../../../../../../lib/candidate-report-competency': {
      competencyScreensMode: () => 'preview',
      competencyScreenAccess: async () => ({ allowed: true, refusal: null }),
    },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

const count = (html, text) => html.split(text).length - 1;
const buttons = html => ({ issue: count(html, ISSUE_BUTTON + '</button>'), rotate: count(html, ROTATE_BUTTON + '</button>'),
  revoke: count(html, REVOKE_BUTTON + '</button>') });

const accessCases = [
  { name: 'bez dostępu', access: [] },
  { name: 'z dostępem do odwołania', access: [grant('not_started')] },
  { name: 'z odwołanym dostępem', access: [grant('revoked')] },
];

const closedCases = [
  { name: 'zgłoszenie odrzucone', statuses: { ...open, application: 'rejected' }, reason: APPLICATION_CLOSED },
  { name: 'kandydat zatrudniony', statuses: { ...open, application: 'hired' }, reason: APPLICATION_CLOSED },
  { name: 'rekrutacja wstrzymana', statuses: { ...open, recruitment: 'paused' }, reason: RECRUITMENT_CLOSED },
  { name: 'rekrutacja zamknięta', statuses: { ...open, recruitment: 'closed' }, reason: RECRUITMENT_CLOSED },
  { name: 'stanowisko zarchiwizowane', statuses: { ...open, position: 'archived' }, reason: POSITION_ARCHIVED },
];

for (const closed of closedCases) for (const shortlisted of [true, false]) for (const item of accessCases) {
  test(`${closed.name}, ${shortlisted ? 'na shortliście' : 'poza shortlistą'}, ${item.name}: powód zamiast formularza`, async () => {
    const html = await render({ statuses: closed.statuses, accessResult: accessPayload(shortlisted, item.access) });
    const revocable = item.access.some(row => row.state === 'not_started');
    const sentence = `${closed.reason} ${NO_ACCESS_NOW}${revocable ? ' ' + REVOKE : ''}`;
    assert.deepEqual(buttons(html), { issue: 0, rotate: 0, revoke: revocable ? 1 : 0 });
    assert.ok(html.includes(`<p role="status">${sentence}</p>`), html);
    assert.equal(count(html, closed.reason), 1);
    assert.equal(count(html, NO_ACCESS_NOW), 1);
    assert.equal(count(html, REVOKE), revocable ? 1 : 0);
    assert.ok(!html.includes('Tej osoby nie ma na shortliście'));
    assert.ok(!html.includes(SCREENING_LINK));
  });
}

for (const application of ['new', 'in_progress']) for (const recruitment of ['draft', 'open']) for (const position of ['draft', 'active']) {
  test(`proces otwarty (${application}, ${recruitment}, ${position}): bez zmian`, async () => {
    const statuses = { application, recruitment, position };
    for (const shortlisted of [true, false]) for (const item of accessCases) {
      const html = await render({ statuses, accessResult: accessPayload(shortlisted, item.access) });
      const state = item.access[0]?.state;
      assert.deepEqual(buttons(html), {
        // Druga wersja testu nie ma dostępu nigdy, pierwsza tylko w przypadku „bez dostępu”.
        issue: shortlisted ? (state ? 1 : 2) : 0,
        rotate: shortlisted && state === 'not_started' ? 1 : 0,
        revoke: state === 'not_started' ? 1 : 0,
      }, `${shortlisted} ${item.name}`);
      assert.ok(!html.includes(NO_ACCESS_NOW));
      assert.equal(html.includes(NOT_ON_SHORTLIST), !shortlisted);
      assert.equal(html.includes(SCREENING_LINK), !shortlisted);
    }
  });
}

test('zgłoszenie wycofane (cancelled): dotychczasowy komunikat, bez dodatkowego powodu', async () => {
  const html = await render({ statuses: { ...open, application: 'withdrawn' },
    accessResult: accessPayload(false, [grant('withdrawn')], true) });
  assert.ok(html.includes(WITHDRAWN));
  assert.ok(!html.includes(APPLICATION_CLOSED));
  assert.ok(!html.includes(NO_ACCESS_NOW));
  assert.ok(!html.includes(SCREENING_LINK));
  assert.deepEqual(buttons(html), { issue: 0, rotate: 0, revoke: 0 });
});

test('widz (canEdit false) w zakończonym procesie nie widzi powodu ani przycisków', async () => {
  const html = await render({ statuses: { ...open, application: 'rejected' }, canEdit: false,
    accessResult: accessPayload(false, [grant('not_started')]) });
  assert.ok(!html.includes(APPLICATION_CLOSED));
  assert.ok(!html.includes(NO_ACCESS_NOW));
  assert.deepEqual(buttons(html), { issue: 0, rotate: 0, revoke: 0 });
});

test('błąd odczytu dostępów w zakończonym procesie: tylko dotychczasowy komunikat', async () => {
  const html = await render({ statuses: { ...open, recruitment: 'closed' },
    accessResult: { data: null, error: { code: 'PGRST202', message: 'synthetic rpc error' } } });
  assert.ok(html.includes(UNAVAILABLE_READ));
  assert.ok(!html.includes(RECRUITMENT_CLOSED));
  assert.ok(!html.includes(NO_ACCESS_NOW));
  assert.deepEqual(buttons(html), { issue: 0, rotate: 0, revoke: 0 });
});
