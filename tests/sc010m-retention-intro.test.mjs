// ROADMAP R0 SC-010m (issue #1126): wstęp ekranu retencji mówi to, co ekran robi w każdej konfiguracji: zatwierdzenie
// wstrzymuje zmiany, a na tym ekranie nie uruchamia się wykonanie usunięcia. Strona działa naprawdę; atrapami są
// klient bazy, nawigacja, dostęp do firmy i formularz. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Module, createRequire} from 'node:module';
import ts from 'typescript';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import * as helpers from '../lib/erasure-preview.ts';
import * as polishDates from '../lib/polish-date-time.ts';

const DIR = 'app/dashboard/[companyId]/candidates/[candidateId]/retention/';
const LIB = '../../../../../../lib/';
const companyId = '90000000-0000-4000-8000-0000000000c1';
const candidateId = '90000000-0000-4000-8000-0000000000a1';
const INTRO = 'Ten ekran pozwala ustalić zasady przechowywania i sprawdzić zakres danych. Zatwierdzenie żądania usunięcia wstrzymuje zmiany tych danych. Na tym ekranie nie uruchamia się wykonanie usunięcia.';

const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, mocks) {
  const absolute = root + file;
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = id => (id.endsWith('/lib/polish-date-time') ? polishDates : Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true},
  }).outputText, absolute);
  return mod.exports;
}

async function render() {
  const page = load(DIR + 'page.tsx', {
    'next/link': {__esModule: true, default: props => React.createElement('a', {href: props.href}, props.children)},
    'next/navigation': {notFound() { throw new Error('notFound'); }},
    '../../../../../../lib/company-access': {companyAccess: async () => ({
      company: {owner_id: 'wlasciciel'},
      user: {id: 'wlasciciel'},
      client: {
        from: () => ({select() { return this; }, eq() { return this; }, async maybeSingle() { return {data: {first_name: 'Fikcyjna', last_name: 'Osoba'}, error: null}; }}),
        async rpc() { return {data: {revision: 0, rules: []}, error: null}; },
      },
    })},
    '../../../../../../lib/erasure-preview': helpers,
    './forms': {RetentionWorkspace: () => React.createElement('div', {'data-testid': 'workspace'})},
  });
  return renderToStaticMarkup(await page.default({params: Promise.resolve({companyId, candidateId})}));
}

test('wstęp mówi, co ekran robi, a nie że wykonanie usunięcia nie jest dostępne', async () => {
  const html = await render();
  assert.ok(html.includes(`<p>${INTRO}</p>`), 'nowy wstęp jest na stronie');
  assert.ok(!html.includes('Wykonanie usunięcia nie jest dostępne'), 'stary wstęp zniknął');
  assert.ok(html.includes('data-testid="workspace"'), 'sekcje zatwierdzenia są na tej samej stronie');
});
