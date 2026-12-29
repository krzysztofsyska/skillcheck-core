// SC-005k / issue #776: status rekrutacji na stronie rekrutacji i w panelu firmy.
// Strona rekrutacji i panel firmy renderowane naprawdę; dostęp do firmy, nawigacja i formularze są atrapami.
// Prawdziwe są: lib/recruitment-status.ts (nowy) i lib/screening-closed.ts. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as recruitmentStatus from '../lib/recruitment-status.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as shortlistTestStates from '../lib/shortlist-test-states.ts';
import * as withdrawal from '../lib/application-withdrawal.ts';

const { recruitmentStatuses, recruitmentStatusLabel } = recruitmentStatus;

const id = digit => `${digit.repeat(8)}-1111-4222-8333-444444444444`;
const ids = {
  company: id('a'),
  recruitment: id('b'),
  position: id('d'),
  owner: id('9'),
  user: id('f'),
};
const RECRUITMENT_PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx';
const COMPANY_PAGE = 'app/dashboard/[companyId]/page.tsx';
const base = `/dashboard/${ids.company}`;
const bulkHref = `${base}/recruitments/${ids.recruitment}/bulk`;
const ROLES = [['edytor', true], ['widz', false]];
const CLOSED_SENTENCE = 'Rekrutacja jest wstrzymana lub zamknięta — nie można dodawać CV.';
const USABLE = ['draft', 'open'];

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

// Atrapa klienta: filtry działają na wierszach fikcyjnych, select zwraca wszystkie kolumny.
function fakeClient(tables) {
  return {
    from(name) {
      let rows = [...(tables[name] ?? [])];
      const query = {
        select() { return query; },
        order() { return query; },
        limit() { return query; },
        range(from, to) { rows = rows.slice(from, to + 1); return query; },
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        neq(column, value) { rows = rows.filter(row => row[column] !== value); return query; },
        gt(column, value) { rows = rows.filter(row => row[column] > value); return query; },
        is(column, value) { rows = rows.filter(row => (row[column] ?? null) === value); return query; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then(resolve, reject) { return Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve, reject); },
      };
      return query;
    },
    async rpc(name) {
      if (name === 'get_preselection_groups') return { data: [], error: null };
      throw new Error('unexpected rpc ' + name);
    },
  };
}

const access = (client, canEdit) => ({ client, canEdit, company: { id: ids.company, name: 'Firma próbna', owner_id: ids.owner }, user: { id: ids.user } });
const linkMocks = {
  'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
  'next/navigation': { notFound() { throw new Error('notFound'); } },
};

function recruitmentTables(status) {
  return {
    recruitments: [{ id: ids.recruitment, company_id: ids.company, name: 'Analityk danych', position_id: ids.position, status, created_at: '2027-01-02' }],
    positions: [{ id: ids.position, company_id: ids.company, status: 'active' }],
    applications: [],
    candidates: [],
    assessment_stages: [],
  };
}

async function renderRecruitment({ canEdit = true, status = 'open' } = {}) {
  const mod = load(RECRUITMENT_PAGE, {
    ...linkMocks,
    '../../../../../lib/company-access': { companyAccess: async () => access(fakeClient(recruitmentTables(status)), canEdit) },
    '../../../../../lib/application-withdrawal': withdrawal,
    '../../../../../lib/recruitment-status': recruitmentStatus,
    '../../../../../lib/screening-closed': screeningClosed,
    './assessment-forms': { StageForm: () => null, StageControls: () => null },
    './recruitment-forms': { RecruitmentNameForm: () => null, RecruitmentStatusForm: () => null },
    './bulk/groups': { PreselectionGroups: () => null },
    '../../../../../lib/shortlist-test-states': shortlistTestStates,
    '../../../../../lib/preselection-currency': {
      loadCurrentRanking: async () => new Map(),
      withGroupCurrency: rows => rows,
      withClosedNotice: async (_client, _company, _recruitment, rows) => rows,
    },
    '../../../../../lib/assessment-center-preview': { assessmentCenterPreviewEnabled: () => false },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

async function renderCompany({ canEdit = true, recruitments = [], positions = [] }) {
  const tables = {
    positions: positions.map((p, n) => ({ id: id(String(n + 1)), company_id: ids.company, title: `Stanowisko ${n}`, status: p, created_at: '2027-01-01' })),
    recruitments: recruitments.map((status, n) => ({ id: id(String.fromCharCode(97 + n)), company_id: ids.company, name: `Rekrutacja ${n}`, position_id: null, status, created_at: '2027-01-01' })),
    candidates: [],
    company_profiles: [],
  };
  const mod = load(COMPANY_PAGE, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    '../../../lib/company-access': { companyAccess: async () => access(fakeClient(tables), canEdit) },
    '../../../lib/white-label-flag': { whiteLabelEnabled: () => false },
    '../../../lib/recruitment-status': recruitmentStatus,
    './forms': { ProfileForm: () => null, RecruitmentForm: () => null },
  });
  const element = await mod.default({ params: Promise.resolve({ companyId: ids.company }) });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

// Akapit z linkiem do paczek CV: tekst bez znaczników i adresy linków.
function batchParagraph(html) {
  const match = html.match(/<p>(?:(?!<\/p>)[\s\S])*paczki CV i postęp przetwarzania<\/a><\/p>/);
  assert.ok(match, 'akapit z linkiem do paczek CV');
  return { text: match[0].replace(/<[^>]*>/g, ''), hrefs: [...match[0].matchAll(/href="([^"]*)"/g)].map(m => m[1]) };
}

test('etykieta z biblioteki: znane statusy i null dla nieznanych wartości', () => {
  assert.deepEqual(recruitmentStatuses, { draft: 'Szkic', open: 'Otwarta', paused: 'Wstrzymana', closed: 'Zamknięta' });
  for (const [key, label] of Object.entries(recruitmentStatuses)) assert.equal(recruitmentStatusLabel(key), label);
  for (const unknown of ['active', 'archived', 'Open', '', undefined, null, 1, 'toString', 'constructor', '__proto__', 'hasOwnProperty'])
    assert.equal(recruitmentStatusLabel(unknown), null, `nieznany status ${String(unknown)} bez etykiety`);
});

test('każdy status: etykieta, zdanie o wstrzymaniu i link do wgrywania CV zależnie od roli', async () => {
  for (const [status, label] of Object.entries(recruitmentStatuses)) {
    for (const [role, canEdit] of ROLES) {
      const where = `status ${status}, ${role}`;
      const html = await renderRecruitment({ canEdit, status });
      assert.ok(html.includes(`<p>Status rekrutacji: <strong>${label}</strong></p>`), `etykieta (${where})`);

      const closed = status === 'paused' || status === 'closed';
      assert.equal(html.includes(`<p role="status">${CLOSED_SENTENCE}</p>`), closed, `zdanie o wstrzymaniu (${where})`);
      if (closed) assert.ok(html.indexOf('role="status"') < html.indexOf('paczki CV'), `zdanie przy linkach CV (${where})`);

      const upload = canEdit && USABLE.includes(status);
      assert.equal(html.includes('<strong>Wgraj wiele CV</strong>'), upload, `link „Wgraj wiele CV” (${where})`);

      const batches = batchParagraph(html);
      assert.deepEqual(batches.hrefs, [bulkHref, bulkHref].slice(0, upload ? 2 : 1), `linki paczek (${where})`);
      assert.equal(batches.text, upload ? 'Wgraj wiele CV — paczki CV i postęp przetwarzania' : 'paczki CV i postęp przetwarzania', `bez zbędnego „ — ” (${where})`);
    }
  }
});

test('nieznany status: bez etykiety, zdania i linku wgrywania; link do paczek zostaje', async () => {
  for (const status of ['archived', 'toString', '__proto__', '']) {
    for (const [role, canEdit] of ROLES) {
      const where = `status „${status}”, ${role}`;
      const html = await renderRecruitment({ canEdit, status });
      assert.ok(!html.includes('Status rekrutacji'), `bez etykiety (${where})`);
      assert.ok(!html.includes('role="status"'), `bez zdania (${where})`);
      assert.ok(!html.includes('Wgraj wiele CV'), `bez linku wgrywania (${where})`);
      assert.equal(batchParagraph(html).text, 'paczki CV i postęp przetwarzania', `link do paczek (${where})`);
    }
  }
});

test('panel firmy: etykiety rekrutacji równe tym na stronie rekrutacji; etykiety stanowisk bez zmian', async () => {
  const statuses = Object.keys(recruitmentStatuses);
  const html = await renderCompany({ recruitments: statuses, positions: ['draft', 'active', 'archived'] });
  const badges = [...html.matchAll(/<a href="[^"]*\/recruitments\/[^"]*">[^<]*<\/a><span class="badge">([^<]*)<\/span>/g)].map(m => m[1]);
  assert.deepEqual(badges, statuses.map(status => recruitmentStatuses[status]));
  for (const status of statuses) {
    const page = await renderRecruitment({ status });
    assert.ok(page.includes(`<strong>${recruitmentStatuses[status]}</strong>`), `strona rekrutacji pokazuje „${recruitmentStatuses[status]}”`);
  }
  const positionBadges = [...html.matchAll(/<a href="[^"]*\/positions\/[^"]*">[^<]*<\/a><span class="badge">([^<]*)<\/span>/g)].map(m => m[1]);
  assert.deepEqual(positionBadges, ['Szkic', 'Aktywne', 'Archiwum']);
});

test('panel firmy: nieznany status rekrutacji daje pusty znacznik, bez wartości z prototypu', async () => {
  const html = await renderCompany({ recruitments: ['__proto__', 'toString'] });
  const badges = [...html.matchAll(/<span class="badge">([^<]*)<\/span>/g)].map(m => m[1]);
  assert.deepEqual(badges, ['', '']);
  assert.ok(!html.includes('[object'), 'brak „[object Object]”');
});
