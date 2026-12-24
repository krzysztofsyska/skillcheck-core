// SC-016ab (issue #772): arkusz oceny zadania mówi, czy zapis blokuje rola (tylko do odczytu), czy zakończony
// proces (dokładny powód z closedProcessReason + neutralne zdanie). Przy nieznanym statusie: tylko neutralne zdanie.
// Strona exercises/[definitionId]/page.tsx renderowana naprawdę; dostęp, baza i formularze są atrapami;
// behavior-assessment, screening-closed, assessment-center-* i prawdziwy PairedAssessorSheets są prawdziwe. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as behavior from '../lib/behavior-assessment.ts';
import * as closed from '../lib/screening-closed.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as acReport from '../lib/assessment-center-report.ts';
import * as acPair from '../lib/assessment-center-pair.ts';
import * as acPreview from '../lib/assessment-center-preview.ts';
import * as paidScreens from '../lib/paid-package-screens.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), definition: id('d'), candidate: id('5'),
  position: id('f'), owner: id('1'), recruiter: id('2') };
const WINTER = '2027-01-10T10:00:00+00:00', SUMMER = '2026-07-10T10:00:00+00:00';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/exercises/[definitionId]/page.tsx';
const PAIRED = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/paired-assessor-sheets.tsx';
const UP = '../'.repeat(9) + 'lib/';        // importy strony
const PAIRED_UP = '../'.repeat(5) + 'lib/'; // importy komponentu sparowanych arkuszy

// Statusy znane z lib/supabase/database.types.ts (applications, recruitments, positions).
const APPLICATION_STATUSES = ['new', 'in_progress', 'rejected', 'withdrawn', 'hired'];
const RECRUITMENT_STATUSES = ['draft', 'open', 'paused', 'closed'];
const POSITION_STATUSES = ['draft', 'active', 'archived'];

const ROLE_TEXT = 'Masz dostęp tylko do odczytu.';
const NEUTRAL = 'Nie można teraz zapisać nowej oceny. Historia pozostaje dostępna.';
const FORM = 'FORMULARZ-OCENY';
const HISTORY = 'Historia obserwacji';
const APPLICATION_REASON = 'Zgłoszenie jest zakończone lub wycofane.';
const RECRUITMENT_REASON = 'Rekrutacja jest wstrzymana lub zamknięta.';
const POSITION_REASON = 'Stanowisko jest zarchiwizowane.';
const REASONS = [APPLICATION_REASON, RECRUITMENT_REASON, POSITION_REASON];
const MODULE_OFF = 'Zapis i historia obserwacji nie są jeszcze dostępne w tym środowisku.';
const PAIR_CLOSED_OLD = 'Proces jest zamknięty';
// SC-016ac (issue #791): sekcja arkuszy asesorów podaje ten sam powód i mówi, czego nie można zrobić w niej.
const pairClosed = reason => `<section><h2>Niezależne arkusze asesorów</h2><p role="status">${reason} Nie można teraz oddać niezależnego arkusza.</p></section>`;
const roles = ['editor', 'viewer'];

const criteria = [{ competency: 'Planowanie', below: 'Nie', meets: 'Tak', above: 'Więcej' }];
const competencyTest = { title: 'Zadanie próbne', kind: 'competency_test', instructions: 'Zaplanuj', expectedOutput: 'Plan',
  durationMinutes: 20, criteria };
const assessmentCenter = { ...competencyTest, kind: 'assessment_center' };
const snapshot = { title: 'Planista', description: 'Opis', autonomy_level: null, tasks: [], kpis: [], required_competencies: [], required_behaviors: [] };
const observation = { id: 'o1', version: 1, author_id: ids.owner, created_at: WINTER, work_sample: '',
  observations: [{ criterionIndex: 0, rating: 'meets', evidence: 'Notatka testowa' }] };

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

const count = (html, text) => html.split(text).length - 1;
const stub = text => () => createElement('span', null, text);
const REASON_BY_NAME = { application: APPLICATION_REASON, recruitment: RECRUITMENT_REASON, position: POSITION_REASON };

// Atrapa bazy strony: rubryka zadania i historia obserwacji (`history.error` = brak modułu w bazie).
function pageClient(history, definition) {
  const row = { id: ids.definition, company_id: ids.company, recruitment_id: ids.recruitment, exercise_id: id('e'), version: 1,
    definition, position_id: ids.position, position_updated_at: WINTER, position_snapshot: snapshot };
  return {
    from(table) {
      const result = table === 'exercise_definition_entries' ? { data: row, error: null } : history;
      const query = {
        maybeSingle: async () => (table === 'exercise_definition_entries' ? result : { data: history.data?.[0] ?? null, error: history.error }),
        then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
      };
      for (const step of ['select', 'eq', 'order', 'limit', 'lt']) query[step] = () => query;
      return query;
    },
  };
}

// Renderuje stronę. `paired` to już rozwiązany wynik prawdziwego PairedAssessorSheets (albo null).
async function render({ role = 'editor', application = 'in_progress', recruitment = 'open', position = 'active',
  schemaMissing = false, before, definition = competencyTest, paired = null } = {}) {
  const history = schemaMissing ? { data: null, error: { code: '42P01', message: 'relation does not exist' } }
    : { data: [observation], error: null };
  const context = { client: pageClient(history, definition), canEdit: role === 'editor', user: { id: ids.owner },
    company: { id: ids.company, owner_id: ids.owner }, base: '/zadania',
    application: { status: application, candidate_id: ids.candidate },
    recruitment: { id: ids.recruitment, name: 'Rekrutacja testowa', status: recruitment, position_id: ids.position },
    position: { id: ids.position, title: 'Planista', status: position, updated_at: WINTER },
    candidate: { first_name: 'Anna', last_name: 'Nowak' } };
  const mocks = {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [UP + 'behavior-context']: { loadBehaviorContext: async () => context },
    [UP + 'behavior-assessment']: behavior,
    [UP + 'exercise-context']: { exerciseUuid: UUID },
    [UP + 'screening-closed']: closed,
    [UP + 'assessment-center-report']: acReport,
    [UP + 'entry-author']: { loadEntryAuthorLabels: async () => () => 'Autor testowy' },
    [UP + 'polish-date-time']: polishDateTime,
    '../../../../exercise-observation-form': { ExerciseObservationForm: stub(FORM) },
    '../../../../paired-assessor-sheets': { PairedAssessorSheets: () => paired },
  };
  const page = load(PAGE, mocks);
  const element = await page.default({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application, definitionId: ids.definition }),
    searchParams: Promise.resolve(before === undefined ? {} : { before }),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

// Prawdziwy PairedAssessorSheets w zamkniętym procesie; ustawienia podglądu AC tylko na czas wywołania.
async function pairedSheets(report, { application = 'hired', recruitment = 'open', position = 'active' } = {}) {
  const context = {
    client: { async rpc(name) { return name === 'ac_find_pair' ? { data: 'pair-1', error: null } : { data: report, error: null }; } },
    company: { id: ids.company, owner_id: ids.owner }, user: { id: ids.owner }, canEdit: true,
    application: { status: application }, recruitment: { id: ids.recruitment, status: recruitment },
    position: { id: ids.position, status: position, updated_at: WINTER },
  };
  const mocks = {
    [PAIRED_UP + 'behavior-context']: { loadBehaviorContext: async () => context },
    [PAIRED_UP + 'behavior-assessment']: behavior,
    [PAIRED_UP + 'screening-closed']: closed,
    [PAIRED_UP + 'assessment-center-pair']: acPair,
    [PAIRED_UP + 'assessment-center-preview']: acPreview,
    [PAIRED_UP + 'assessment-center-package']: { AC_PACKAGE_MISSING_TEXT: 'Brak pakietu testowy', loadAcPackageState: async () => 'active' },
    [PAIRED_UP + 'paid-package-screens']: paidScreens,
    [PAIRED_UP + 'assessment-center-session-export']: { acAssessorLabels: () => () => 'Asesor testowy',
      loadAcTeam: async () => [], loadAcAssessorNames: async () => [] },
    [PAIRED_UP + 'polish-date-time']: polishDateTime,
    './paired-assessor-actions': { assignAssessmentCenterPair: () => null, submitAssessmentCenterSheet: () => null },
    './paired-assessor-form': { PairedAssessorAssignmentForm: () => null, PairedAssessorForm: () => null },
  };
  const mod = load(PAIRED, mocks);
  const saved = { preview: process.env.AC_PAIRED_SHEETS_PREVIEW, env: process.env.VERCEL_ENV };
  process.env.AC_PAIRED_SHEETS_PREVIEW = 'true';
  process.env.VERCEL_ENV = 'preview';
  try {
    return await mod.PairedAssessorSheets({ route: { companyId: ids.company, recruitmentId: ids.recruitment,
      applicationId: ids.application, definitionId: ids.definition }, definition: assessmentCenter });
  } finally {
    for (const [key, value] of [['AC_PAIRED_SHEETS_PREVIEW', saved.preview], ['VERCEL_ENV', saved.env]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

// Jedna reguła dla każdego połączenia roli i statusów. Zwraca, czego strona musi (lub nie może) pokazać.
function expectNotice(html, { role, application, recruitment, position }, cursor = false) {
  const known = APPLICATION_STATUSES.includes(application) && RECRUITMENT_STATUSES.includes(recruitment)
    && POSITION_STATUSES.includes(position);
  const open = known && behavior.behaviorEditingOpen(application, recruitment, position);
  const reason = known ? closed.closedProcessReason({ application: { status: application }, recruitment: { status: recruitment },
    position: { status: position } }) : null;
  if (role === 'viewer') {
    assert.equal(count(html, ROLE_TEXT), 1, html);
    assert.equal(count(html, NEUTRAL), 0, html);
    REASONS.forEach(text => assert.equal(count(html, text), 0, html));
  } else if (open) {
    assert.equal(count(html, ROLE_TEXT), 0, html);
    assert.equal(count(html, NEUTRAL), 0, html);
    REASONS.forEach(text => assert.equal(count(html, text), 0, html));
  } else if (reason) {
    assert.equal(count(html, ROLE_TEXT), 0, html);
    assert.equal(count(html, `${reason} ${NEUTRAL}`), 1, html);
    assert.equal(count(html, NEUTRAL), 1, html);
    REASONS.forEach(text => assert.equal(count(html, text), text === reason ? 1 : 0, html));
  } else {
    assert.equal(count(html, ROLE_TEXT), 0, html);
    assert.equal(count(html, `<p>${NEUTRAL}</p>`), 1, html);
    assert.equal(count(html, NEUTRAL), 1, html);
    REASONS.forEach(text => assert.equal(count(html, text), 0, html));
  }
  assert.equal(count(html, FORM), !cursor && role === 'editor' && open ? 1 : 0, html);
}

// Każda kombinacja znanych statusów, obie role: jeden komunikat, zgodny z rolą i procesem.
for (const role of roles) for (const application of APPLICATION_STATUSES) for (const recruitment of RECRUITMENT_STATUSES) for (const position of POSITION_STATUSES) {
  test(`${role}: zgłoszenie ${application}, rekrutacja ${recruitment}, stanowisko ${position}: rola albo powód procesu`, async () => {
    const html = await render({ role, application, recruitment, position });
    assert.equal(count(html, HISTORY), 1, html);
    expectNotice(html, { role, application, recruitment, position });
  });
}

// Starsze strony historii (before): nigdy formularz; komunikat taki sam jak na stronie najnowszej.
for (const role of roles) for (const application of ['in_progress', 'rejected', 'withdrawn']) for (const recruitment of ['open', 'paused'])
  for (const position of ['active', 'archived']) {
    test(`${role}: starsza strona historii, zgłoszenie ${application}, rekrutacja ${recruitment}, stanowisko ${position}: bez formularza`, async () => {
      const html = await render({ role, application, recruitment, position, before: '5' });
      assert.equal(count(html, HISTORY), 1, html);
      expectNotice(html, { role, application, recruitment, position }, true);
      assert.ok(html.includes('Najnowsze obserwacje'), html);
    });
  }

// Kilka zamkniętych statusów naraz: pierwszy w kolejności zgłoszenie, rekrutacja, stanowisko.
const priority = [
  { name: 'zgłoszenie zamknięte, rekrutacja zamknięta, stanowisko zarchiwizowane', application: 'rejected', recruitment: 'closed', position: 'archived', reason: APPLICATION_REASON },
  { name: 'rekrutacja wstrzymana, stanowisko zarchiwizowane', application: 'in_progress', recruitment: 'paused', position: 'archived', reason: RECRUITMENT_REASON },
  { name: 'zgłoszenie wycofane, stanowisko zarchiwizowane', application: 'withdrawn', recruitment: 'open', position: 'archived', reason: APPLICATION_REASON },
];
for (const role of roles) for (const c of priority) {
  test(`${role}: priorytet, ${c.name}: pokazany tylko pierwszy powód`, async () => {
    const html = await render({ role, application: c.application, recruitment: c.recruitment, position: c.position });
    if (role === 'editor') assert.equal(count(html, `${c.reason} ${NEUTRAL}`), 1, html);
    REASONS.forEach(text => assert.equal(count(html, text), role === 'editor' && text === c.reason ? 1 : 0, html));
    assert.equal(count(html, FORM), 0, html);
  });
}

// Nieznany status któregokolwiek z trzech: edytor dostaje tylko neutralne zdanie (bez fałszywego powodu, bez formularza).
const unknown = [
  { name: 'nieznany status zgłoszenia', application: 'archived', recruitment: 'open', position: 'active' },
  { name: 'pusty status zgłoszenia', application: '', recruitment: 'open', position: 'active' },
  { name: 'nieznany status rekrutacji', application: 'in_progress', recruitment: 'deleted', position: 'active' },
  { name: 'nieznany status stanowiska', application: 'in_progress', recruitment: 'open', position: 'paused' },
  { name: 'nieznany status zgłoszenia i zamknięta rekrutacja', application: 'unknown', recruitment: 'paused', position: 'active' },
  { name: 'zamknięte zgłoszenie i nieznany status stanowiska', application: 'rejected', recruitment: 'open', position: 'unknown' },
  { name: 'nieznany status stanowiska i zarchiwizowane', application: 'in_progress', recruitment: 'open', position: 'unknown' },
];
for (const role of roles) for (const c of unknown) {
  test(`${role}: ${c.name}: ${role === 'editor' ? 'tylko neutralne zdanie' : 'tylko zdanie o roli'}, bez formularza`, async () => {
    const html = await render({ role, application: c.application, recruitment: c.recruitment, position: c.position });
    if (role === 'editor') assert.equal(count(html, `<p>${NEUTRAL}</p>`), 1, html);
    REASONS.forEach(text => assert.equal(count(html, text), 0, html));
    assert.equal(count(html, FORM), 0, html);
    assert.equal(count(html, HISTORY), 1, html);
    expectNotice(html, { role, application: c.application, recruitment: c.recruitment, position: c.position });
  });
}

// Moduł ocen niedostępny (history.error): dotychczasowy komunikat, bez zdania o roli i o procesie, bez formularza.
for (const role of roles) for (const c of [{ application: 'rejected', recruitment: 'closed' }, { application: 'in_progress', recruitment: 'open' }]) {
  test(`${role}: moduł niedostępny, zgłoszenie ${c.application}, rekrutacja ${c.recruitment}: tylko komunikat modułu`, async () => {
    const html = await render({ role, application: c.application, recruitment: c.recruitment, schemaMissing: true });
    assert.equal(count(html, MODULE_OFF), 1, html);
    assert.equal(count(html, ROLE_TEXT), 0, html);
    assert.equal(count(html, NEUTRAL), 0, html);
    REASONS.forEach(text => assert.equal(count(html, text), 0, html));
    assert.equal(count(html, FORM), 0, html);
  });
}

// Prawdziwy komponent sparowanych arkuszy w zamkniętym procesie: nasze zdanie jest jedno, bez treści cudzego arkusza.
const sheet = (authorId, submittedAt, evidence) => ({ authorId, submittedAt,
  observations: [{ criterionIndex: 0, rating: 'meets', evidence, context: 'Kontekst obserwacji' }] });
const readyReport = { state: 'ready', definitionId: ids.definition, sheets: [
  sheet(ids.owner, WINTER, 'Dowód pierwszego asesora'), sheet(ids.recruiter, SUMMER, 'SEKRETNY-DOWOD-DRUGIEGO-ASESORA')] };
const closedNotice = `<p>${APPLICATION_REASON} ${NEUTRAL}</p>`;

for (const [change, reason] of [[{ application: 'hired' }, APPLICATION_REASON], [{ recruitment: 'paused' }, RECRUITMENT_REASON],
  [{ position: 'archived' }, POSITION_REASON]]) {
  test(`paired: ${Object.entries(change)[0].join(' ')}, własny arkusz nieoddany: ten sam powód w ocenie i w sekcji asesorów, po jednym razie`, async () => {
    const statuses = { application: 'in_progress', recruitment: 'open', position: 'active', ...change };
    const paired = await pairedSheets({ state: 'pending', ownSubmitted: false }, statuses);
    const html = await render({ ...statuses, definition: assessmentCenter, paired });
    assert.equal(count(html, pairClosed(reason)), 1, html);
    assert.equal(count(html, PAIR_CLOSED_OLD), 0, html);
    assert.equal(count(html, 'Niezależna ocena'), 0, html);
    assert.equal(count(html, FORM), 0, html);
    assert.equal(count(html, `<p>${reason} ${NEUTRAL}</p>`), 1, html);
    // Poza sekcją asesorów strona spełnia tę samą regułę co bez niej: jeden powód i jedno neutralne zdanie.
    expectNotice(html.replace(pairClosed(reason), ''), { role: 'editor', ...statuses });
  });
}

test('paired: zamknięty proces, własny arkusz oddany, drugi czeka: komunikat o porównaniu, bez zdania o cudzym arkuszu', async () => {
  const paired = await pairedSheets({ state: 'pending', ownSubmitted: true });
  const html = await render({ application: 'hired', definition: assessmentCenter, paired });
  assert.equal(count(html, 'Porównanie będzie dostępne po oddaniu obu arkuszy.'), 1, html);
  assert.equal(count(html, closedNotice), 1, html);
  assert.equal(count(html, 'SEKRETNY'), 0, html);
});

test('paired: zamknięty proces, oba arkusze oddane: porównanie z prawdziwego komponentu, nasze zdanie nie zawiera treści arkuszy', async () => {
  const paired = await pairedSheets(readyReport);
  const html = await render({ application: 'hired', definition: assessmentCenter, paired });
  assert.equal(count(html, 'Porównanie dwóch arkuszy'), 1, html);
  assert.equal(count(html, closedNotice), 1, html);
  assert.equal(count(html, FORM), 0, html);
  const notice = html.slice(html.indexOf(closedNotice), html.indexOf(closedNotice) + closedNotice.length);
  assert.ok(!notice.includes('SEKRETNY') && !notice.includes('Dowód'), notice);
});
