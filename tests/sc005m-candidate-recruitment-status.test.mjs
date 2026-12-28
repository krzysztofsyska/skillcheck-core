// SC-005m (issue #788): lista „Rekrutacje kandydata” na karcie kandydata mówi przy nazwie rekrutacji, że jest
// wstrzymana albo zamknięta (tekst poza linkiem). Dla draft, open, nieznanego statusu i nieodczytanej rekrutacji
// nie pokazuje nic. Strona renderowana naprawdę; atrapy tylko dla sesji (companyAccess), nawigacji, formularza
// i modułów lib, które strona importuje. Dane syntetyczne.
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

const uuid = n => `90000000-0000-4000-8000-0000000000${n}`;
const companyId = uuid('c1');
const candidateId = uuid('e1');
const recruitmentId = uuid('a1');
const otherRecruitmentId = uuid('a2');
const missingRecruitmentId = uuid('a9');
const CANDIDATE_PAGE = 'app/dashboard/[companyId]/candidates/[candidateId]/page.tsx';
const ROLES = [['edytor', true], ['widz', false]];

// Statusy rekrutacji z typów bazy, żeby nowy status nie ominął testu.
const types = readFileSync(new URL('../lib/supabase/database.types.ts', import.meta.url), 'utf8');
const literals = text => text.match(/"(\w+)"/g).map(s => s.slice(1, -1));
const RECRUITMENT_STATUSES = literals(types.match(/position_id: string; name: string; status: ([^;]+);/)[1]);
const APPLICATION_STATUSES = Object.keys(withdrawal.applicationStatuses);
const UNKNOWN_STATUSES = ['toString', 'constructor', 'bogus', 'archived'];

// Oczekiwany dopisek (wpisany ręcznie, nie wyliczany z lib): tylko dla wstrzymanej i zamkniętej.
const NOTE = { paused: ' (rekrutacja wstrzymana)', closed: ' (rekrutacja zamknięta)' };
const link = (name, id) => `<a href="/dashboard/${companyId}/recruitments/${id}">${name}</a>`;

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

// Atrapa klienta: eq filtruje wiersze, select zwraca wymienione kolumny; failTable zwraca błąd dla tabeli.
function fakeClient(tables, { failTable = null } = {}) {
  return {
    from(table) {
      let rows = [...(tables[table] ?? [])];
      const orders = [];
      let columns = null;
      const result = () => (table === failTable
        ? { data: null, error: { message: 'syntetyczny błąd' } }
        : { data: rows.map(row => (columns ? Object.fromEntries(columns.map(c => [c, row[c]])) : row)), error: null });
      const query = {
        select(list) { columns = list === '*' ? null : list.split(',').map(c => c.trim()); return query; },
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
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
        async maybeSingle() { const { data, error } = result(); return { data: data?.[0] ?? null, error }; },
        then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return query;
    },
    async rpc(name) {
      if (name === 'get_preselection_groups') return { data: [], error: null };
      throw new Error('unexpected rpc ' + name);
    },
  };
}

const linkMocks = {
  'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
  'next/navigation': { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } },
};
const toHtml = element => renderToStaticMarkup(element).replace(/<!-- -->/g, '');

// recruitments: lista wierszy rekrutacji; applications: zgłoszenia kandydata.
async function renderCandidate({ canEdit = true, recruitments = [], applications = [], failTable = null } = {}) {
  const tables = {
    candidates: [{ id: candidateId, company_id: companyId, first_name: 'Anna', last_name: 'Nowak', email: null, phone: null }],
    recruitments,
    positions: [],
    applications,
    assessment_stages: [],
  };
  const client = fakeClient(tables, { failTable });
  const access = { client, canEdit, company: { id: companyId, owner_id: 'owner' }, user: { id: 'user' } };
  const mod = load(CANDIDATE_PAGE, {
    ...linkMocks,
    '../../../../../lib/company-access': { companyAccess: async () => access },
    '../../../../../lib/application-withdrawal': withdrawal,
    '../../../../../lib/screening-closed': screeningClosed,
    '../../../../../lib/recruitment-status': recruitmentStatus,
    '../forms': { CandidateDetailsForm: () => null, AssignmentForm: () => null },
  });
  return toHtml(await mod.default({ params: Promise.resolve({ companyId, candidateId }) }));
}

const recruitment = (id, name, status) => ({ id, company_id: companyId, name, status, position_id: uuid('d1') });
const application = (id, recruitmentIdValue, status) => ({ id: uuid(id), company_id: companyId, recruitment_id: recruitmentIdValue, candidate_id: candidateId, status });
// Wiersz listy: link do rekrutacji, dopisek statusu (poza linkiem), myślnik i status zgłoszenia.
const row = (name, id, note, applicationStatus) => `${link(name, id)}${note} — ${withdrawal.applicationStatuses[applicationStatus]}`;

test('status rekrutacji: dopisek tylko przy wstrzymanej i zamkniętej, każdy status zgłoszenia, obie role', async () => {
  for (const status of RECRUITMENT_STATUSES) for (const appStatus of APPLICATION_STATUSES) for (const [role, canEdit] of ROLES) {
    const where = `rekrutacja ${status}, zgłoszenie ${appStatus}, ${role}`;
    const html = await renderCandidate({
      canEdit,
      recruitments: [recruitment(recruitmentId, 'Analityk danych', status)],
      applications: [application('b1', recruitmentId, appStatus)],
    });
    const note = NOTE[status] ?? '';
    assert.ok(html.includes(row('Analityk danych', recruitmentId, note, appStatus)), where);
    assert.equal(html.includes('(rekrutacja'), note !== '', `tylko wstrzymana lub zamknięta (${where})`);
  }
});

test('status rekrutacji: nieznany status (także „toString”) nie dodaje nic', async () => {
  for (const status of UNKNOWN_STATUSES) for (const [role, canEdit] of ROLES) {
    const where = `rekrutacja ${status}, ${role}`;
    const html = await renderCandidate({
      canEdit,
      recruitments: [recruitment(recruitmentId, 'Analityk danych', status)],
      applications: [application('b1', recruitmentId, 'new')],
    });
    assert.ok(html.includes(row('Analityk danych', recruitmentId, '', 'new')), where);
    assert.ok(!html.includes('(rekrutacja'), where);
  }
});

test('brak rekrutacji na liście: nazwa zastępcza „Rekrutacja” i bez dopisku', async () => {
  for (const [role, canEdit] of ROLES) {
    const html = await renderCandidate({
      canEdit,
      recruitments: [recruitment(recruitmentId, 'Analityk danych', 'paused')],
      applications: [application('b1', missingRecruitmentId, 'in_progress')],
    });
    assert.ok(html.includes(row('Rekrutacja', missingRecruitmentId, '', 'in_progress')), role);
    assert.ok(!html.includes('(rekrutacja'), role);
  }
});

test('dwa zgłoszenia w rekrutacjach o różnych statusach: każdy wiersz ma własny dopisek', async () => {
  for (const first of RECRUITMENT_STATUSES) for (const second of RECRUITMENT_STATUSES) for (const [role, canEdit] of ROLES) {
    const where = `${first} / ${second}, ${role}`;
    const html = await renderCandidate({
      canEdit,
      recruitments: [recruitment(recruitmentId, 'Analityk danych', first), recruitment(otherRecruitmentId, 'Księgowy', second)],
      applications: [application('b1', recruitmentId, 'new'), application('b2', otherRecruitmentId, 'hired')],
    });
    assert.ok(html.includes(row('Analityk danych', recruitmentId, NOTE[first] ?? '', 'new')), where);
    assert.ok(html.includes(row('Księgowy', otherRecruitmentId, NOTE[second] ?? '', 'hired')), where);
  }
});

test('nieodczytana lista rekrutacji nie wyświetla karty z dopiskiem (strona kończy się błędem, jak dotąd)', async () => {
  await assert.rejects(renderCandidate({
    recruitments: [recruitment(recruitmentId, 'Analityk danych', 'paused')],
    applications: [application('b1', recruitmentId, 'new')],
    failTable: 'recruitments',
  }), /Nie udało się wczytać rekrutacji/);
});
