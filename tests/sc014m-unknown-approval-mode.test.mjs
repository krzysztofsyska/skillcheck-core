// ROADMAP R1 SC-014m (issue #811): gdy tryb zatwierdzania zadań AI nie daje się odczytać (błąd, wyjątek albo
// odpowiedź inna niż boolean), formularz propozycji AI nie obiecuje zatwierdzenia przed użyciem ani automatycznego
// zatwierdzenia. Zamiast tego strona mówi, że trybu nie udało się odczytać, i nie pokazuje formularza.
// Znane tryby (ręczny, automatyczny) renderują się jak dotąd. Wynik po udanym przygotowaniu nie znika, gdy
// ponowny odczyt trybu po odświeżeniu strony się nie udaje.
// Strona listy zadań, formularz (exercise-generation-form.tsx) i komponenty czytają się naprawdę; atrapami są klient
// bazy, kontekst sesji (exerciseContext), akcja generowania, sekcja przełącznika (tylko kontekst) i stan akcji
// formularza (React). Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as behavior from '../lib/behavior-assessment.ts';
import * as exerciseLocked from '../lib/exercise-locked.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), exercise: id('e') };
const WINTER = '2027-01-10T10:00:00+00:00';
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';
const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const base = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/exercises`;

const MANUAL_TEXT = 'Propozycję trzeba przeczytać i zatwierdzić przed użyciem.';
const AUTO_TEXT = 'zadanie jest zatwierdzane od razu';
const ALERT_TEXT = 'Nie udało się odczytać trybu zatwierdzania, dlatego propozycji AI nie można teraz przygotować.';
const RETRY = `<a href="${base}">Spróbuj ponownie</a>`;
const CHECKBOX = 'Potwierdzam przekazanie';
const SUBMIT = 'Przygotuj propozycję AI';
const READY = 'Propozycja jest gotowa.';
const READ_AND_APPROVE = 'Przeczytaj i zatwierdź';
const VIEW = 'Zobacz zadanie';

// Odczyt trybu: odpowiedź rpc. 'throw' oznacza wyjątek w wywołaniu rpc.
const MODES = {
  manual: { data: false, error: null },
  automatic: { data: true, error: null },
  failed: { data: null, error: { code: 'XX000', message: RAW, details: RAW, hint: RAW } },
  failedWithData: { data: true, error: { code: '57014', message: RAW, details: RAW, hint: RAW } },
  thrown: 'throw',
  nonBooleanString: { data: 'true', error: null },
  nonBooleanNumber: { data: 1, error: null },
  nullData: { data: null, error: null },
  objectData: { data: {}, error: null },
  missingResponse: undefined,
};
const UNKNOWN = ['failed', 'failedWithData', 'thrown', 'nonBooleanString', 'nonBooleanNumber', 'nullData', 'objectData', 'missingResponse'];

const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, mocks) {
  const absolute = root + file;
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}

// Łańcuch zapytania: await daje listę, maybeSingle() daje pojedynczy wiersz.
function chain(list, single) {
  const query = { select() { return query; }, eq() { return query; }, order() { return query; }, limit() { return query; },
    gt() { return query; }, maybeSingle() { return Promise.resolve(single); },
    then(resolve, reject) { return Promise.resolve(list).then(resolve, reject); } };
  return query;
}

const link = { __esModule: true, default: props => createElement('a', { href: props.href }, props.children) };
const navigation = { notFound() { throw new Error('notFound'); } };

// Akcja generowania nie jest wywoływana w tych testach; stan akcji (wynik po sukcesie) podaje test przez React.
function formModule(actionState) {
  const react = { ...React, useActionState: () => [actionState, () => {}, false] };
  return load(R + 'exercise-generation-form.tsx', {
    react,
    'next/link': link,
    './exercise-generation-action': { generateExerciseProposal: async () => ({}) },
  });
}

/** mode: odpowiedź read_exercise_ai_settings albo klucz z MODES; actionState: stan formularza po akcji. */
async function render({ mode = 'manual', enabled = true, editable = true, canEdit = true, actionState = {} } = {}) {
  const calls = [];
  const client = {
    from(table) {
      if (table === 'company_profiles') return chain({ data: { updated_at: WINTER }, error: null }, { data: { updated_at: WINTER }, error: null });
      if (table === 'latest_exercise_definitions') return chain({ data: [], error: null }, { data: null, error: null });
      throw new Error('unexpected table ' + table);
    },
    async rpc(name, args) {
      calls.push([name, args]);
      if (name !== 'read_exercise_ai_settings') throw new Error('unexpected rpc ' + name);
      const answer = MODES[mode];
      if (answer === 'throw') throw new Error(RAW);
      return answer;
    },
  };
  const context = {
    client, user: { id: ids.exercise }, company: { id: ids.company, owner_id: ids.company }, canEdit, editable, base,
    recruitment: { id: ids.recruitment, name: 'Rekrutacja testowa', status: 'open', position_id: ids.exercise },
    position: { id: ids.exercise, status: 'active', updated_at: WINTER },
  };
  const libs = {};
  for (const depth of [6]) {
    const up = '../'.repeat(depth) + 'lib/';
    Object.assign(libs, {
      [up + 'exercise-context']: { exerciseUuid: /^[0-9a-f-]{36}$/i, exerciseContext: async () => context },
      [up + 'behavior-assessment']: behavior,
      [up + 'exercise-locked']: exerciseLocked,
    });
  }
  const saved = process.env.EXERCISE_AI_ENABLED;
  process.env.EXERCISE_AI_ENABLED = enabled ? 'true' : 'false';
  try {
    const page = load(R + 'exercises/page.tsx', {
      ...libs,
      'next/link': link,
      'next/navigation': navigation,
      '../exercise-generation-form': { ExerciseGenerationForm: formModule(actionState).ExerciseGenerationForm },
      // Przełącznik trybu jest osobnym komponentem i nie jest tu badany (tylko kontekst).
      '../exercise-ai-auto-release-section': { ExerciseAiAutoReleaseSection: () => null },
    });
    const element = await page.default({
      params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment }),
      searchParams: Promise.resolve({}),
    });
    const html = renderToStaticMarkup(element).replace(/<!-- -->/g, '');
    return { html, calls };
  } finally {
    if (saved === undefined) delete process.env.EXERCISE_AI_ENABLED; else process.env.EXERCISE_AI_ENABLED = saved;
  }
}

const count = (html, text) => html.split(text).length - 1;
const alertCount = html => count(html, 'role="alert"');
const noFormOffered = (html, label) => {
  assert.equal(count(html, CHECKBOX), 0, label);
  assert.equal(count(html, SUBMIT), 0, label);
};
const noApprovalPromise = (html, label) => {
  assert.equal(count(html, MANUAL_TEXT), 0, label);
  assert.equal(count(html, AUTO_TEXT), 0, label);
  assert.equal(count(html, READ_AND_APPROVE), 0, label);
};

test('tryb ręczny: formularz i dotychczasowy tekst, bez alertu', async () => {
  const { html, calls } = await render({ mode: 'manual' });
  assert.equal(count(html, CHECKBOX), 1, html);
  assert.equal(count(html, SUBMIT), 1, html);
  assert.equal(count(html, MANUAL_TEXT), 1, html);
  assert.equal(count(html, AUTO_TEXT), 0, html);
  assert.equal(alertCount(html), 0, html);
  assert.equal(count(html, ALERT_TEXT), 0, html);
  assert.deepEqual(calls, [['read_exercise_ai_settings', { target_company: ids.company, target_recruitment: ids.recruitment }]]);
});

test('tryb automatyczny: formularz i dotychczasowy tekst, bez alertu', async () => {
  const { html } = await render({ mode: 'automatic' });
  assert.equal(count(html, CHECKBOX), 1, html);
  assert.equal(count(html, SUBMIT), 1, html);
  assert.equal(count(html, AUTO_TEXT), 1, html);
  assert.equal(count(html, MANUAL_TEXT), 0, html);
  assert.equal(alertCount(html), 0, html);
});

// Reprodukcja fałszywej obietnicy: przed poprawką błąd odczytu dawał formularz z tekstem o zatwierdzeniu.
for (const mode of UNKNOWN) {
  test(`tryb nieznany (${mode}): bez formularza, bez obietnicy zatwierdzenia, jeden alert z ponowieniem`, async () => {
    const { html } = await render({ mode });
    assert.equal(alertCount(html), 1, html);
    assert.equal(count(html, ALERT_TEXT), 1, html);
    assert.equal(count(html, RETRY), 1, html);
    noFormOffered(html, mode);
    noApprovalPromise(html, mode);
    assert.ok(!html.includes(RAW), html);
  });
}

test('tryb nieznany po udanym przygotowaniu (ponowny odczyt po odświeżeniu): wynik zostaje, bez obietnicy zatwierdzenia', async () => {
  for (const mode of UNKNOWN) {
    const { html } = await render({ mode, actionState: { exerciseId: ids.exercise } });
    assert.equal(count(html, READY), 1, html);
    assert.equal(count(html, `<a href="${base}/${ids.exercise}">${VIEW}</a>`), 1, html);
    assert.equal(alertCount(html), 0, html);
    assert.equal(count(html, ALERT_TEXT), 0, html);
    assert.equal(count(html, SUBMIT), 0, html);
    noApprovalPromise(html, mode);
    assert.ok(!html.includes(RAW), html);
  }
});

test('znane tryby po udanym przygotowaniu: link jak dotąd', async () => {
  const manual = await render({ mode: 'manual', actionState: { exerciseId: ids.exercise } });
  assert.equal(count(manual.html, READ_AND_APPROVE), 1, manual.html);
  assert.equal(count(manual.html, VIEW), 0, manual.html);
  const auto = await render({ mode: 'automatic', actionState: { exerciseId: ids.exercise } });
  assert.equal(count(auto.html, VIEW), 1, auto.html);
  assert.equal(count(auto.html, READ_AND_APPROVE), 0, auto.html);
});

test('odczyt wykonany tylko tam, gdzie jest formularz: widz i zamknięta rekrutacja bez odczytu', async () => {
  const viewer = await render({ mode: 'failed', canEdit: false, editable: false });
  noFormOffered(viewer.html, 'widz');
  assert.equal(alertCount(viewer.html), 0, viewer.html);
  assert.equal(count(viewer.html, ALERT_TEXT), 0, viewer.html);
  assert.deepEqual(viewer.calls, [], 'widz');

  const closed = await render({ mode: 'failed', editable: false });
  noFormOffered(closed.html, 'zamknięta');
  assert.equal(alertCount(closed.html), 0, closed.html);
  assert.deepEqual(closed.calls, [], 'zamknięta');
});

test('właściciel i rekruter z nieznanym trybem: alert, bez formularza', async () => {
  // Strona nie rozróżnia właściciela od rekrutera: oba mają canEdit i editable.
  const { html } = await render({ mode: 'thrown', canEdit: true, editable: true });
  assert.equal(count(html, ALERT_TEXT), 1, html);
  noFormOffered(html, 'właściciel/rekruter');
});

test('flaga EXERCISE_AI_ENABLED wyłączona: brak formularza, brak alertu, brak odczytu', async () => {
  for (const mode of ['manual', 'failed', 'thrown']) {
    const { html, calls } = await render({ mode, enabled: false });
    noFormOffered(html, mode);
    assert.equal(alertCount(html), 0, mode);
    assert.equal(count(html, ALERT_TEXT), 0, mode);
    assert.deepEqual(calls, [], mode);
  }
});

test('surowy błąd bazy nigdy nie trafia na stronę', async () => {
  for (const mode of UNKNOWN) {
    const { html } = await render({ mode, actionState: {} });
    assert.ok(!html.includes(RAW), mode);
    assert.ok(!html.includes('XX000') && !html.includes('57014'), mode);
  }
});
