// ROADMAP R1 SC-014c (issue #714): ekran testu kompetencji (strona „exercises” pod aplikacją) mówi,
// że osoby nie ma na shortliście, prowadzi do jej dodania i wspomina o odwołaniu dostępu tylko wtedy,
// gdy jest co odwołać. Strona renderowana naprawdę; moduły bazy i sesji są podmienione atrapami.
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
const base = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/applications/${ids.application}`;
const screeningLink = `<a href="${base}/screening">Otwórz analizę i shortlistę tej osoby</a>`;
const NOT_ON_SHORTLIST = 'Tej osoby nie ma na shortliście. Nowy link do testu możesz wydać dopiero po dodaniu jej do shortlisty.';
const REVOKE = 'Możesz odwołać wcześniej wydany dostęp.';
const UNAVAILABLE_READ = 'Zarządzanie dostępem jest niedostępne w tym środowisku.';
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

async function render({ canEdit = true, accessResult = accessPayload(false, []) } = {}) {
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

test('osoba poza shortlistą bez dostępów: komunikat i link do analizy, bez mowy o odwołaniu', async () => {
  const html = await render({ accessResult: accessPayload(false, []) });
  assert.ok(html.includes(NOT_ON_SHORTLIST));
  assert.ok(html.includes(screeningLink), 'link do analizy i shortlisty z dokładnym adresem');
  assert.ok(!html.includes(REVOKE));
  assert.ok(!html.includes(UNAVAILABLE_READ));
});

test('osoba poza shortlistą z aktywnym dostępem (stan unavailable): mówi też o odwołaniu', async () => {
  const html = await render({ accessResult: accessPayload(false, [grant('unavailable')]) });
  assert.ok(html.includes(NOT_ON_SHORTLIST + ' ' + REVOKE), 'odwołanie w tym samym akapicie');
  assert.ok(html.includes(screeningLink));
  assert.ok(html.includes('Poza shortlistą'), 'stan dostępu jest pokazany');
});

test('osoba poza shortlistą tylko z odwołanym dostępem: bez mowy o odwołaniu, z linkiem', async () => {
  const html = await render({ accessResult: accessPayload(false, [grant('revoked')]) });
  assert.ok(html.includes(NOT_ON_SHORTLIST));
  assert.ok(!html.includes(REVOKE), 'nie ma czego odwoływać');
  assert.ok(html.includes(screeningLink));
  assert.ok(html.includes('Dostęp odwołany'));
});

test('osoba poza shortlistą, gdy odczyt dostępów się nie powiódł: ani zdanie, ani link', async () => {
  const html = await render({ accessResult: { data: null, error: { code: 'PGRST202', message: 'synthetic rpc error' } } });
  assert.ok(!html.includes(NOT_ON_SHORTLIST));
  assert.ok(!html.includes(REVOKE));
  assert.ok(!html.includes(screeningLink));
  assert.ok(html.includes(UNAVAILABLE_READ), 'zostaje dotychczasowy komunikat o niedostępnym zarządzaniu');
});

test('osoba na shortliście: żadnego z nowych tekstów ani linku', async () => {
  const html = await render({ accessResult: accessPayload(true, [grant('not_started')]) });
  assert.ok(!html.includes(NOT_ON_SHORTLIST));
  assert.ok(!html.includes(REVOKE));
  assert.ok(!html.includes(screeningLink));
  assert.ok(!html.includes('Otwórz analizę i shortlistę tej osoby'));
  assert.ok(html.includes('FORMULARZ DOSTĘPU'), 'formularz wydania nadal jest na stronie');
});

test('osoba z zakończonym dostępem (cancelled): dotychczasowy komunikat, bez nowych tekstów', async () => {
  const html = await render({ accessResult: accessPayload(false, [grant('revoked')], true) });
  assert.ok(html.includes('Dostęp do testów został wycofany.'));
  assert.ok(!html.includes(NOT_ON_SHORTLIST));
  assert.ok(!html.includes(screeningLink));
});

test('widz (canEdit false) nie widzi żadnego z tych tekstów', async () => {
  const html = await render({ canEdit: false, accessResult: accessPayload(false, [grant('unavailable')]) });
  assert.ok(!html.includes(NOT_ON_SHORTLIST));
  assert.ok(!html.includes(REVOKE));
  assert.ok(!html.includes(screeningLink));
  assert.ok(!html.includes(UNAVAILABLE_READ));
});

test('competencyAccessRevocable: odwołany, wycofany i wygasły nie są odwoływalne, pozostałe stany tak', () => {
  for (const state of ['revoked', 'withdrawn', 'expired']) assert.equal(staffAccess.competencyAccessRevocable({ state }), false, state);
  for (const state of ['not_started', 'in_progress', 'submitted', 'unavailable']) assert.equal(staffAccess.competencyAccessRevocable({ state }), true, state);
});

test('formularz dostępu korzysta z tej samej reguły, a nie z własnej listy stanów', () => {
  const forms = readFileSync(new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/competency-forms.tsx', import.meta.url), 'utf8');
  assert.match(forms, /competencyAccessRevocable\(grant\)/);
  assert.doesNotMatch(forms, /\['revoked','withdrawn','expired'\]/);
  const source = readFileSync(new URL('../' + pagePath, import.meta.url), 'utf8');
  assert.match(source, /access\.access\.some\(competencyAccessRevocable\)/);
});
