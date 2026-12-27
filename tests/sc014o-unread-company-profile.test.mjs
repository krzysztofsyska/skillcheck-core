// ROADMAP R1 SC-014o (issue #819): gdy odczyt profilu firmy (company_profiles) nie udaje się, bo zwrócił błąd
// albo rzucił wyjątek, sekcja „Przygotuj zadanie z pomocą AI” zostaje, jest otwarta i mówi jednym zdaniem, że
// danych potrzebnych do zadania AI nie udało się odczytać, z linkiem „Spróbuj ponownie”. Formularza nie ma.
// Gdy nie udały się też odczyty trybu (SC-014m), jest jeden komunikat. Firma bez profilu i udany odczyt wyglądają
// jak dotąd. Wynik po udanym przygotowaniu nie znika, gdy ponowny odczyt profilu po odświeżeniu strony się nie udaje.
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

const PROFILE_ALERT = 'Nie udało się odczytać danych potrzebnych do przygotowania zadania AI.';
const MODE_ALERT = 'Nie udało się odczytać trybu zatwierdzania, dlatego propozycji AI nie można teraz przygotować.';
const MANUAL_TEXT = 'Propozycję trzeba przeczytać i zatwierdzić przed użyciem.';
const RETRY = `<a href="${base}">Spróbuj ponownie</a>`;
const CHECKBOX = 'Potwierdzam przekazanie';
const SUBMIT = 'Przygotuj propozycję AI';
const READY = 'Propozycja jest gotowa.';
const VIEW = 'Zobacz zadanie';
const SECTION = 'Przygotuj zadanie z pomocą AI';
const TASK_TITLE = 'Zadanie testowe';
const TASK_LINK = `<a href="${base}/${ids.exercise}">${TASK_TITLE}</a>`;
const CREATE = 'Utwórz zadanie';

// Odczyt profilu: 'throw' oznacza wyjątek w łańcuchu zapytania.
const PROFILES = {
  ok: { data: { updated_at: WINTER }, error: null },
  none: { data: null, error: null },
  error: { data: null, error: { code: 'XX000', message: RAW, details: RAW, hint: RAW } },
  thrown: 'throw',
};
// Odczyt trybu: 'throw' oznacza wyjątek w wywołaniu rpc.
const MODES = {
  manual: { data: false, error: null },
  automatic: { data: true, error: null },
  failed: { data: null, error: { code: '57014', message: RAW, details: RAW, hint: RAW } },
  thrown: 'throw',
};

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

// Łańcuch zapytania: await daje listę, maybeSingle() daje pojedynczy wiersz (albo rzuca wyjątek, gdy to wartość 'throw').
function chain(list, single) {
  const query = { select() { return query; }, eq() { return query; }, order() { return query; }, limit() { return query; },
    gt() { return query; },
    maybeSingle() { if (single === 'throw') throw new Error(RAW); return Promise.resolve(single); },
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

/** profile: odczyt company_profiles; mode: odpowiedź read_exercise_ai_settings; actionState: stan formularza po akcji. */
async function render({ profile = 'ok', mode = 'manual', enabled = true, editable = true, canEdit = true, actionState = {} } = {}) {
  const calls = [];
  const client = {
    from(table) {
      if (table === 'company_profiles') {
        calls.push(['company_profiles']);
        const answer = PROFILES[profile];
        return chain({ data: null, error: null }, answer === 'throw' ? 'throw' : answer);
      }
      if (table === 'latest_exercise_definitions') {
        return chain({ data: [{ exercise_id: ids.exercise, version: 1, definition: { title: TASK_TITLE, durationMinutes: 30 } }], error: null }, { data: null, error: null });
      }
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
  {
    const up = '../'.repeat(6) + 'lib/';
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
const noRawError = (html, label) => {
  assert.ok(!html.includes(RAW), label);
  assert.ok(!html.includes('XX000') && !html.includes('57014'), label);
};
const taskListVisible = (html, label) => {
  assert.equal(count(html, TASK_LINK), 1, label);
};

// Sekcja zostaje, jest otwarta, ma jeden alert z jednym zdaniem i ponowieniem, bez formularza.
function assertProfileFailure(html, label) {
  assert.equal(count(html, SECTION), 1, label);
  assert.equal(count(html, '<details open=""><summary>'), 1, label);
  assert.equal(alertCount(html), 1, label);
  assert.equal(count(html, PROFILE_ALERT), 1, label);
  assert.equal(count(html, RETRY), 1, label);
  assert.equal(count(html, MODE_ALERT), 0, label);
  assert.equal(count(html, MANUAL_TEXT), 0, label);
  noFormOffered(html, label);
  noRawError(html, label);
}

test('błąd odczytu profilu (zwrócony błąd): sekcja otwarta, jeden alert z ponowieniem, bez formularza, lista zadań widoczna', async () => {
  const { html } = await render({ profile: 'error', mode: 'manual' });
  assertProfileFailure(html, 'błąd');
  taskListVisible(html, 'błąd');
  assert.equal(count(html, CREATE), 1, html);
});

test('błąd odczytu profilu (wyjątek): tak samo jak zwrócony błąd', async () => {
  const { html } = await render({ profile: 'thrown', mode: 'automatic' });
  assertProfileFailure(html, 'wyjątek');
  taskListVisible(html, 'wyjątek');
});

test('firma bez profilu (dane null, bez błędu): formularz i tekst jak dotąd, bez alertu', async () => {
  const { html } = await render({ profile: 'none', mode: 'manual' });
  assert.equal(count(html, CHECKBOX), 1, html);
  assert.equal(count(html, SUBMIT), 1, html);
  assert.equal(count(html, MANUAL_TEXT), 1, html);
  assert.equal(alertCount(html), 0, html);
  assert.equal(count(html, '<details><summary>'), 1, html);
});

test('udane odczyty: HTML taki sam jak przy firmie bez profilu, bez alertu', async () => {
  const ok = await render({ profile: 'ok', mode: 'manual' });
  const none = await render({ profile: 'none', mode: 'manual' });
  assert.equal(ok.html, none.html);
  assert.equal(alertCount(ok.html), 0, ok.html);
  assert.equal(count(ok.html, PROFILE_ALERT), 0, ok.html);
});

test('oba odczyty nieudane (profil błąd, tryb błąd): jeden komunikat, bez formularza', async () => {
  const { html } = await render({ profile: 'error', mode: 'failed' });
  assertProfileFailure(html, 'błąd + tryb');
  assert.equal(count(html, MODE_ALERT), 0, html);
});

test('oba odczyty nieudane (profil wyjątek, tryb wyjątek): jeden komunikat, bez formularza', async () => {
  const { html } = await render({ profile: 'thrown', mode: 'thrown' });
  assertProfileFailure(html, 'wyjątek + tryb');
});

test('flaga EXERCISE_AI_ENABLED wyłączona: brak sekcji, brak alertu, brak odczytu profilu', async () => {
  const { html, calls } = await render({ profile: 'error', enabled: false });
  assert.equal(count(html, SECTION), 0, html);
  assert.equal(alertCount(html), 0, html);
  assert.equal(count(html, PROFILE_ALERT), 0, html);
  assert.deepEqual(calls, [], 'flaga');
  taskListVisible(html, 'flaga');
});

test('członek tylko do odczytu: brak sekcji, brak alertu, brak odczytu, lista zadań widoczna', async () => {
  const { html, calls } = await render({ profile: 'error', mode: 'failed', canEdit: false, editable: false });
  assert.equal(count(html, SECTION), 0, html);
  noFormOffered(html, 'członek');
  assert.equal(alertCount(html), 0, html);
  assert.equal(count(html, PROFILE_ALERT), 0, html);
  assert.deepEqual(calls, [], 'członek');
  taskListVisible(html, 'członek');
});

test('zamknięta rekrutacja: brak sekcji, brak alertu, brak odczytu, lista zadań widoczna', async () => {
  const { html, calls } = await render({ profile: 'thrown', mode: 'thrown', editable: false });
  assert.equal(count(html, SECTION), 0, html);
  noFormOffered(html, 'zamknięta');
  assert.equal(alertCount(html), 0, html);
  assert.deepEqual(calls, [], 'zamknięta');
  taskListVisible(html, 'zamknięta');
});

test('wynik po udanym przygotowaniu zostaje, gdy ponowny odczyt profilu się nie udaje', async () => {
  for (const profile of ['error', 'thrown']) {
    const { html } = await render({ profile, mode: 'manual', actionState: { exerciseId: ids.exercise } });
    assert.equal(count(html, READY), 1, html);
    assert.equal(count(html, `<a href="${base}/${ids.exercise}">${VIEW}</a>`), 1, html);
    assert.equal(alertCount(html), 0, html);
    assert.equal(count(html, PROFILE_ALERT), 0, html);
    assert.equal(count(html, SUBMIT), 0, html);
    taskListVisible(html, profile);
    noRawError(html, profile);
  }
});

test('wynik po udanym przygotowaniu zostaje przy obu odczytach nieudanych: jeden komunikat o wyniku', async () => {
  const { html } = await render({ profile: 'thrown', mode: 'failed', actionState: { exerciseId: ids.exercise } });
  assert.equal(count(html, READY), 1, html);
  assert.equal(alertCount(html), 0, html);
  noRawError(html, 'oba');
});
