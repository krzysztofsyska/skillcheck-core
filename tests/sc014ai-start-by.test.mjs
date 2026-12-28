// ROADMAP R1 SC-014ai (issue #1110): rekruter widzi, do kiedy kandydat musi rozpocząć wydany test, odróżnia test
// nierozpoczęty od rozpoczętego i niewysłanego, a termin stoi też obok jednorazowego linku. Strona i formularz
// renderowane naprawdę; moduły bazy i sesji są atrapami, tak jak w sc014d. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import TestRenderer from 'react-test-renderer';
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

const START = '10 stycznia 2027 11:00 (czasu polskiego)', DEADLINE = '10 stycznia 2027 12:30 (czasu polskiego)';
const attempt = { attemptId: 'eeeeeeee-1111-4222-8333-444444444444', deadlineAt: '2027-01-10T11:30:00+00:00' };
const show = (state, extra, shortlisted = true) => render({ accessResult: accessPayload(shortlisted, [grant(state, extra)]) });

for (const [name, state, extra, text] of [
  ['nierozpoczęty', 'not_started', {}, `Nie rozpoczęto · rozpoczęcie do ${START} · rewizja dostępu 1`],
  ['w trakcie', 'in_progress', attempt, `W trakcie · termin odpowiedzi ${DEADLINE} · rewizja dostępu 1`],
  ['termin minął przed rozpoczęciem', 'expired', {}, `Nie rozpoczęto do ${START} · rewizja dostępu 1`],
  ['termin minął po rozpoczęciu', 'expired', attempt, `Rozpoczęto, nie wysłano do ${DEADLINE} · rewizja dostępu 1`],
  ['wysłany', 'submitted', attempt, `Przesłano · termin odpowiedzi ${DEADLINE} · rewizja dostępu 1`],
]) test(`stan testu: ${name}`, async () => {
  const html = await show(state, extra);
  assert.ok(html.includes(`<p>${text}</p>`), html);
  assert.ok(!html.includes('Termin minął') && !html.includes('+00:00'));
});

for (const [state, label, shortlisted] of [['revoked', 'Dostęp odwołany', true], ['unavailable', 'Poza shortlistą', false]])
  test(`bez terminu rozpoczęcia, gdy link i tak nie działa: ${state}`, async () => {
    const html = await show(state, {}, shortlisted);
    assert.ok(html.includes(`<p>${label} · rewizja dostępu 1</p>`), html);
    assert.ok(!html.includes(START));
  });

test('widz nie widzi terminu rozpoczęcia', async () => {
  const html = await render({ canEdit: false, accessResult: accessPayload(true, [grant('not_started')]) });
  assert.ok(!html.includes(START));
});

test('termin stoi obok jednorazowego linku i znika razem z nim', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { act, create } = TestRenderer, LINK = 'https://broker.example.test/zadanie-kompetencyjne#grant=x';
  for (const [dates, note] of [
    [grant('not_started'), `Kandydat musi rozpocząć test do ${START}. Przekaż mu ten termin razem z linkiem.`],
    [grant('in_progress', attempt), `Kandydat już rozpoczął test. Termin odpowiedzi: ${DEADLINE}.`],
  ]) {
    const { CompetencyGrantForm } = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/competency-forms.tsx', {
      '../../../../../lib/competency-access': staffAccess,
      './competency-actions': {
        rotateCompetencyGrant: async () => ({ confirmed: true, link: LINK, linkNote: staff.competencyLinkNote(dates) }),
        issueCompetencyGrant: async () => assert.fail(), saveCompetencyReview: async () => assert.fail(),
        revokeCompetencyGrant: async () => ({ confirmed: true, message: 'Dostęp odwołany.' }),
      },
    });
    let tree;
    await act(async () => { tree = create(createElement(CompetencyGrantForm, { route: {}, definitionId: ids.definition, grant: dates, canIssue: true })); });
    const submit = index => act(async () => { React.startTransition(() => { tree.root.findAllByType('form')[index].props.action(new FormData()); }); });
    const notes = () => tree.root.findAll(node => node.type === 'p' && node.props.children === note).length;
    assert.equal(notes(), 0);
    await submit(0);
    assert.equal(notes(), 1);
    await submit(1);
    assert.equal(notes(), 0, 'po odwołaniu nie ma linku ani terminu');
    await act(async () => tree.unmount());
  }
});
