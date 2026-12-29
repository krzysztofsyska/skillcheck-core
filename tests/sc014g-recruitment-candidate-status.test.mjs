// ROADMAP R1 SC-014g (issue #741): status zgłoszenia przy każdym kandydacie na liście kandydatów
// w rekrutacji (np. „— Wycofany”), bez otwierania karty kandydata.
// Strona rekrutacji renderowana naprawdę; dostęp do firmy, nawigacja i sekcje formularzy są atrapami.
// Atrapa klienta honoruje filtry eq/in oraz listę kolumn w select: zapytanie o zgłoszenia zwraca
// tylko wybrane kolumny, więc bez `status` w zapytaniu etykieta się nie pojawi. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as withdrawal from '../lib/application-withdrawal.ts';
import * as recruitmentStatus from '../lib/recruitment-status.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as shortlistTestStates from '../lib/shortlist-test-states.ts';

const id = digit => `${digit.repeat(8)}-1111-4222-8333-444444444444`;
const ids = {
  company: id('a'),
  recruitmentA: id('b'),
  recruitmentB: id('c'),
  positionA: id('d'),
  positionB: id('e'),
  owner: id('9'),
  user: id('f'),
  anna: id('1'),
  jan: id('2'),
  ewa: id('8'),
  piotr: id('6'),
  kasia: id('7'),
  appAnnaA: id('3'),
  appJanA: id('4'),
  appAnnaB: id('5'),
  appEwaB: id('6'),
  appKasiaA: id('0'),
};
const RECRUITMENT_PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx';
const STATUS_LABELS = withdrawal.applicationStatuses;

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

// Dane fikcyjne. Kandydaci są w innej kolejności niż zgłoszenia. Anna ma zgłoszenie także w rekrutacji B.
// Ewa jest tylko w rekrutacji B, Piotr nie ma zgłoszenia, Kasia ma zgłoszenie w rekrutacji A.
function fixtures({ annaA = 'in_progress', annaB = 'withdrawn', jan = 'new', kasia = 'hired' } = {}) {
  return {
    recruitments: [
      { id: ids.recruitmentA, company_id: ids.company, name: 'Analityk danych', position_id: ids.positionA, created_at: '2027-01-02' },
      { id: ids.recruitmentB, company_id: ids.company, name: 'Księgowy', position_id: ids.positionB, created_at: '2027-01-01' },
    ],
    candidates: [
      { id: ids.anna, company_id: ids.company, first_name: 'Anna', last_name: 'Nowak' },
      { id: ids.jan, company_id: ids.company, first_name: 'Jan', last_name: 'Kowalski' },
      { id: ids.ewa, company_id: ids.company, first_name: 'Ewa', last_name: 'Zielińska' },
      { id: ids.piotr, company_id: ids.company, first_name: 'Piotr', last_name: 'Zieliński' },
      { id: ids.kasia, company_id: ids.company, first_name: 'Kasia', last_name: 'Wójcik' },
    ],
    applications: [
      { id: ids.appJanA, company_id: ids.company, recruitment_id: ids.recruitmentA, candidate_id: ids.jan, status: jan },
      { id: ids.appAnnaA, company_id: ids.company, recruitment_id: ids.recruitmentA, candidate_id: ids.anna, status: annaA },
      { id: ids.appAnnaB, company_id: ids.company, recruitment_id: ids.recruitmentB, candidate_id: ids.anna, status: annaB },
      { id: ids.appEwaB, company_id: ids.company, recruitment_id: ids.recruitmentB, candidate_id: ids.ewa, status: 'new' },
      { id: ids.appKasiaA, company_id: ids.company, recruitment_id: ids.recruitmentA, candidate_id: ids.kasia, status: kasia },
    ],
    assessment_stages: [],
  };
}

// Atrapa klienta: filtry eq i in działają na wierszach fikcyjnych, a select zwraca tylko wymienione kolumny.
function fakeClient(tables) {
  return {
    from(name) {
      let rows = [...(tables[name] ?? [])];
      let columns = null;
      const project = list => (columns === null
        ? list.map(row => ({ ...row }))
        : list.map(row => Object.fromEntries(columns.filter(c => c in row).map(c => [c, row[c]]))));
      const query = {
        select(list) {
          columns = list && list !== '*' ? list.split(',').map(c => c.trim()) : null;
          return query;
        },
        order(column, options) {
          const sign = options?.ascending === false ? -1 : 1;
          rows.sort((a, b) => (a[column] === b[column] ? 0 : a[column] < b[column] ? -sign : sign));
          return query;
        },
        limit(n) { rows = rows.slice(0, n); return query; },
        gt(column, value) { rows = rows.filter(row => row[column] > value); return query; },
        is(column, value) { rows = rows.filter(row => (row[column] ?? null) === value); return query; },
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
        maybeSingle: async () => ({ data: project(rows)[0] ?? null, error: null }),
        then(resolve, reject) { return Promise.resolve({ data: project(rows), error: null }).then(resolve, reject); },
      };
      return query;
    },
    async rpc(name) {
      if (name === 'get_preselection_groups') return { data: [], error: null };
      throw new Error('unexpected rpc ' + name);
    },
  };
}

const access = (client, canEdit) => ({ client, canEdit, company: { id: ids.company, owner_id: ids.owner }, user: { id: ids.user } });
const linkMocks = {
  'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
  'next/navigation': { notFound() { throw new Error('notFound'); } },
};

async function renderRecruitment({ canEdit = true, tables = fixtures() } = {}) {
  const mod = load(RECRUITMENT_PAGE, {
    ...linkMocks,
    '../../../../../lib/company-access': { companyAccess: async () => access(fakeClient(tables), canEdit) },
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
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitmentA }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

// Wiersze listy kandydatów: [tekst, adres] linków oraz tekst po linku z nazwiskiem (status).
function candidateRows(html) {
  const start = html.indexOf('<h2 id="candidates">');
  assert.ok(start >= 0, 'brak sekcji kandydatów');
  const section = html.slice(start, html.indexOf('</ul>', start));
  return (section.match(/<li>.*?<\/li>/g) ?? []).map(li => {
    const links = [...li.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(m => [m[2], m[1]]);
    const name = links[0][0];
    const after = li.slice(li.indexOf(`>${name}</a>`) + `>${name}</a>`.length);
    const between = after.slice(0, after.indexOf('<a ')).replace(/<[^>]*>/g, '').replace(/ · $/, '');
    return { name, links, between };
  });
}

const base = `/dashboard/${ids.company}`;
const candidateLinks = (candidateId, application) => [
  ['Preselekcja AI', `${base}/recruitments/${ids.recruitmentA}/applications/${application}/screening`],
  ['Pytania na rozmowę', `${base}/recruitments/${ids.recruitmentA}/applications/${application}/interview`],
  ['Etapy oceny', `${base}/recruitments/${ids.recruitmentA}/applications/${application}/assessments`],
  ['Raport kandydata', `${base}/recruitments/${ids.recruitmentA}/applications/${application}/report`],
];

test('każdy status z applicationStatuses jest widoczny przy kandydacie na liście', async () => {
  for (const [key, label] of Object.entries(STATUS_LABELS)) {
    const html = await renderRecruitment({ tables: fixtures({ annaA: key }) });
    const anna = candidateRows(html).find(row => row.name === 'Anna Nowak');
    assert.ok(anna, `Anna na liście (status ${key})`);
    assert.equal(anna.between, ` — ${label}`, `status ${key} pokazany jako „${label}”`);
  }
});

test('wycofany kandydat ma „— Wycofany” obok nazwiska, bez otwierania karty', async () => {
  const html = await renderRecruitment({ tables: fixtures({ annaA: 'withdrawn' }) });
  const anna = candidateRows(html).find(row => row.name === 'Anna Nowak');
  assert.equal(anna.between, ' — Wycofany');
});

test('status jest przy właściwej osobie, gdy zgłoszenia i kandydaci są w innej kolejności', async () => {
  // Kandydaci: Anna, Jan, Ewa, Piotr, Kasia. Zgłoszenia w rekrutacji A: Jan, Anna, Kasia.
  // Lista idzie w kolejności id zgłoszenia (SC-005p): Kasia, Anna, Jan.
  const html = await renderRecruitment({ tables: fixtures({ annaA: 'rejected', jan: 'hired', kasia: 'withdrawn' }) });
  const rows = candidateRows(html);
  assert.deepEqual(rows.map(row => [row.name, row.between]), [
    ['Kasia Wójcik', ' — Wycofany'],
    ['Anna Nowak', ' — Odrzucony'],
    ['Jan Kowalski', ' — Zatrudniony'],
  ]);
});

test('status z innej rekrutacji tej samej osoby nie jest pokazywany', async () => {
  // Anna: w rekrutacji A „W trakcie”, w rekrutacji B „Wycofany”. Lista rekrutacji A pokazuje tylko A.
  const html = await renderRecruitment({ tables: fixtures({ annaA: 'in_progress', annaB: 'withdrawn' }) });
  const anna = candidateRows(html).find(row => row.name === 'Anna Nowak');
  assert.equal(anna.between, ' — W trakcie');
  assert.ok(!html.includes('Wycofany'), 'Wycofany z rekrutacji B nie trafia na listę rekrutacji A');
});

test('widz (canEdit false) widzi te same statusy', async () => {
  const tables = fixtures({ annaA: 'withdrawn', jan: 'new', kasia: 'hired' });
  const editor = candidateRows(await renderRecruitment({ canEdit: true, tables }));
  const viewer = candidateRows(await renderRecruitment({ canEdit: false, tables }));
  assert.deepEqual(viewer.map(row => [row.name, row.between]), editor.map(row => [row.name, row.between]));
  assert.deepEqual(viewer.map(row => [row.name, row.between]), [
    ['Kasia Wójcik', ' — Zatrudniony'],
    ['Anna Nowak', ' — Wycofany'],
    ['Jan Kowalski', ' — Nowy'],
  ]);
});

test('kolejność osób według id zgłoszenia i wszystkie linki listy', async () => {
  const rows = candidateRows(await renderRecruitment({ tables: fixtures({ annaA: 'withdrawn' }) }));
  assert.equal(rows.length, 3, 'Anna, Jan i Kasia; Ewa z innej rekrutacji i Piotr bez zgłoszenia są pominięci');
  assert.deepEqual(rows.map(row => row.links[0]), [
    ['Kasia Wójcik', `${base}/candidates/${ids.kasia}`],
    ['Anna Nowak', `${base}/candidates/${ids.anna}`],
    ['Jan Kowalski', `${base}/candidates/${ids.jan}`],
  ]);
  assert.deepEqual(rows.map(row => row.links.slice(1)), [
    candidateLinks(ids.kasia, ids.appKasiaA),
    candidateLinks(ids.anna, ids.appAnnaA),
    candidateLinks(ids.jan, ids.appJanA),
  ]);
});
