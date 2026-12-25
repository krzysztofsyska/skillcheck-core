// ROADMAP R1 SC-014d (issue #717): ekran testu kompetencji pokazuje rekruterowi termin odpowiedzi
// jako polską datę i godzinę (czas polski), a nie surowy zapis z bazy. Strona renderowana naprawdę;
// moduły bazy i sesji są podmienione atrapami, tak jak w sc014c.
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
  grant: 'ffffffff-1111-4222-8333-444444444444',
};
const pagePath = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/exercises/page.tsx';
const LABEL = 'termin odpowiedzi';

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

function grant(state, extra = {}) {
  return { grantId: ids.grant, definitionId: ids.definition, revision: 1, startBy: '2027-01-10T10:00:00+00:00',
    state, attemptId: null, deadlineAt: null, ...extra };
}
const accessPayload = (shortlisted, access, cancelled = false) => ({ data: { cancelled, shortlisted, access }, error: null });

// Atrapa klienta: jedna wersja testu kompetencji i odpowiedzi RPC podane w teście.
function client(accessResult) {
  const rows = [{ id: ids.definition, version: 1, definition: { title: 'Test planowania', kind: 'competency_test',
    instructions: 'Zaplanuj działanie', expectedOutput: 'Plan', durationMinutes: 20,
    criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] } }];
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

async function render({ canEdit = true, accessResult = accessPayload(true, []) } = {}) {
  const mod = load(pagePath, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    '../../../../../../../../lib/behavior-context': {
      loadBehaviorContext: async () => ({ client: client(accessResult), candidate: { first_name: 'Anna', last_name: 'Nowak' }, canEdit,
        application: { status: 'in_progress' }, recruitment: { status: 'open' }, position: { status: 'active' } }),
    },
    '../../../../../../../../lib/behavior-assessment': { behaviorSchemaMissing: () => false },
    '../../../../../../../../lib/exercise-context': { exerciseUuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
    '../../../../../../../../lib/competency-staff-response': staffResponse,
    '../../../../../../../../lib/competency-staff': staff,
    '../../../../../../../../lib/competency-access': staffAccess,
    '../../../../../../../../lib/polish-date-time': polishDateTime,
    '../../../../../../../../lib/screening-closed': screeningClosed,
    '../../../competency-forms': {
      CompetencyGrantForm: () => createElement('p', null, 'FORMULARZ DOSTĘPU'),
      CompetencyReviewForm: () => null,
    },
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

const withDeadline = deadlineAt => accessPayload(true, [grant('not_started', { deadlineAt })]);

test('zima: termin 10:00 UTC pokazany jako 11:00 czasu polskiego', async () => {
  const html = await render({ accessResult: withDeadline('2027-01-10T10:00:00+00:00') });
  assert.ok(html.includes(LABEL + ' 10 stycznia 2027 11:00 (czasu polskiego)'), html);
});

test('lato: termin 10:00 UTC pokazany jako 12:00 czasu polskiego', async () => {
  const html = await render({ accessResult: withDeadline('2026-07-10T10:00:00+00:00') });
  assert.ok(html.includes(LABEL + ' 10 lipca 2026 12:00 (czasu polskiego)'), html);
});

test('przejście przez północ: 23:30 UTC 31 grudnia to 00:30 1 stycznia czasu polskiego', async () => {
  const html = await render({ accessResult: withDeadline('2026-12-31T23:30:00+00:00') });
  assert.ok(html.includes(LABEL + ' 1 stycznia 2027 00:30 (czasu polskiego)'), html);
});

test('brak terminu: nie ma tekstu „termin odpowiedzi”', async () => {
  const html = await render({ accessResult: withDeadline(null) });
  assert.ok(html.includes('Test planowania'), 'strona się renderuje');
  assert.ok(!html.includes(LABEL));
});

test('na stronie nie ma surowego zapisu ISO terminu', async () => {
  const html = await render({ accessResult: withDeadline('2027-01-10T10:00:00+00:00') });
  assert.ok(html.includes(LABEL));
  assert.ok(!html.includes('2027-01-10T10:00:00'), 'surowy zapis z bazy');
  assert.ok(!html.includes('+00:00'), 'surowa strefa z bazy');
});

test('widz (canEdit false) nie widzi terminu odpowiedzi', async () => {
  const html = await render({ canEdit: false, accessResult: withDeadline('2027-01-10T10:00:00+00:00') });
  assert.ok(!html.includes(LABEL));
  assert.ok(!html.includes('10 stycznia 2027'));
});
