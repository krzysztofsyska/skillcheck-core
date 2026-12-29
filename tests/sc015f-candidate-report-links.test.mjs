// ROADMAP R2 SC-015f (issue #740): link „Raport kandydata” na liście kandydatów w rekrutacji
// (strona rekrutacji) i na karcie kandydata (przy każdej rekrutacji, dla każdej roli i każdego statusu).
// Obie strony renderowane naprawdę; dostęp do firmy, nawigacja i sekcje formularzy są atrapami.
// Atrapa klienta honoruje filtry eq/in na wierszach fikcyjnych, więc zły identyfikator zgłoszenia
// zostałby wychwycony. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as withdrawal from '../lib/application-withdrawal.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as shortlistTestStates from '../lib/shortlist-test-states.ts';
import * as recruitmentStatus from '../lib/recruitment-status.ts';

const id = digit => `${digit.repeat(8)}-1111-4222-8333-444444444444`;
const ids = {
  company: id('a'),
  recruitmentA: id('b'),
  recruitmentB: id('c'),
  positionA: id('d'),
  positionB: id('e'),
  stage: id('7'),
  owner: id('9'),
  user: id('f'),
  anna: id('1'),
  jan: id('2'),
  ewa: id('8'),
  piotr: id('6'),
  appAnnaA: id('3'),
  appJanA: id('4'),
  appAnnaB: id('5'),
  appEwaB: id('6'),
};
const RECRUITMENT_PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx';
const CANDIDATE_PAGE = 'app/dashboard/[companyId]/candidates/[candidateId]/page.tsx';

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

// Dane fikcyjne. Kandydaci są w innej kolejności niż zgłoszenia; Anna ma zgłoszenie także w rekrutacji B;
// Ewa jest tylko w rekrutacji B; Piotr nie ma żadnego zgłoszenia.
function fixtures(annaAStatus = 'in_progress', annaBStatus = 'new') {
  return {
    recruitments: [
      { id: ids.recruitmentA, company_id: ids.company, name: 'Analityk danych', status: 'open', position_id: ids.positionA, created_at: '2027-01-02' },
      { id: ids.recruitmentB, company_id: ids.company, name: 'Księgowy', status: 'open', position_id: ids.positionB, created_at: '2027-01-01' },
    ],
    candidates: [
      { id: ids.anna, company_id: ids.company, first_name: 'Anna', last_name: 'Nowak', email: null, phone: null },
      { id: ids.jan, company_id: ids.company, first_name: 'Jan', last_name: 'Kowalski', email: null, phone: null },
      { id: ids.ewa, company_id: ids.company, first_name: 'Ewa', last_name: 'Zielińska', email: null, phone: null },
      { id: ids.piotr, company_id: ids.company, first_name: 'Piotr', last_name: 'Zieliński', email: null, phone: null },
    ],
    applications: [
      { id: ids.appJanA, company_id: ids.company, recruitment_id: ids.recruitmentA, candidate_id: ids.jan, status: 'new' },
      { id: ids.appAnnaA, company_id: ids.company, recruitment_id: ids.recruitmentA, candidate_id: ids.anna, status: annaAStatus },
      { id: ids.appAnnaB, company_id: ids.company, recruitment_id: ids.recruitmentB, candidate_id: ids.anna, status: annaBStatus },
      { id: ids.appEwaB, company_id: ids.company, recruitment_id: ids.recruitmentB, candidate_id: ids.ewa, status: 'new' },
    ],
    assessment_stages: [
      { id: ids.stage, company_id: ids.company, recruitment_id: ids.recruitmentA, sequence: 1, name: 'Rozmowa', description: null },
    ],
  };
}

// Atrapa klienta: filtry eq i in działają naprawdę na wierszach fikcyjnych.
function fakeClient(tables) {
  return {
    from(name) {
      let rows = [...(tables[name] ?? [])];
      const orders = [];
      const query = {
        select() { return query; },
        order(column, options) {
          orders.push([column, options?.ascending === false ? -1 : 1]);
          rows.sort((a, b) => {
            for (const [key, sign] of orders) if (a[key] !== b[key]) return a[key] < b[key] ? -sign : sign;
            return 0;
          });
          return query;
        },
        limit(n) { rows = rows.slice(0, n); return query; },
        range(from, to) { rows = rows.slice(from, to + 1); return query; },
        gt(column, value) { rows = rows.filter(row => row[column] > value); return query; },
        is(column, value) { rows = rows.filter(row => (row[column] ?? null) === value); return query; },
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); },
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

async function renderCandidate({ canEdit = true, candidateId = ids.anna, tables = fixtures() } = {}) {
  const mod = load(CANDIDATE_PAGE, {
    ...linkMocks,
    '../../../../../lib/company-access': { companyAccess: async () => access(fakeClient(tables), canEdit) },
    '../../../../../lib/application-withdrawal': withdrawal,
    '../../../../../lib/screening-closed': screeningClosed,
    '../../../../../lib/recruitment-status': recruitmentStatus,
    '../forms': { CandidateDetailsForm: () => null, AssignmentForm: () => null },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId: ids.company, candidateId }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

// Wiersze listy (<li>) z sekcji, w której pojawiają się linki: pary [tekst, adres].
function listItems(html, heading) {
  const start = html.indexOf(heading);
  assert.ok(start >= 0, `brak sekcji: ${heading}`);
  const section = html.slice(start, html.indexOf('</ul>', start));
  return (section.match(/<li>.*?<\/li>/g) ?? []).map(li =>
    [...li.matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map(m => [m[2], m[1]]));
}

const base = `/dashboard/${ids.company}`;
const reportHref = (recruitment, application) => `${base}/recruitments/${recruitment}/applications/${application}/report`;

test('lista kandydatów w rekrutacji: każdy wiersz ma raport własnego zgłoszenia w tej rekrutacji', async () => {
  const html = await renderRecruitment();
  const items = listItems(html, '<h2 id="candidates">');
  assert.equal(items.length, 2, 'Anna i Jan; Ewa z innej rekrutacji i Piotr bez zgłoszenia są pominięci');
  const [anna, jan] = items;
  assert.deepEqual(anna, [
    ['Anna Nowak', `${base}/candidates/${ids.anna}`],
    ['Preselekcja AI', `${base}/recruitments/${ids.recruitmentA}/applications/${ids.appAnnaA}/screening`],
    ['Pytania na rozmowę', `${base}/recruitments/${ids.recruitmentA}/applications/${ids.appAnnaA}/interview`],
    ['Etapy oceny', `${base}/recruitments/${ids.recruitmentA}/applications/${ids.appAnnaA}/assessments`],
    ['Raport kandydata', reportHref(ids.recruitmentA, ids.appAnnaA)],
  ], 'Anna: cztery dotychczasowe linki bez zmian i raport zgłoszenia z tej rekrutacji');
  assert.deepEqual(jan, [
    ['Jan Kowalski', `${base}/candidates/${ids.jan}`],
    ['Preselekcja AI', `${base}/recruitments/${ids.recruitmentA}/applications/${ids.appJanA}/screening`],
    ['Pytania na rozmowę', `${base}/recruitments/${ids.recruitmentA}/applications/${ids.appJanA}/interview`],
    ['Etapy oceny', `${base}/recruitments/${ids.recruitmentA}/applications/${ids.appJanA}/assessments`],
    ['Raport kandydata', reportHref(ids.recruitmentA, ids.appJanA)],
  ], 'Jan: raport jego zgłoszenia, nie zgłoszenia Anny');
  assert.ok(!html.includes(reportHref(ids.recruitmentB, ids.appAnnaB)), 'brak raportu zgłoszenia z rekrutacji B');
});

test('karta kandydata z dwiema rekrutacjami: każdy wiersz prowadzi do właściwej pary rekrutacja + zgłoszenie', async () => {
  const html = await renderCandidate();
  const items = listItems(html, '<h2>Rekrutacje kandydata</h2>');
  assert.equal(items.length, 2);
  assert.deepEqual(items.find(li => li[0][0] === 'Analityk danych'), [
    ['Analityk danych', `${base}/recruitments/${ids.recruitmentA}`],
    ['Raport kandydata', reportHref(ids.recruitmentA, ids.appAnnaA)],
    ['Kandydat się wycofał', `${base}/candidates/${ids.anna}/withdrawal/${ids.appAnnaA}`],
  ]);
  assert.deepEqual(items.find(li => li[0][0] === 'Księgowy'), [
    ['Księgowy', `${base}/recruitments/${ids.recruitmentB}`],
    ['Raport kandydata', reportHref(ids.recruitmentB, ids.appAnnaB)],
    ['Kandydat się wycofał', `${base}/candidates/${ids.anna}/withdrawal/${ids.appAnnaB}`],
  ]);
});

test('widz (canEdit false) widzi raport na obu ekranach; na karcie nie ma „Kandydat się wycofał”', async () => {
  const list = await renderRecruitment({ canEdit: false });
  assert.ok(list.includes(`href="${reportHref(ids.recruitmentA, ids.appAnnaA)}">Raport kandydata`));
  assert.ok(list.includes(`href="${reportHref(ids.recruitmentA, ids.appJanA)}">Raport kandydata`));

  const card = await renderCandidate({ canEdit: false });
  assert.ok(card.includes(`href="${reportHref(ids.recruitmentA, ids.appAnnaA)}">Raport kandydata`));
  assert.ok(card.includes(`href="${reportHref(ids.recruitmentB, ids.appAnnaB)}">Raport kandydata`));
  assert.ok(!card.includes('Kandydat się wycofał'), 'wycofanie tylko dla canEdit');
});

test('edytujący (canEdit true) przy otwartym statusie widzi raport i „Kandydat się wycofał”', async () => {
  const card = await renderCandidate({ canEdit: true });
  assert.ok(card.includes(`href="${reportHref(ids.recruitmentB, ids.appAnnaB)}">Raport kandydata`));
  assert.ok(card.includes('Kandydat się wycofał'), 'status „new” jest otwarty, więc link wycofania jest');
});

test('raport na karcie jest przy każdym statusie i dla każdej roli', async () => {
  for (const status of ['new', 'in_progress', 'rejected', 'withdrawn', 'hired']) {
    for (const canEdit of [true, false]) {
      const card = await renderCandidate({ canEdit, tables: fixtures(status, status) });
      const items = listItems(card, '<h2>Rekrutacje kandydata</h2>');
      assert.equal(items.length, 2, `status ${status}, canEdit ${canEdit}`);
      for (const li of items) {
        assert.equal(li.filter(([text]) => text === 'Raport kandydata').length, 1, `status ${status}, canEdit ${canEdit}`);
      }
    }
  }
});

test('kandydat bez rekrutacji: brak linku raportu na karcie', async () => {
  const card = await renderCandidate({ candidateId: ids.piotr });
  assert.ok(card.includes('Kandydat nie jest jeszcze przypisany do rekrutacji.'));
  assert.ok(!card.includes('Raport kandydata'));
});
