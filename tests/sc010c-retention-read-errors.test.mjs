// SC-010c (issue #816): ekran retencji przy nieudanym odczycie kandydata mówi, że danych nie udało się wczytać,
// i daje ponowienie, zamiast udawać, że strony nie ma (co można odczytać jako „dane już usunięte”).
// „Nie znaleziono” zostaje tylko dla braku kandydata, kandydata innej firmy, błędnego id (22P02) i osoby
// niebędącej właścicielem. Strona, formularze i lib/company-access.ts działają naprawdę; atrapami są klient
// bazy, nawigacja (notFound rzuca), akcje i formularz wykonania usunięcia. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as helpers from '../lib/erasure-preview.ts';
import * as polishDates from '../lib/polish-date-time.ts';

const DIR = 'app/dashboard/[companyId]/candidates/[candidateId]/retention/';
const LIB = '../../../../../../lib/';
const companyId = '90000000-0000-4000-8000-0000000000c1';
const otherCompanyId = '90000000-0000-4000-8000-0000000000c2';
const ownerId = '90000000-0000-4000-8000-0000000000e1';
const memberId = '90000000-0000-4000-8000-0000000000e2';
const candidateId = '90000000-0000-4000-8000-0000000000a1';
const otherCandidateId = '90000000-0000-4000-8000-0000000000a2';
const foreignCandidateId = '90000000-0000-4000-8000-0000000000a3';
const missingCandidateId = '90000000-0000-4000-8000-0000000000ff';
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';

const back = id => `/dashboard/${companyId}/candidates/${id}`;
const failedPage = (id = candidateId) =>
  `<main class="workspace"><section><a href="${back(id)}">← Kandydat</a><h1>Retencja i podgląd usunięcia</h1>`
  + `<p role="alert">Nie udało się wczytać danych kandydata. <a href="${back(id)}/retention">Spróbuj ponownie</a></p></section></main>`;

const failure = code => ({ data: null, error: { code, message: RAW, details: RAW, hint: RAW } });
// 57014: przekroczony czas zapytania; pusty kod: błąd sieci w postgrest-js; XX000 i 42501: inne błędy bazy.
const FAILURES = ['57014', '', 'XX000', '42501', undefined];

const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, mocks) {
  const absolute = root + file;
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = id => (id.endsWith('/lib/polish-date-time') ? polishDates : Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}

const link = { __esModule: true, default: props => React.createElement('a', { href: props.href }, props.children) };
const navigation = {
  notFound() { throw new Error('notFound'); },
  redirect() { throw new Error('redirect'); },
};
const forms = load(DIR + 'forms.tsx', {
  './actions': { saveRetentionPolicy() {}, confirmSubject() {}, previewErasure() {}, searchSubjectCandidates() {} },
  '../../../retention/forms': { ErasureAuthorization: () => null },
  [LIB + 'erasure-preview']: helpers,
});
// Skrypt obsługi formularzy React dokleja raz na końcu dokumentu, więc porównujemy HTML bez niego.
const html = element => renderToStaticMarkup(element).replace(/<!-- -->|<script>[\s\S]*?<\/script>/g, '');

/** candidateError: odpowiedź z błędem zamiast wiersza kandydata. */
async function render({ role = 'owner', candidate = candidateId, candidateError = null } = {}) {
  const userId = role === 'owner' ? ownerId : memberId;
  const rows = {
    companies: [{ id: companyId, owner_id: ownerId }],
    company_members: role === 'owner' ? [] : [{ company_id: companyId, user_id: memberId, role }],
    candidates: [candidateId, otherCandidateId].map(id => ({ id, company_id: companyId, first_name: 'Fikcyjna', last_name: 'Osoba' }))
      .concat({ id: foreignCandidateId, company_id: otherCompanyId, first_name: 'Obca', last_name: 'Osoba' }),
  };
  const calls = [];
  const reads = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: userId } } }) },
    from(table) {
      const filters = [];
      const query = {
        select: () => query,
        eq: (column, value) => { filters.push([column, value]); return query; },
        maybeSingle: async () => {
          reads.push(table);
          if (table === 'candidates' && candidateError) return candidateError;
          return { data: rows[table].find(row => filters.every(([c, v]) => row[c] === v)) ?? null, error: null };
        },
      };
      return query;
    },
    async rpc(name, args) {
      calls.push([name, args]);
      return { data: null, error: null };
    },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const page = load(DIR + 'page.tsx', {
    'next/link': link, 'next/navigation': navigation,
    [LIB + 'company-access']: access,
    [LIB + 'erasure-preview']: helpers,
    './forms': forms,
  });
  try {
    const element = await page.default({ params: Promise.resolve({ companyId, candidateId: candidate }) });
    return { html: html(element), calls, reads };
  } catch (error) {
    throw Object.assign(error, { calls, reads });
  }
}

const notFound = (options, label) => assert.rejects(render(options), error => {
  assert.equal(error.message, 'notFound', label);
  assert.deepEqual(error.calls, [], label);
  return true;
}, label);

test('udany odczyt: ekran jak dotąd, z nazwiskiem i formularzami, bez alertu', async () => {
  const { html: page, calls } = await render();
  const workspace = html(React.createElement(forms.RetentionWorkspace, {
    companyId, candidateId, policyRevision: 0, rules: [], resolutionRevision: 0, selectedIds: [],
  }));
  assert.equal(page, `<main class="workspace"><section><a href="${back(candidateId)}">← Kandydat</a>`
    + '<h1>Retencja i podgląd usunięcia</h1><p>Fikcyjna Osoba</p>'
    + `<p>Ten ekran pozwala ustalić zasady przechowywania i sprawdzić zakres danych. Zatwierdzenie żądania usunięcia wstrzymuje zmiany tych danych. Na tym ekranie nie uruchamia się wykonanie usunięcia.</p>${workspace}</section></main>`);
  assert.deepEqual(calls, [
    ['get_candidate_retention_policy', { target_company: companyId }],
    ['get_erasure_subject_resolution', { target_candidate: candidateId }],
  ]);
});

test('nie znaleziono: brak kandydata, kandydat innej firmy i błędny id (22P02), bez RPC', async () => {
  await notFound({ candidate: missingCandidateId }, 'brak');
  await notFound({ candidate: foreignCandidateId }, 'inna firma');
  await notFound({ candidate: 'zly-adres', candidateError: failure('22P02') }, '22P02');
});

test('nie znaleziono: osoba niebędąca właścicielem, bez odczytu kandydata', async () => {
  for (const role of ['recruiter', 'viewer']) {
    for (const options of [{}, { candidate: missingCandidateId }, { candidateError: failure('57014') }]) {
      await assert.rejects(render({ role, ...options }), error => {
        assert.equal(error.message, 'notFound', role);
        assert.ok(!error.reads.includes('candidates'), role);
        assert.deepEqual(error.calls, [], role);
        return true;
      });
    }
  }
});

test('nieudany odczyt: ekran błędu z ponowieniem, bez nazwiska, formularzy, surowego błędu i RPC', async () => {
  for (const code of FAILURES) {
    const { html: page, calls } = await render({ candidateError: failure(code) });
    assert.equal(page, failedPage(), `${code}`);
    assert.ok(!page.includes(RAW), `${code}`);
    assert.ok(!page.includes('Fikcyjna'), `${code}`);
    assert.ok(!page.includes('<form'), `${code}`);
    assert.deepEqual(calls, [], `${code}`);
  }
});

test('ekran błędu nie zdradza, czy kandydat istnieje: dla każdego id różni się tylko adresem', async () => {
  for (const id of [otherCandidateId, foreignCandidateId, missingCandidateId]) {
    const { html: page } = await render({ candidate: id, candidateError: failure('57014') });
    assert.equal(page, failedPage(id), id);
  }
});
