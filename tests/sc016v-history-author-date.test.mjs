// ROADMAP R1/R3 SC-016v (issue #718): „Historia definicji” i „Historia obserwacji” pokazują polską datę
// i czytelnego autora zamiast surowego zapisu z bazy i identyfikatora konta. Strony renderowane naprawdę;
// moduły sesji i bazy podmienione atrapami, etykiety autora i format daty są prawdziwe. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as entryAuthor from '../lib/entry-author.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as acReport from '../lib/assessment-center-report.ts';
import * as aiReview from '../lib/exercise-ai-review.ts';
import * as exerciseLocked from '../lib/exercise-locked.ts';
import * as screeningClosed from '../lib/screening-closed.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), definition: id('d'), exercise: id('e'),
  position: id('f'), owner: id('1'), recruiter: id('2'), viewer: id('3'), gone: id('4') };
const WINTER = '2027-01-10T10:00:00+00:00', SUMMER = '2026-07-10T10:00:00+00:00';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const position = { id: ids.position, updated_at: WINTER, status: 'active' };
const company = { id: ids.company, owner_id: ids.owner };
const definition = { title: 'Zadanie próbne', kind: 'competency_test', instructions: 'Zaplanuj', expectedOutput: 'Plan',
  durationMinutes: 20, criteria: [{ competency: 'Planowanie', below: 'Nie', meets: 'Tak', above: 'Więcej' }] };
const snapshot = { title: 'Planista', description: 'Opis', autonomy_level: null, tasks: [], kpis: [], required_competencies: [], required_behaviors: [] };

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

const definitionRow = { id: ids.definition, company_id: ids.company, recruitment_id: ids.recruitment, exercise_id: ids.exercise,
  version: 1, definition, position_id: ids.position, position_updated_at: WINTER, position_snapshot: snapshot };

// Atrapa bazy: `entries` to zapisy historii, `team`/`names` to odpowiedzi odczytu zespołu i nazw (RPC).
function client({ entries, team, names }, calls) {
  const answers = {
    latest_exercise_definitions: { data: definitionRow, error: null },
    exercise_definition_entries: { data: entries.map((e, i) => ({ ...definitionRow, version: entries.length - i, ...e })), error: null },
    exercise_observation_entries: { data: entries.map((e, i) => ({ id: `o${i}`, version: entries.length - i, work_sample: '',
      observations: [{ criterionIndex: 0, rating: 'meets', evidence: 'Notatka' }], ...e })), error: null },
    company_members: team,
  };
  return {
    from(table) {
      calls.push(table);
      const result = answers[table];
      const query = { maybeSingle: async () => (Array.isArray(result.data) ? { data: definitionRow, error: null } : result),
        then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
      for (const step of ['select', 'eq', 'order', 'limit', 'lt']) query[step] = () => query;
      return query;
    },
    async rpc(name, args) {
      calls.push(name);
      assert.equal(name, 'ac_assessor_display_names');
      assert.deepEqual(args, { target_company: ids.company, target_recruitment: ids.recruitment });
      return names;
    },
  };
}

const teamOk = { data: [{ user_id: ids.recruiter, role: 'recruiter', created_at: '2026-01-01' },
  { user_id: ids.viewer, role: 'viewer', created_at: '2026-01-02' }], error: null };
const namesOk = { data: [{ user_id: ids.owner, display_name: 'szefowa@firma.test' },
  { user_id: ids.recruiter, display_name: 'rekruter@firma.test' }], error: null };
const denied = { data: null, error: { code: '42501', message: 'ac_assessor_names_forbidden' } };

async function render(screen, { entries, user = ids.owner, team = teamOk, names = namesOk }) {
  const calls = [];
  const up = '../'.repeat(screen === 'tasks' ? 7 : 9) + 'lib/';
  const context = { client: client({ entries, team, names }, calls), user: { id: user }, company, position,
    canEdit: false, editable: false, base: '/zadania', application: { status: 'active' }, recruitment: { status: 'open' },
    candidate: { first_name: 'Anna', last_name: 'Nowak' } };
  const shared = {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [up + 'behavior-assessment']: behavior, [up + 'entry-author']: entryAuthor, [up + 'polish-date-time']: polishDateTime,
    [up + 'exercise-context']: { exerciseUuid: uuid, exerciseContext: async () => context },
    [up + 'exercise-locked']: exerciseLocked,
  };
  const page = screen === 'tasks'
    ? load(R + 'exercises/[exerciseId]/page.tsx', { ...shared, [up + 'exercise-ai-review']: aiReview,
      '../../exercise-form': { ExerciseForm: () => null },
      '../../exercise-ai-approval': { ExerciseAiApproval: () => null, ExerciseAiRejection: () => null } })
    : load(R + 'applications/[applicationId]/exercises/[definitionId]/page.tsx', { ...shared,
      [up + 'behavior-context']: { loadBehaviorContext: async () => context }, [up + 'assessment-center-report']: acReport,
      [up + 'screening-closed']: screeningClosed,
      '../../../../exercise-observation-form': { ExerciseObservationForm: () => null },
      '../../../../paired-assessor-sheets': { PairedAssessorSheets: () => null } });
  const element = await page.default({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, exerciseId: ids.exercise,
      applicationId: ids.application, definitionId: ids.definition }),
    searchParams: Promise.resolve({}),
  });
  return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), calls };
}

const entry = (author, created = WINTER) => ({ author_id: author, created_at: created });
function noRaw(html) {
  for (const raw of [WINTER, SUMMER, ids.owner, ids.recruiter, ids.viewer, ids.gone, 'Invalid Date']) {
    assert.ok(!html.includes(raw), `surowa wartość na ekranie: ${raw}`);
  }
}

for (const screen of ['tasks', 'observations']) {
  test(`${screen}: data zimą i latem w czasie polskim, własny wpis to „Ty” bez dodatkowych odczytów`, async () => {
    const { html, calls } = await render(screen, { entries: [entry(ids.owner, WINTER), entry(ids.owner, SUMMER)] });
    assert.ok(html.includes('10 stycznia 2027 11:00 (czasu polskiego) · Autor: Ty'), html);
    assert.ok(html.includes('10 lipca 2026 12:00 (czasu polskiego) · Autor: Ty'), html);
    assert.ok(!calls.includes('company_members') && !calls.includes('ac_assessor_display_names'));
    noRaw(html);
  });

  test(`${screen}: wpis innej osoby z nazwą używaną dla asesorów`, async () => {
    const { html } = await render(screen, { entries: [entry(ids.recruiter)] });
    assert.ok(html.includes('Autor: rekruter@firma.test'), html);
    noRaw(html);
    const asRecruiter = await render(screen, { user: ids.recruiter, entries: [entry(ids.owner)] });
    assert.ok(asRecruiter.html.includes('Autor: szefowa@firma.test (właściciel firmy)'), asRecruiter.html);
  });

  test(`${screen}: rola bez prawa do nazw widzi neutralne etykiety, nie adresy ani identyfikatory`, async () => {
    const { html } = await render(screen, { user: ids.viewer, names: denied, entries: [entry(ids.recruiter), entry(ids.owner)] });
    assert.ok(html.includes('Autor: Członek zespołu 1') && html.includes('Autor: Właściciel firmy'), html);
    assert.ok(!html.includes('@firma.test'));
    noRaw(html);
  });

  test(`${screen}: osoba, która odeszła, i nieudany odczyt zespołu — neutralne słowa`, async () => {
    const left = await render(screen, { entries: [entry(ids.gone)] });
    assert.ok(left.html.includes('Autor: Osoba spoza obecnego zespołu'), left.html);
    noRaw(left.html);
    const failed = await render(screen, { entries: [entry(ids.gone)], team: { data: null, error: { code: 'XX000' } }, names: denied });
    assert.ok(failed.html.includes('Autor: nie udało się ustalić'), failed.html);
    noRaw(failed.html);
  });
}
