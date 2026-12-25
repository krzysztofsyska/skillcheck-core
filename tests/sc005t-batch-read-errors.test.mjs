// SC-005t (issue #808): ekran paczki CV przy nieudanym odczycie rekrutacji albo postępu mówi, że nie udało się
// go wczytać, i daje ponowienie, zamiast udawać, że strony nie ma. „Nie znaleziono” zostaje tylko tam, gdzie
// paczki albo rekrutacji naprawdę nie ma pod tym adresem.
// Strona, komponent postępu, lib/company-access.ts (role) i lib/cv-bulk działają naprawdę; atrapami są klient
// bazy, nawigacja (notFound rzuca) i akcja odświeżania. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as cvBulk from '../lib/cv-bulk.ts';
import * as cvBulkPoll from '../lib/cv-bulk-poll.ts';
import * as currency from '../lib/preselection-currency.ts';

const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/[batchId]/';
const LIB = '../../../../../../../lib/';
const companyId = '90000000-0000-4000-8000-0000000000c1';
const otherCompanyId = '90000000-0000-4000-8000-0000000000c2';
const recruitmentId = '90000000-0000-4000-8000-0000000000a1';
const otherRecruitmentId = '90000000-0000-4000-8000-0000000000a2';
const foreignRecruitmentId = '90000000-0000-4000-8000-0000000000a3';
const positionId = '90000000-0000-4000-8000-0000000000d1';
const ownerId = '90000000-0000-4000-8000-0000000000e1';
const memberId = '90000000-0000-4000-8000-0000000000e2';
const batchId = '90000000-0000-4000-8000-0000000000b1';
const otherBatchId = '90000000-0000-4000-8000-0000000000b2';
const roles = ['owner', 'recruiter', 'viewer'];
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';

const back = `/dashboard/${companyId}/recruitments/${recruitmentId}`;
const failedPage = (batch = batchId, recruitment = recruitmentId) => {
  const rec = `/dashboard/${companyId}/recruitments/${recruitment}`;
  return `<main class="workspace"><section><a href="${rec}">← Rekrutacja</a><h1>Paczka CV</h1>`
    + `<p role="alert">Nie udało się wczytać postępu paczki. <a href="${rec}/bulk/${batch}">Spróbuj ponownie</a></p></section></main>`;
};

const statusOf = (id = batchId, recruitment = recruitmentId) => ({
  batch: { id, recruitment_id: recruitment, status: 'completed', declared_files: 1, reserved_slots: 1, completed_at: '2026-11-01T10:00:00+00:00' },
  items: [{ id: '90000000-0000-4000-8000-0000000000f1', position: 1, file_name: 'syntetyczne.pdf', phase: 'done', error_reason: null,
    ocr_used: false, application_id: null, candidate_name: null, has_phone: null, group_key: null, raw_score: null,
    duplicate_of_application: null }],
});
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
};
const progress = load(DIR + 'progress.tsx', {
  'next/link': link, [LIB + 'cv-bulk']: cvBulk, [LIB + 'cv-bulk-poll']: cvBulkPoll, '../actions': { bulkProgress: async () => null },
});
const html = element => renderToStaticMarkup(element).replace(/<!-- -->/g, '');

/** status: odpowiedź rpc; recruitmentError: błąd odczytu rekrutacji zamiast wiersza. */
async function render({ role = 'owner', recruitment = recruitmentId, batch = batchId, recruitmentError = null,
  status = { data: statusOf(), error: null } } = {}) {
  const rows = {
    companies: [{ id: companyId, owner_id: ownerId }],
    company_members: role === 'owner' ? [] : [{ company_id: companyId, user_id: memberId, role }],
    recruitments: [recruitmentId, otherRecruitmentId].map(id => ({ id, company_id: companyId, position_id: positionId, status: 'open' }))
      .concat({ id: foreignRecruitmentId, company_id: otherCompanyId, position_id: positionId, status: 'open' }),
  };
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: role === 'owner' ? ownerId : memberId } } }) },
    from(table) {
      const filters = [];
      const query = {
        select: () => query,
        eq: (column, value) => { filters.push([column, value]); return query; },
        maybeSingle: async () => table === 'recruitments' && recruitmentError ? recruitmentError
          : { data: rows[table].find(row => filters.every(([c, v]) => row[c] === v)) ?? null, error: null },
      };
      return query;
    },
    async rpc(name, args) {
      calls.push([name, args]);
      if (name === 'cv_bulk_batch_status') return status;
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const page = load(DIR + 'page.tsx', {
    'next/link': link, 'next/navigation': navigation,
    [LIB + 'company-access']: access,
    [LIB + 'cv-bulk']: cvBulk,
    [LIB + 'preselection-currency']: currency,
    './progress': progress,
  });
  const element = await page.default({ params: Promise.resolve({ companyId, recruitmentId: recruitment, batchId: batch }) });
  return { html: html(element), calls };
}

const notFound = (options, label) => assert.rejects(render(options), { message: 'notFound' }, label);

test('udany odczyt: ekran jak dotąd, z linkiem do kolejnej paczki i postępem, bez alertu', async () => {
  const expectedProgress = html(React.createElement(progress.BatchProgress, {
    companyId, recruitmentId, batchId, initial: statusOf(), billingHref: `/dashboard/${companyId}/billing`,
  }));
  for (const role of roles) {
    const { html: page, calls } = await render({ role });
    assert.equal(page, `<main class="workspace"><section><a href="${back}">← Rekrutacja</a> · <a href="${back}/bulk">Wgraj kolejną paczkę</a>`
      + `<h1>Paczka CV</h1>${expectedProgress}</section></main>`, role);
    assert.ok(page.includes('syntetyczne.pdf'), role);
    assert.deepEqual(calls, [['cv_bulk_batch_status', { target_batch: batchId }]], role);
  }
});

test('nie znaleziono: PT404, pusta odpowiedź, paczka innej rekrutacji albo o innym id', async () => {
  for (const role of roles) {
    await notFound({ role, status: failure('PT404') }, `${role} PT404`);
    await notFound({ role, status: { data: null, error: null } }, `${role} pusta odpowiedź`);
    await notFound({ role, status: { data: statusOf(batchId, otherRecruitmentId), error: null } }, `${role} inna rekrutacja`);
    await notFound({ role, status: { data: statusOf(otherBatchId), error: null } }, `${role} inne id`);
  }
});

test('nie znaleziono: rekrutacja innej firmy, nieistniejąca i o błędnym id (22P02); postęp nie jest czytany', async () => {
  for (const role of roles) {
    // Status, który dałby ekran błędu: gdyby strona go czytała, test by nie przeszedł.
    const status = failure('57014');
    await notFound({ role, recruitment: foreignRecruitmentId, status }, `${role} inna firma`);
    await notFound({ role, recruitment: '90000000-0000-4000-8000-0000000000ff', status }, `${role} brak`);
    await notFound({ role, recruitment: 'zly-adres', recruitmentError: failure('22P02'), status }, `${role} 22P02`);
  }
});

test('nie znaleziono: błędny id paczki, także o długości 36 znaków, bez czytania postępu', async () => {
  for (const role of roles) for (const batch of ['zly-adres', `${batchId}0`, '-'.repeat(36), 'a'.repeat(36)])
    await notFound({ role, batch, status: failure('22P02') }, `${role} ${batch}`);
});

test('nieudany odczyt rekrutacji: ekran błędu z ponowieniem, bez odczytu postępu', async () => {
  for (const role of roles) for (const code of FAILURES) {
    const { html: page, calls } = await render({ role, recruitmentError: failure(code) });
    assert.equal(page, failedPage(), `${role} ${code}`);
    assert.deepEqual(calls, [], `${role} ${code}`);
  }
});

test('nieudany odczyt postępu: ekran błędu z ponowieniem, bez surowego błędu', async () => {
  for (const role of roles) for (const code of FAILURES) {
    const { html: page, calls } = await render({ role, status: failure(code) });
    assert.equal(page, failedPage(), `${role} ${code}`);
    assert.ok(!page.includes(RAW), role);
    assert.deepEqual(calls, [['cv_bulk_batch_status', { target_batch: batchId }]], `${role} ${code}`);
  }
});

test('ekran błędu nie zdradza nic o paczce: dla każdego id różni się tylko adresem ponowienia', async () => {
  for (const role of roles) for (const options of [{ status: failure('57014') }, { recruitmentError: failure('') }]) {
    const mine = (await render({ role, ...options })).html;
    const other = (await render({ role, ...options, batch: otherBatchId })).html;
    assert.equal(other, failedPage(otherBatchId), role);
    assert.equal(other.replaceAll(otherBatchId, batchId), mine, role);
  }
});
