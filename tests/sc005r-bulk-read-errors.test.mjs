// SC-005r (issue #803): ekran wgrywania wielu CV mówi, że nie udało się odczytać pakietu albo wcześniejszych paczek,
// zamiast twierdzić, że pakiet jest pusty i że paczek nie ma.
// Strona, uploader i lib/company-access.ts (role) działają naprawdę; atrapami są klient bazy, nawigacja,
// przełącznik AI i akcje serwera. Uploader dostaje z góry wybrane pliki, bo dopiero wtedy pokazuje stan pakietu.
// Brak wiersza salda = firma bez pakietu, czyli prawdziwe 0: brak dostępu sc19_get_balance zgłasza błędem 42501.
// Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as cvBulk from '../lib/cv-bulk.ts';
import * as cvBulkClose from '../lib/cv-bulk-close.ts';

const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/';
const LIB = '../../../../../../lib/';
const companyId = '90000000-0000-4000-8000-0000000000c1';
const recruitmentId = '90000000-0000-4000-8000-0000000000a1';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const ownerId = '90000000-0000-4000-8000-0000000000e1';
const memberId = '90000000-0000-4000-8000-0000000000e2';

const BALANCE_FAILED = '<p role="alert">Nie udało się odczytać stanu pakietu, więc nie można teraz wgrać CV — odśwież stronę.</p>';
const BATCHES_FAILED = '<p role="alert">Nie udało się wczytać wcześniejszych paczek — odśwież stronę.</p>';
const EMPTY_PACKAGE = 'Pakiet jest pusty — żaden plik nie zostanie przetworzony.';
const NO_BATCHES = '<p>Brak paczek w tej rekrutacji.</p>';
const READ_ONLY = '<p>Masz dostęp tylko do odczytu.</p>';
const CLOSED = '<p role="alert">Rekrutacja jest wstrzymana lub zamknięta — nie można dodawać CV.</p>';
const ARCHIVED = '<p role="alert">Stanowisko jest zarchiwizowane — nie można dodawać CV.</p>';
const BLOCKED = 'Analiza AI jest teraz wyłączona';
const START = 'Rozpocznij przetwarzanie</button>';
const BATCH_LINK = 'Paczka z ';

const batch = { id: '90000000-0000-4000-8000-0000000000b1', status: 'completed', declared_files: 3, done: 2, errors: 1,
  pending: 0, created_at: '2026-11-01T10:00:00+00:00' };
const balanceOf = available => ({ data: [{ plan: 'PRESELEKCJA', available, free_claimed: false }], error: null });
const failure = { data: null, error: { code: '57014', message: 'syntetyczny błąd' } };
const editors = ['owner', 'recruiter'];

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

const link = { __esModule: true, default: props => React.createElement('a', { href: props.href }, props.children) };
const navigation = {
  notFound() { throw new Error('notFound'); },
  redirect() { throw new Error('redirect'); },
  useRouter: () => ({ push() {} }),
};

/** Prawdziwy uploader z dwoma wybranymi plikami (pierwszy useState w komponencie to lista plików). */
function uploaderWithFiles() {
  const files = ['a.pdf', 'b.pdf'].map(name => ({ name, size: 1000, blob: new Blob(['x']) }));
  let states = 0;
  const { BulkUploader } = load(DIR + 'uploader.tsx', {
    react: { ...React, useState: initial => React.useState(states++ === 0 ? files : initial) },
    'next/link': link, 'next/navigation': navigation,
    [LIB + 'cv-bulk']: cvBulk, [LIB + 'cv-bulk-close']: cvBulkClose,
    './actions': { closeBulkUpload() {}, createBulkBatch() {} },
  });
  return BulkUploader;
}

async function render({ role = 'owner', recruitment = 'open', position = 'active', aiEnabled = true,
  balance = balanceOf(5), batches = { data: [batch], error: null } } = {}) {
  const rows = {
    companies: [{ id: companyId, owner_id: ownerId }],
    company_members: role === 'owner' ? [] : [{ company_id: companyId, user_id: memberId, role }],
    recruitments: [{ id: recruitmentId, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: recruitment }],
    positions: [{ id: positionId, company_id: companyId, status: position }],
  };
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: role === 'owner' ? ownerId : memberId } } }) },
    from(table) {
      const filters = [];
      const query = {
        select: () => query,
        eq: (column, value) => { filters.push([column, value]); return query; },
        maybeSingle: async () => ({ data: rows[table].find(row => filters.every(([c, v]) => row[c] === v)) ?? null, error: null }),
      };
      return query;
    },
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === 'sc19_get_balance') return balance;
      if (name === 'cv_bulk_recruitment_batches') return batches;
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const page = load(DIR + 'page.tsx', {
    'next/link': link, 'next/navigation': navigation,
    [LIB + 'company-access']: access,
    [LIB + 'cv-bulk']: cvBulk,
    [LIB + 'screening-dispatch']: { screeningAiUserEnabled: () => aiEnabled },
    [LIB + 'polish-date-time']: polishDateTime,
    './uploader': { BulkUploader: uploaderWithFiles() },
  });
  const element = await page.default({ params: Promise.resolve({ companyId, recruitmentId }) });
  return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), calls };
}

const count = (html, text) => html.split(text).length - 1;
function assertNoUpload(html, label) {
  for (const text of ['type="file"', START, EMPTY_PACKAGE, 'Zostało CV w pakiecie', '/billing', 'Zamów pakiet'])
    assert.equal(count(html, text), 0, `${label}: bez „${text}”`);
}

test('błąd odczytu pakietu: jedno zdanie, bez uploadera, pustego pakietu, liczby CV i zamówienia; paczki widoczne', async () => {
  for (const role of editors) {
    const { html } = await render({ role, balance: failure });
    assert.equal(count(html, BALANCE_FAILED), 1, role);
    assert.equal(count(html, 'role="alert"'), 1, role);
    assertNoUpload(html, role);
    assert.equal(count(html, BATCH_LINK), 1, role);
  }
});

test('błąd odczytu paczek: jedno zdanie, nigdy „Brak paczek”; uploader działa', async () => {
  for (const role of editors) {
    const { html } = await render({ role, batches: failure });
    assert.equal(count(html, BATCHES_FAILED), 1, role);
    assert.equal(count(html, 'Brak paczek'), 0, role);
    assert.equal(count(html, BALANCE_FAILED), 0, role);
    assert.ok(html.includes('Zostało CV w pakiecie: <strong>5</strong>') && html.includes(START), role);
  }
});

test('oba błędy naraz: oba zdania, po jednym razie', async () => {
  for (const role of editors) {
    const { html } = await render({ role, balance: failure, batches: failure });
    assert.equal(count(html, BALANCE_FAILED), 1, role);
    assert.equal(count(html, BATCHES_FAILED), 1, role);
    assert.equal(count(html, 'Brak paczek'), 0, role);
    assertNoUpload(html, role);
  }
});

test('saldo 0 i brak wiersza salda (firma bez pakietu): pakiet pusty i link do zamówienia jak dotąd', async () => {
  for (const role of editors) for (const balance of [balanceOf(0), { data: [], error: null }]) {
    const { html } = await render({ role, balance });
    assert.equal(count(html, `<p role="alert">${EMPTY_PACKAGE}</p>`), 1, role);
    assert.ok(html.includes('Zostało CV w pakiecie: <strong>0</strong>'), role);
    assert.ok(html.includes(`href="/dashboard/${companyId}/billing"`), role);
    assert.match(html, /<button type="button" disabled="">Rozpocznij przetwarzanie/);
    assert.equal(count(html, BALANCE_FAILED), 0, role);
  }
});

test('saldo powyżej 0: uploader z liczbą CV, bez alertu', async () => {
  for (const role of editors) {
    const { html } = await render({ role });
    assert.ok(html.includes('Zostało CV w pakiecie: <strong>5</strong>') && html.includes(START), role);
    assert.equal(count(html, 'role="alert"'), 0, role);
    assert.equal(count(html, BATCH_LINK), 1, role);
  }
});

test('prawdziwie pusta lista paczek: „Brak paczek” jak dotąd, także przy błędzie pakietu', async () => {
  for (const balance of [balanceOf(5), failure]) {
    const { html } = await render({ balance, batches: { data: [], error: null } });
    assert.equal(count(html, NO_BATCHES), 1);
    assert.equal(count(html, BATCHES_FAILED), 0);
  }
});

test('tylko odczyt: zdanie o dostępie bez zdania o pakiecie; błąd paczek jest pokazany', async () => {
  const ok = await render({ role: 'viewer', balance: failure });
  assert.equal(count(ok.html, READ_ONLY), 1);
  assert.equal(count(ok.html, 'role="alert"'), 0);
  assert.equal(count(ok.html, BATCH_LINK), 1);
  assertNoUpload(ok.html, 'viewer');
  const failed = await render({ role: 'viewer', balance: failure, batches: failure });
  assert.equal(count(failed.html, READ_ONLY), 1);
  assert.equal(count(failed.html, BATCHES_FAILED), 1);
  assert.equal(count(failed.html, 'role="alert"'), 1);
  assert.equal(count(failed.html, 'Brak paczek'), 0);
});

test('zamknięta rekrutacja, zarchiwizowane stanowisko i wyłączone AI mają pierwszeństwo przed błędem pakietu', async () => {
  for (const [options, text] of [[{ recruitment: 'paused' }, CLOSED], [{ recruitment: 'closed' }, CLOSED],
    [{ position: 'archived' }, ARCHIVED], [{ aiEnabled: false }, BLOCKED]]) {
    const { html } = await render({ ...options, balance: failure });
    assert.equal(count(html, text), 1, text);
    assert.equal(count(html, BALANCE_FAILED), 0, text);
    assert.equal(count(html, 'role="alert"'), 1, text);
    assertNoUpload(html, text);
  }
});

test('odczyty bez zmian: saldo tej firmy i paczki tej rekrutacji, po jednym razie', async () => {
  const { calls } = await render({ balance: failure, batches: failure });
  assert.deepEqual(calls, [['sc19_get_balance', { target_company: companyId }],
    ['cv_bulk_recruitment_batches', { target_recruitment: recruitmentId }]]);
});
