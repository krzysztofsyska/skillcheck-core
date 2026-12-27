// ROADMAP R1 SC-014p (issue #820): gdy sprawdzenie, czy wersja zadania została przygotowana przez AI, nie udaje się
// (błąd zwrócony, wyjątek albo odpowiedź, która nie pasuje do wersji), wiersz „Historia definicji” mówi, że nie udało
// się tego sprawdzić. Brak propozycji (PT404), znane wersje AI, odrzucone, zastąpione, zatwierdzone i ręczne wyglądają
// jak dotąd. Najnowsza wersja na pierwszej stronie nie powtarza alertu z góry strony. Strona renderowana naprawdę;
// klient bazy, kontekst sesji i moduły formularzy są atrapami. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as behavior from '../lib/behavior-assessment.ts';
import * as aiReview from '../lib/exercise-ai-review.ts';
import * as exerciseLocked from '../lib/exercise-locked.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), exercise: id('c'), position: id('d'), proposal: id('f') };
const WINTER = '2027-01-10T10:00:00+00:00';
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';
const UNCHECKED = 'Nie udało się sprawdzić, czy tę wersję przygotowała AI.';
const ALERT = 'Nie udało się sprawdzić propozycji AI.';
const PT404 = { data: null, error: { code: 'PT404', message: 'no proposal' } };
const FAILED = { data: null, error: { code: 'XX000', message: RAW, details: RAW, hint: RAW } };
const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const base = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/exercises`;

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

// Wersje: v3 najnowsza, v2 i v1 starsze. Każdy wiersz ma identyfikator id(<wersja>).
const rowId = version => id(String(version));
const snapshot = { title: 'Planista', description: 'Opis', autonomy_level: null, tasks: [], kpis: [], required_competencies: [], required_behaviors: [] };
const rowFor = version => ({ id: rowId(version), company_id: ids.company, recruitment_id: ids.recruitment, exercise_id: ids.exercise,
  version, position_id: ids.position, position_updated_at: WINTER, created_at: WINTER, author_id: 'owner',
  definition: { title: `Zadanie ${version}`, kind: 'competency_test', instructions: 'Zaplanuj', expectedOutput: 'Plan', durationMinutes: 20,
    criteria: [{ competency: 'Planowanie', below: 'Nie', meets: 'Tak', above: 'Więcej' }] },
  position_snapshot: snapshot });
const ROWS = [3, 2, 1].map(rowFor);

// Odpowiedź read_exercise_ai_proposal dla wiersza: obiekt rpc (data/error), 'throw' albo undefined (brak odpowiedzi).
function aiAnswer(row, { provenance = { model: 'model-fixture' }, approvalMode = null, approvedAt = null, approvedBy = null } = {}) {
  return { data: { definitionEntry: structuredClone(row), proposal: { id: ids.proposal, provenance, createdBy: 'owner', createdAt: WINTER,
    approvedBy, approvedAt, approvalMode } }, error: null };
}

function client({ answers, calls }) {
  return {
    from(table) {
      let before = null;
      const query = {
        select() { return query; }, eq() { return query; }, order() { return query; }, limit() { return query; },
        lt(column, value) { before = value; return query; },
        maybeSingle: async () => ({ data: ROWS[0], error: null }),
        then(resolve, reject) {
          const list = table === 'exercise_definition_entries' ? ROWS.filter(row => before === null || row.version < before) : [];
          return Promise.resolve({ data: list, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
    async rpc(name, args) {
      calls.push({ name, args });
      const version = ROWS.find(row => row.id === args.target_definition)?.version;
      const answer = version === undefined ? PT404 : (version in answers ? answers[version] : PT404);
      if (answer === 'throw') throw new Error(RAW);
      return answer;
    },
  };
}

/** answers: wersja -> odpowiedź rpc; before: numer strony historii; flag/canEdit: flaga AI i prawo do edycji. */
async function render({ answers = {}, before, flag = 'true', canEdit = true } = {}) {
  const calls = [];
  const context = {
    client: client({ answers, calls }), user: { id: 'owner' }, company: { id: ids.company, owner_id: 'owner' }, canEdit, editable: canEdit,
    base, recruitment: { id: ids.recruitment, name: 'Rekrutacja testowa', status: 'open' },
    position: { id: ids.position, status: 'active', updated_at: WINTER },
  };
  const up = '../'.repeat(7) + 'lib/';
  const page = load(R + 'exercises/[exerciseId]/page.tsx', {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [up + 'exercise-context']: { exerciseUuid: /^[0-9a-f-]{36}$/i, exerciseContext: async () => context },
    [up + 'behavior-assessment']: behavior,
    [up + 'exercise-ai-review']: aiReview,
    [up + 'exercise-locked']: exerciseLocked,
    [up + 'polish-date-time']: polishDateTime,
    [up + 'entry-author']: { loadEntryAuthorLabels: async () => () => 'Ty' },
    '../../exercise-form': { ExerciseForm: () => null },
    '../../exercise-ai-approval': { ExerciseAiApproval: () => null, ExerciseAiRejection: () => null },
  });
  const saved = process.env.EXERCISE_AI_ENABLED;
  process.env.EXERCISE_AI_ENABLED = flag;
  try {
    const element = await page.default({
      params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, exerciseId: ids.exercise }),
      searchParams: Promise.resolve(before === undefined ? {} : { before: String(before) }),
    });
    return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), calls };
  } finally {
    if (saved === undefined) delete process.env.EXERCISE_AI_ENABLED; else process.env.EXERCISE_AI_ENABLED = saved;
  }
}

const count = (html, text) => html.split(text).length - 1;
const articles = html => html.split('<article>').slice(1);
const rowHtml = (html, version) => articles(html).find(article => article.includes(`Wersja ${version} — `)) ?? '';
const rpcTargets = calls => calls.filter(call => call.name === 'read_exercise_ai_proposal').map(call => call.args.target_definition);

test('PT404: wiersz bez pochodzenia AI, bez zdania o sprawdzeniu, reszta widoczna', async () => {
  const { html } = await render({ answers: { 2: PT404, 1: PT404 } });
  assert.equal(count(html, UNCHECKED), 0, html);
  assert.equal(count(html, 'Pochodzenie: AI'), 0, html);
  for (const version of [3, 2, 1]) assert.ok(html.includes(`Zadanie ${version}`), html);
});

test('nieudany odczyt starszej wersji: zdanie tylko w jej wierszu, reszta widoczna, surowy błąd ukryty', async () => {
  const { html } = await render({ answers: { 2: FAILED, 1: PT404 } });
  assert.equal(count(html, UNCHECKED), 1, html);
  assert.ok(rowHtml(html, 2).includes(UNCHECKED), html);
  assert.ok(!rowHtml(html, 1).includes(UNCHECKED), html);
  assert.ok(!rowHtml(html, 3).includes(UNCHECKED), html);
  assert.equal(count(html, ALERT), 0, html);
  for (const version of [3, 2, 1]) assert.ok(html.includes(`Zadanie ${version}`), html);
  assert.ok(!html.includes(RAW) && !html.includes('XX000'), html);
});

test('wyjątek przy odczycie jednej wersji nie kładzie strony i nie pokazuje surowego błędu', async () => {
  const { html } = await render({ answers: { 2: 'throw', 1: aiAnswer(rowFor(1), { approvalMode: 'manual', approvedAt: WINTER, approvedBy: 'owner' }) } });
  assert.equal(count(html, UNCHECKED), 1, html);
  assert.ok(rowHtml(html, 2).includes(UNCHECKED), html);
  assert.ok(rowHtml(html, 1).includes('Zatwierdzona.'), html);
  for (const version of [3, 2, 1]) assert.ok(html.includes(`Zadanie ${version}`), html);
  assert.ok(!html.includes(RAW), html);
});

test('odpowiedź, która nie pasuje do wersji, i brak odpowiedzi: zdanie w wierszu', async () => {
  const mismatch = aiAnswer(rowFor(1));
  mismatch.data.definitionEntry.version = 9;
  for (const answer of [mismatch, { data: null, error: null }, undefined]) {
    const { html } = await render({ answers: { 2: answer } });
    assert.ok(rowHtml(html, 2).includes(UNCHECKED), String(answer));
    assert.equal(count(html, UNCHECKED), 1, String(answer));
  }
});

test('znana wersja AI i odrzucona, zastąpiona, poprawiona: wygląd jak dotąd, bez zdania', async () => {
  const { html } = await render({ answers: {
    2: aiAnswer(rowFor(2), { provenance: { model: 'model-fixture', human_edit: true } }),
    1: aiAnswer(rowFor(1), { provenance: { model: 'model-fixture', workflow: { state: 'rejected', reason: 'Brak szczegółów' } } }),
  } });
  assert.equal(count(html, UNCHECKED), 0, html);
  assert.ok(rowHtml(html, 2).includes('Pochodzenie: AI z korektą rekrutera.'), html);
  assert.ok(rowHtml(html, 1).includes('Odrzucona: Brak szczegółów'), html);
});

test('zastąpiona i zatwierdzona wersja AI: wygląd jak dotąd, bez zdania', async () => {
  const { html } = await render({ answers: {
    2: aiAnswer(rowFor(2), { provenance: { model: 'model-fixture', workflow: { state: 'superseded' } } }),
    1: aiAnswer(rowFor(1), { approvalMode: 'manual', approvedAt: WINTER, approvedBy: 'owner' }),
  } });
  assert.equal(count(html, UNCHECKED), 0, html);
  assert.ok(rowHtml(html, 2).includes('Zastąpiona nowszą wersją.'), html);
  assert.ok(rowHtml(html, 1).includes('Pochodzenie: AI.') && rowHtml(html, 1).includes('Zatwierdzona.'), html);
});

test('najnowsza wersja na pierwszej stronie: alert z góry, bez powtórzenia zdania w wierszu', async () => {
  const { html } = await render({ answers: { 3: FAILED } });
  assert.equal(count(html, ALERT), 1, html);
  assert.equal(count(html, UNCHECKED), 0, html);
  assert.ok(!html.includes(RAW), html);
});

test('najnowsza wersja z błędem i starsza z błędem: alert raz, zdanie tylko przy starszej', async () => {
  const { html } = await render({ answers: { 3: 'throw', 2: FAILED } });
  assert.equal(count(html, ALERT), 1, html);
  assert.equal(count(html, UNCHECKED), 1, html);
  assert.ok(rowHtml(html, 2).includes(UNCHECKED), html);
  assert.ok(!rowHtml(html, 3).includes(UNCHECKED), html);
});

test('starsza strona historii (before): zdanie w wierszu, bez odczytu i alertu najnowszej wersji', async () => {
  const { html, calls } = await render({ before: 3, answers: { 3: 'throw', 2: FAILED, 1: PT404 } });
  assert.equal(count(html, ALERT), 0, html);
  assert.equal(count(html, UNCHECKED), 1, html);
  assert.ok(rowHtml(html, 2).includes(UNCHECKED), html);
  assert.ok(!rowHtml(html, 1).includes(UNCHECKED), html);
  assert.ok(!html.includes('Wersja 3 — '), html);
  assert.ok(!rpcTargets(calls).includes(rowId(3)), calls);
  assert.ok(!html.includes(RAW), html);
});

test('flaga EXERCISE_AI_ENABLED wyłączona: brak odczytu i brak zdania', async () => {
  const { html, calls } = await render({ flag: 'false', answers: { 2: FAILED, 1: 'throw' } });
  assert.equal(count(html, UNCHECKED), 0, html);
  assert.equal(count(html, ALERT), 0, html);
  assert.deepEqual(calls, [], 'flaga');
  for (const version of [3, 2, 1]) assert.ok(html.includes(`Zadanie ${version}`), html);
});

test('członek tylko do odczytu: brak odczytu i brak zdania', async () => {
  const { html, calls } = await render({ canEdit: false, answers: { 2: FAILED, 1: 'throw' } });
  assert.equal(count(html, UNCHECKED), 0, html);
  assert.equal(count(html, ALERT), 0, html);
  assert.deepEqual(calls, [], 'tylko odczyt');
  for (const version of [3, 2, 1]) assert.ok(html.includes(`Zadanie ${version}`), html);
});
