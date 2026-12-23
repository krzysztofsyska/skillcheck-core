// ROADMAP R1 SC-014j (issue #760): trzy ekrany zadań (lista, nowe, jedno zadanie) mówią, dlaczego nie da się
// dodać ani zmienić zadania: w zakończonym procesie albo przy braku uprawnień do edycji. Ekrany nie pokazują
// formularza ani przycisku, których dziś nie ma. Strony renderowane naprawdę; atrapy tylko dla bazy,
// kontekstu sesji (exerciseContext) i formularzy potomnych. Reguła `editable` w atrapie jest taka sama
// jak w lib/exercise-context.ts. Moduł lib/exercise-locked.ts jest prawdziwy (podany jako atrapa).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as behavior from '../lib/behavior-assessment.ts';
import * as entryAuthor from '../lib/entry-author.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as aiReview from '../lib/exercise-ai-review.ts';
import * as exerciseLocked from '../lib/exercise-locked.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), definition: id('d'), exercise: id('e'), position: id('f'),
  owner: id('1'), user: id('2') };
const WINTER = '2027-01-10T10:00:00+00:00';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const base = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/exercises`;

const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const NO_CHANGE = 'Nie można teraz dodać ani zmienić zadania.';
const OLD_SENTENCE = 'Masz dostęp tylko do odczytu lub proces jest zamknięty.';
const RECRUITMENT_CLOSED = 'Rekrutacja jest wstrzymana lub zamknięta.';
const POSITION_ARCHIVED = 'Stanowisko jest zarchiwizowane.';
const MODULE_OFF = 'Moduł zadań nie jest jeszcze dostępny w tym środowisku.';
const CREATE_LINK = 'Utwórz zadanie</a>';
const AI_FORM = 'Przygotuj zadanie z pomocą AI';
const FORM = 'FORMULARZ-ZADANIA';

const screens = {
  lista: { file: R + 'exercises/page.tsx', params: {} },
  nowe: { file: R + 'exercises/new/page.tsx', params: {} },
  zadanie: { file: R + 'exercises/[exerciseId]/page.tsx', params: { exerciseId: ids.exercise } },
};

const definition = { title: 'Test planowania', kind: 'competency_test', instructions: 'Zaplanuj działanie', expectedOutput: 'Plan',
  durationMinutes: 20, criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] };
const entry = { id: ids.definition, company_id: ids.company, recruitment_id: ids.recruitment, exercise_id: ids.exercise,
  version: 1, position_id: ids.position, position_updated_at: WINTER, author_id: ids.owner, created_at: WINTER, definition,
  position_snapshot: { title: 'Planista', description: 'Opis', autonomy_level: null, tasks: [], kpis: [], required_competencies: [], required_behaviors: [] } };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const root = fileURLToPath(new URL('../', import.meta.url));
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

// Łańcuch zapytania: await daje listę, maybeSingle() daje pojedynczy wiersz.
function chain(list, single) {
  const query = { select() { return query; }, eq() { return query; }, order() { return query; }, limit() { return query; },
    gt() { return query; }, lt() { return query; }, maybeSingle() { return Promise.resolve(single); },
    then(resolve, reject) { return Promise.resolve(list).then(resolve, reject); } };
  return query;
}

function client(error) {
  const list = { data: error ? null : [entry], error };
  const single = { data: error ? null : entry, error };
  return {
    from(table) {
      if (table === 'company_profiles') return chain({ data: { updated_at: WINTER }, error: null }, { data: { updated_at: WINTER }, error: null });
      if (table === 'latest_exercise_definitions' || table === 'exercise_definition_entries') return chain(list, single);
      throw new Error('unexpected table ' + table);
    },
    async rpc(name) {
      if (name === 'read_exercise_ai_settings') return { data: false, error: null };
      if (name === 'read_exercise_ai_proposal') return { data: null, error: { code: 'PT404', message: 'no proposal' } };
      throw new Error('unexpected rpc ' + name);
    },
  };
}

const stub = text => () => createElement('span', null, text);

// Atrapy dla obu głębokości importu (lista: 6 poziomów w górę, nowe i zadanie: 7).
function mocks(context) {
  const libs = {};
  for (const depth of [6, 7]) {
    const up = '../'.repeat(depth) + 'lib/';
    Object.assign(libs, {
      [up + 'exercise-context']: { exerciseUuid: uuid, exerciseContext: async () => context },
      [up + 'behavior-assessment']: behavior,
      [up + 'entry-author']: { ...entryAuthor, loadEntryAuthorLabels: async () => () => 'Autor testowy' },
      [up + 'polish-date-time']: polishDateTime,
      [up + 'exercise-ai-review']: aiReview,
      [up + 'exercise-locked']: exerciseLocked,
    });
  }
  return {
    ...libs,
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    '../exercise-generation-form': { ExerciseGenerationForm: stub('FORMULARZ-AI') },
    '../exercise-ai-auto-release-section': { ExerciseAiAutoReleaseSection: () => null },
    '../../exercise-form': { ExerciseForm: stub(FORM) },
    '../../exercise-ai-approval': { ExerciseAiApproval: stub('ZATWIERDZANIE-AI'), ExerciseAiRejection: stub('ODRZUCANIE-AI') },
  };
}

async function render(screen, { recruitment = 'open', position = 'active', canEdit = true, schemaMissing = false, search = {} } = {}) {
  const { file, params } = screens[screen];
  const context = {
    client: client(schemaMissing ? { code: '42P01', message: 'relation does not exist' } : null),
    user: { id: ids.user }, company: { id: ids.company, owner_id: ids.owner }, canEdit,
    // Ta sama reguła co w lib/exercise-context.ts.
    editable: canEdit && ['draft', 'open'].includes(recruitment) && position !== 'archived',
    base,
    recruitment: { id: ids.recruitment, name: 'Rekrutacja testowa', status: recruitment, position_id: ids.position },
    position: { id: ids.position, status: position, updated_at: WINTER },
  };
  const saved = process.env.EXERCISE_AI_ENABLED;
  process.env.EXERCISE_AI_ENABLED = 'true';
  try {
    const mod = load(file, mocks(context));
    const element = await mod.default({
      params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, ...params }),
      searchParams: Promise.resolve(search),
    });
    return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
  } finally {
    if (saved === undefined) delete process.env.EXERCISE_AI_ENABLED; else process.env.EXERCISE_AI_ENABLED = saved;
  }
}

const count = (html, text) => html.split(text).length - 1;
const status = text => `<p role="status">${text}</p>`;

const closedCases = [
  { name: 'rekrutacja wstrzymana', recruitment: 'paused', position: 'active', reason: RECRUITMENT_CLOSED },
  { name: 'rekrutacja zamknięta', recruitment: 'closed', position: 'active', reason: RECRUITMENT_CLOSED },
  { name: 'stanowisko zarchiwizowane', recruitment: 'open', position: 'archived', reason: POSITION_ARCHIVED },
];
const openCases = [];
for (const recruitment of ['draft', 'open']) for (const position of ['draft', 'active']) openCases.push({ recruitment, position });

for (const screen of Object.keys(screens)) for (const c of closedCases) {
  test(`${screen}: ${c.name}, może edytować: powód raz, bez dodawania, formularza i AI`, async () => {
    const html = await render(screen, c);
    assert.equal(count(html, status(`${c.reason} ${NO_CHANGE}`)), 1, html);
    assert.equal(count(html, c.reason), 1, html);
    assert.equal(count(html, NO_CHANGE), 1, html);
    assert.equal(count(html, CREATE_LINK), 0, html);
    assert.equal(count(html, FORM), 0, html);
    assert.equal(count(html, AI_FORM), 0, html);
    assert.equal(count(html, READ_ONLY), 0, html);
    assert.equal(count(html, OLD_SENTENCE), 0, html);
  });
}

for (const screen of Object.keys(screens)) for (const c of [...openCases.map(o => ({ ...o, reason: null })), ...closedCases]) {
  test(`${screen}: widz, rekrutacja ${c.recruitment}, stanowisko ${c.position}: tylko zdanie o odczycie, bez powodu procesu`, async () => {
    const html = await render(screen, { ...c, canEdit: false });
    assert.equal(count(html, status(READ_ONLY)), 1, html);
    assert.equal(count(html, NO_CHANGE), 0, html);
    if (c.reason) assert.equal(count(html, c.reason), 0, html);
    assert.equal(count(html, CREATE_LINK), 0, html);
    assert.equal(count(html, FORM), 0, html);
    assert.equal(count(html, AI_FORM), 0, html);
    assert.equal(count(html, OLD_SENTENCE), 0, html);
  });
}

for (const screen of Object.keys(screens)) for (const c of openCases) {
  test(`${screen}: proces otwarty (rekrutacja ${c.recruitment}, stanowisko ${c.position}): bez powodu, formularz obecny`, async () => {
    const html = await render(screen, c);
    assert.ok(!html.includes(NO_CHANGE), html);
    assert.ok(!html.includes(READ_ONLY), html);
    assert.ok(!html.includes(OLD_SENTENCE), html);
    assert.ok(!html.includes('role="status"'), html);
    if (screen === 'lista') assert.equal(count(html, CREATE_LINK), 1, html);
    else assert.equal(count(html, FORM), 1, html);
  });
}

for (const screen of Object.keys(screens)) {
  test(`${screen}: moduł zadań niedostępny w zakończonym procesie: tylko dotychczasowy komunikat`, async () => {
    const html = await render(screen, { ...closedCases[0], schemaMissing: true });
    assert.equal(count(html, MODULE_OFF), 1, html);
    assert.equal(count(html, NO_CHANGE), 0, html);
    assert.equal(count(html, READ_ONLY), 0, html);
    assert.equal(count(html, RECRUITMENT_CLOSED), 0, html);
  });
  test(`${screen}: moduł zadań niedostępny dla widza: tylko dotychczasowy komunikat`, async () => {
    const html = await render(screen, { canEdit: false, schemaMissing: true });
    assert.equal(count(html, MODULE_OFF), 1, html);
    assert.equal(count(html, READ_ONLY), 0, html);
  });
}

test('zadanie ?before= w zakończonym procesie: powód raz, bez formularza', async () => {
  const html = await render('zadanie', { ...closedCases[0], search: { before: '2' } });
  assert.equal(count(html, status(`${RECRUITMENT_CLOSED} ${NO_CHANGE}`)), 1, html);
  assert.equal(count(html, FORM), 0, html);
});

test('zadanie ?before= dla widza: tylko zdanie o odczycie raz', async () => {
  const html = await render('zadanie', { canEdit: false, search: { before: '2' } });
  assert.equal(count(html, status(READ_ONLY)), 1, html);
  assert.equal(count(html, NO_CHANGE), 0, html);
});
