// ROADMAP R1 SC-014e (issue #721): lista dostępów wydanych automatycznie pokazuje termin rozpoczęcia
// jako polską datę i godzinę (czas polski), a nie surowy zapis z bazy. Komponent renderowany naprawdę;
// polishDateTime jest prawdziwy, a moduł dostępu podmieniony tylko na importy z lib (jak w sc014d).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as autoAccessHelpers from '../lib/exercise-ai-auto-access.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';

const ids = {
  company: 'aaaaaaaa-1111-4222-8333-444444444444',
  recruitment: 'bbbbbbbb-1111-4222-8333-444444444444',
  application: 'cccccccc-1111-4222-8333-444444444444',
  definition: 'dddddddd-1111-4222-8333-444444444444',
  grant: 'ffffffff-1111-4222-8333-444444444444',
};
const componentPath = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/exercise-ai-auto-release-section.tsx';
const LABEL = 'rozpoczęcie do ';
const UNKNOWN = 'termin rozpoczęcia nieznany, odśwież stronę';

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

const mod = load(componentPath, {
  'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
  './exercise-ai-auto-release': { ExerciseAiAutoReleaseSwitch: () => null },
  '../../../../../lib/exercise-ai-auto-access': autoAccessHelpers,
  '../../../../../lib/polish-date-time': polishDateTime,
});

function row(startBy, extra = {}) {
  return {
    grantId: ids.grant, applicationId: ids.application, definitionId: ids.definition, candidateName: 'Anna Nowak',
    title: 'Test planowania', version: 1, revision: 1, startBy, revoked: false, ...extra,
  };
}

function render(rows) {
  const value = { autoRelease: true, issued: 0, access: rows, total: rows.length, truncated: false };
  const html = renderToStaticMarkup(mod.ExerciseAiAutoAccessList({ value, companyId: ids.company, recruitmentId: ids.recruitment }));
  return html.replace(/<!-- -->/g, '');
}

test('zima: termin 10:00 UTC pokazany jako 11:00 czasu polskiego', () => {
  const html = render([row('2027-01-10T10:00:00+00:00')]);
  assert.ok(html.includes(LABEL + '10 stycznia 2027 11:00 (czasu polskiego)'), html);
});

test('lato: termin 10:00 UTC pokazany jako 12:00 czasu polskiego', () => {
  const html = render([row('2026-07-10T10:00:00+00:00')]);
  assert.ok(html.includes(LABEL + '10 lipca 2026 12:00 (czasu polskiego)'), html);
});

test('dostęp odwołany: pokazuje tylko „dostęp odwołany”, bez żadnej daty', () => {
  const html = render([row('2027-01-10T10:00:00+00:00', { revoked: true })]);
  assert.ok(html.includes('dostęp odwołany'), html);
  assert.ok(!html.includes(LABEL), 'bez terminu rozpoczęcia');
  assert.ok(!html.includes('2027'), 'bez daty');
  assert.ok(!html.includes(UNKNOWN), 'bez komunikatu o nieznanym terminie');
});

test('wartość nieczytelna: komunikat zamiast „Invalid Date” lub surowej wartości', () => {
  const html = render([row('to-nie-jest-data')]);
  assert.ok(html.includes(UNKNOWN), html);
  assert.ok(!html.includes('Invalid Date'), html);
  assert.ok(!html.includes('to-nie-jest-data'), 'surowa wartość z bazy');
  assert.ok(!html.includes(LABEL), html);
});

test('w jednej liście nieczytelna data nie psuje poprawnej sąsiedniej', () => {
  const html = render([row('2027-01-10T10:00:00+00:00'), row('', { grantId: 'eeeeeeee-1111-4222-8333-444444444444' })]);
  assert.ok(html.includes(LABEL + '10 stycznia 2027 11:00 (czasu polskiego)'), html);
  assert.ok(html.includes(UNKNOWN), html);
  assert.ok(!html.includes('Invalid Date'), html);
});

test('na liście nie ma surowego zapisu ISO terminu', () => {
  const html = render([row('2027-01-10T10:00:00+00:00')]);
  assert.ok(!html.includes('2027-01-10T10:00:00'), 'surowy zapis z bazy');
  assert.ok(!html.includes('+00:00'), 'surowa strefa z bazy');
});
