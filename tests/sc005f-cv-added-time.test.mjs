// ROADMAP R0 SC-005f (issue #736): „Dodano: …” na ekranie CV kandydata i „Paczka z …” na liście paczek CV
// pokazują czas w polskim formacie z dopiskiem „(czasu polskiego)” (lib/polish-date-time). Strony renderowane
// naprawdę; dostęp do firmy, zapytania do bazy i formularze są atrapami. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as polishDateTime from '../lib/polish-date-time.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), candidate: id('5'), recruitment: id('b'), position: id('c'), batch: id('6'), batchDone: id('7') };
const WINTER = '2027-01-10T10:00:00+00:00';
const SUMMER = '2026-07-10T10:00:00+00:00';
const WINTER_PL = '10 stycznia 2027 11:00 (czasu polskiego)';
const SUMMER_PL = '10 lipca 2026 12:00 (czasu polskiego)';
// Obie strony leżą 6 poziomów pod katalogiem głównym repo (tak jak import lib/... w kodzie).
const UP = '../../../../../../';
const CV_PAGE = 'app/dashboard/[companyId]/candidates/[candidateId]/cv/page.tsx';
const BULK_PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/page.tsx';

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

// Atrapa klienta: tabela to { data, error }; pojedynczy odczyt (maybeSingle) bierze pierwszy wiersz.
function mockClient(tables, rpcs) {
  return {
    from(table) {
      const result = tables[table] ?? { data: null, error: null };
      const single = { data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data, error: null };
      const query = {
        maybeSingle: async () => single,
        then: (resolve, reject) => Promise.resolve({ data: result.data, error: null }).then(resolve, reject),
      };
      for (const step of ['select', 'eq', 'order', 'limit']) query[step] = () => query;
      return query;
    },
    async rpc(name) {
      return rpcs[name] ?? { data: [], error: null };
    },
  };
}

function commonMocks(client) {
  return {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [UP + 'lib/company-access']: { companyAccess: async () => ({ client, canEdit: false }) },
    [UP + 'lib/polish-date-time']: polishDateTime,
  };
}

const clean = html => html.replace(/<!-- -->/g, '');

test('SC-005f: ekran CV pokazuje „Dodano” w czasie polskim zimą i latem; wersja i tekst bez zmian', async () => {
  const client = mockClient({
    candidates: { data: { id: ids.candidate }, error: null },
    candidate_documents: { data: [
      { id: 'd1', status: 'reviewed', version: 2, source_text: 'ORYG-A', redacted_text: 'ZANON-A', created_at: WINTER },
      { id: 'd2', status: 'pending', version: 1, source_text: 'ORYG-B', redacted_text: 'ZANON-B', created_at: SUMMER },
    ], error: null },
  }, {});
  const mocks = { ...commonMocks(client), './forms': { IntakeForm: () => null, RedactionForm: () => null } };
  const mod = load(CV_PAGE, mocks);
  const element = await mod.default({ params: Promise.resolve({ companyId: ids.company, candidateId: ids.candidate }) });
  const html = clean(renderToStaticMarkup(element));

  assert.ok(html.includes(`Dodano: ${WINTER_PL}. Wersja 2.`), 'zimowe „Dodano” w czasie polskim');
  assert.ok(html.includes(`Dodano: ${SUMMER_PL}. Wersja 1.`), 'letnie „Dodano” w czasie polskim');
  assert.ok(html.includes('CV 1 — Sprawdzone przez rekrutera') && html.includes('CV 2 — Wymaga sprawdzenia'));
  assert.ok(html.includes('ZANON-A') && html.includes('ZANON-B'), 'tekst CV bez zmian');
  assert.ok(html.includes(`href="/dashboard/${ids.company}/candidates/${ids.candidate}"`), 'link powrotu');
  for (const raw of [WINTER, SUMMER, 'Invalid Date']) assert.ok(!html.includes(raw), `surowa data: ${raw}`);
});

test('SC-005f: lista paczek CV pokazuje „Paczka z” w czasie polskim zimą i latem; link i liczniki bez zmian', async () => {
  const batches = [
    { id: ids.batch, status: 'running', declared_files: 3, done: 2, errors: 1, pending: 0, created_at: WINTER },
    { id: ids.batchDone, status: 'completed', declared_files: 2, done: 2, errors: 0, pending: 0, created_at: SUMMER },
  ];
  const client = mockClient({
    recruitments: { data: { id: ids.recruitment, name: 'Rekrutacja testowa', status: 'open', position_id: ids.position }, error: null },
    positions: { data: { id: ids.position, status: 'active' }, error: null },
  }, {
    sc19_get_balance: { data: [{ available: 5 }], error: null },
    cv_bulk_recruitment_batches: { data: batches, error: null },
  });
  const mocks = { ...commonMocks(client),
    [UP + 'lib/cv-bulk']: { BULK_MAX_FILES: 10, BULK_MAX_FILE_BYTES: 1024, bulkIntakeBlocked: () => null },
    [UP + 'lib/screening-dispatch']: { screeningAiUserEnabled: () => false },
    './uploader': { BulkUploader: () => null } };
  const mod = load(BULK_PAGE, mocks);
  const element = await mod.default({ params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment }) });
  const html = clean(renderToStaticMarkup(element));
  const base = `/dashboard/${ids.company}/recruitments/${ids.recruitment}/bulk`;

  assert.ok(html.includes(`href="${base}/${ids.batch}">Paczka z ${WINTER_PL}</a>`), 'zimowa paczka w czasie polskim');
  assert.ok(html.includes(`href="${base}/${ids.batchDone}">Paczka z ${SUMMER_PL}</a>`), 'letnia paczka w czasie polskim');
  assert.ok(html.includes(' — plików: 3, gotowe: 2, błędy: 1, w toku: 0'), 'liczniki bez zmian');
  assert.ok(html.includes(' — plików: 2, gotowe: 2, błędy: 0, w toku: 0 · zakończona'), 'status zakończenia bez zmian');
  for (const raw of [WINTER, SUMMER, 'Invalid Date']) assert.ok(!html.includes(raw), `surowa data: ${raw}`);
});
