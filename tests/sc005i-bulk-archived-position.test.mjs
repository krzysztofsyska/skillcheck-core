// SC-005i (issue #759): ekran wgrywania wielu CV mówi od razu, że stanowisko jest zarchiwizowane,
// zamiast pokazać uploader, który baza odrzuci (cv_bulk_create_batch -> cv_bulk_recruitment_closed).
// Strona renderowana naprawdę; atrapy tylko dla sesji (companyAccess), ekranu dla screening-dispatch,
// uploadera (znacznik) i next/*. Prawdziwe lib/cv-bulk i lib/polish-date-time. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as cvBulk from '../lib/cv-bulk.ts';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const otherCompanyId = '90000000-0000-4000-8000-0000000000c2';
const recruitmentId = '90000000-0000-4000-8000-0000000000a1';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const pageFile = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/page.tsx';

const ARCHIVED = 'Stanowisko jest zarchiwizowane — nie można dodawać CV.';
const ARCHIVED_HTML = `<p role="alert">${ARCHIVED}</p>`;
const CLOSED = 'Rekrutacja jest wstrzymana lub zamknięta — nie można dodawać CV.';
const CLOSED_HTML = `<p role="alert">${CLOSED}</p>`;
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const BLOCKED = 'Analiza AI jest teraz wyłączona, więc nie można wgrać paczki CV. Pakiet nie został naruszony. Spróbuj ponownie później.';
const UPLOADER = '<i data-marker="uploader"></i>';
const BATCHES_HEADING = '<h2>Wcześniejsze paczki</h2>';
const BATCH_LINK = 'Paczka z ';

const batch = { id: '90000000-0000-4000-8000-0000000000b1', status: 'completed', declared_files: 3, done: 2, errors: 1,
  pending: 0, created_at: '2026-11-01T10:00:00+00:00' };

const root = fileURLToPath(new URL('../', import.meta.url));

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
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

/** Minimalny klient: tabele z filtrami eq (także company_id), zapis zapytań, RPC paczek i salda. */
function fakeClient({ recruitment = 'open', positions, positionError = false, batches = [batch] }) {
  const data = {
    recruitments: [{ id: recruitmentId, company_id: companyId, position_id: positionId, name: 'Rekrutacja syntetyczna', status: recruitment }],
    positions,
  };
  const queries = [];
  const from = table => {
    const q = { table, select: undefined, filters: [] };
    queries.push(q);
    const builder = {
      select: columns => { q.select = columns; return builder; },
      eq: (column, value) => { q.filters.push([column, value]); return builder; },
      maybeSingle: async () => {
        if (table === 'positions' && positionError) return { data: null, error: { message: 'syntetyczny błąd' } };
        const rows = (data[table] ?? []).filter(row => q.filters.every(([column, value]) => row[column] === value));
        return { data: rows[0] ?? null, error: null };
      },
    };
    return builder;
  };
  return {
    from,
    queries,
    async rpc(name) {
      if (name === 'sc19_get_balance') return { data: [{ available: 3 }], error: null };
      if (name === 'cv_bulk_recruitment_batches') return { data: batches, error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
  };
}

async function render({ recruitment = 'open', position = 'active', readOnly = false, aiEnabled = true,
  positions, positionError = false, batches } = {}) {
  const client = fakeClient({
    recruitment, positionError, batches,
    positions: positions ?? [{ id: positionId, company_id: companyId, status: position }],
  });
  const navigation = { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } };
  const mod = load(pageFile, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': navigation,
    '../../../../../../lib/company-access': { companyAccess: async () => ({ client, canEdit: !readOnly }) },
    '../../../../../../lib/screening-dispatch': { screeningAiUserEnabled: () => aiEnabled },
    '../../../../../../lib/cv-bulk': cvBulk,
    '../../../../../../lib/polish-date-time': polishDateTime,
    './uploader': { BulkUploader: () => createElement('i', { 'data-marker': 'uploader' }) },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId, recruitmentId }),
    searchParams: Promise.resolve({}),
  });
  return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), client };
}

const count = (html, text) => html.split(text).length - 1;

test('stanowisko zarchiwizowane, rekrutacja szkic lub otwarta: zdanie raz, bez uploadera, wcześniejsze paczki widoczne', async () => {
  for (const recruitment of ['draft', 'open']) {
    const { html } = await render({ recruitment, position: 'archived' });
    assert.equal(count(html, ARCHIVED), 1, `${recruitment}: zdanie dokładnie raz`);
    assert.ok(html.includes(ARCHIVED_HTML), `${recruitment}: zdanie w alercie`);
    assert.equal(count(html, UPLOADER), 0, `${recruitment}: bez uploadera`);
    assert.equal(count(html, BLOCKED), 0);
    assert.ok(html.includes(BATCHES_HEADING) && html.includes(BATCH_LINK), `${recruitment}: paczki widoczne`);
  }
});

test('rekrutacja wstrzymana lub zamknięta, stanowisko aktywne lub zarchiwizowane: stare zdanie, bez uploadera, bez nowego zdania', async () => {
  for (const position of ['active', 'archived']) {
    for (const recruitment of ['paused', 'closed']) {
      const { html } = await render({ recruitment, position });
      assert.equal(count(html, CLOSED), 1, `${recruitment}/${position}: dotychczasowe zdanie`);
      assert.ok(html.includes(CLOSED_HTML));
      assert.equal(count(html, ARCHIVED), 0, `${recruitment}/${position}: bez nowego zdania`);
      assert.equal(count(html, UPLOADER), 0);
      assert.ok(html.includes(BATCHES_HEADING) && html.includes(BATCH_LINK), 'paczki widoczne');
    }
  }
});

test('zarchiwizowane stanowisko, widok tylko do odczytu: tylko zdanie o dostępie', async () => {
  const { html } = await render({ readOnly: true, position: 'archived' });
  assert.equal(count(html, READ_ONLY), 1);
  assert.equal(count(html, ARCHIVED), 0);
  assert.equal(count(html, CLOSED), 0);
  assert.equal(count(html, UPLOADER), 0);
  assert.ok(!html.includes('role="alert"'));
});

test('błąd odczytu stanowiska: odrzuca z komunikatem', async () => {
  await assert.rejects(render({ positionError: true }), { message: 'Nie udało się wczytać stanowiska.' });
});

test('brak stanowiska: nie znaleziono', async () => {
  await assert.rejects(render({ positions: [] }), /notFound/);
});

test('stanowisko z innej firmy: nie znaleziono', async () => {
  await assert.rejects(render({ positions: [{ id: positionId, company_id: otherCompanyId, status: 'active' }] }), /notFound/);
});

test('otwarty proces, stanowisko aktywne, szkic lub otwarta rekrutacja: uploader, bez alertu', async () => {
  for (const recruitment of ['draft', 'open']) {
    const { html } = await render({ recruitment, position: 'active' });
    assert.equal(count(html, UPLOADER), 1, recruitment);
    assert.ok(!html.includes('role="alert"'), recruitment);
    assert.equal(count(html, ARCHIVED), 0);
  }
});

test('otwarty proces, AI wyłączone: dotychczasowy tekst blokady, bez uploadera', async () => {
  const { html } = await render({ aiEnabled: false, position: 'active' });
  assert.equal(count(html, `<p role="alert">${BLOCKED}</p>`), 1);
  assert.equal(count(html, UPLOADER), 0);
  assert.equal(count(html, ARCHIVED), 0);
});

test('stanowisko zarchiwizowane i AI wyłączone: pokazuje zdanie o archiwum, nie tekst blokady', async () => {
  const { html } = await render({ aiEnabled: false, position: 'archived' });
  assert.equal(count(html, ARCHIVED), 1);
  assert.equal(count(html, BLOCKED), 0);
  assert.equal(count(html, UPLOADER), 0);
});

test('zapytanie o stanowisko filtrowane po company_id i id; zapytanie o rekrutację wybiera position_id', async () => {
  const { client } = await render({ position: 'active' });
  const recruitmentQuery = client.queries.find(q => q.table === 'recruitments');
  assert.ok(recruitmentQuery.select.split(',').includes('position_id'));
  const positionQuery = client.queries.find(q => q.table === 'positions');
  assert.equal(positionQuery.select, 'id,status');
  assert.deepEqual(positionQuery.filters, [['company_id', companyId], ['id', positionId]]);
});
