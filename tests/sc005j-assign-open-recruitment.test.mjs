// SC-005j (issue #773): formularz „Przypisz do rekrutacji” na karcie kandydata oferuje tylko rekrutacje
// w statusie szkic lub otwarta (allow-list z lib/screening-closed.ts). Lista „Rekrutacje kandydata”
// dalej pokazuje nazwy wszystkich rekrutacji. Akcja assignCandidate odmawia zamkniętej, wstrzymanej
// i nieznanej rekrutacji, zanim wstawi zgłoszenie. Strona i akcja renderowane/wywoływane naprawdę;
// atrapy tylko dla sesji (companyAccess), nawigacji, formularza i next/cache. Dane syntetyczne.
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
import * as writeResult from '../lib/write-result.ts';
import * as recruitmentStatus from '../lib/recruitment-status.ts';

const companyId = '90000000-0000-4000-8000-0000000000c1';
const otherCompanyId = '90000000-0000-4000-8000-0000000000c2';
const candidateId = '90000000-0000-4000-8000-0000000000e1';
const rid = n => `90000000-0000-4000-8000-0000000000${n}`;
const recruitmentId = rid('a1');
const PAGE = 'app/dashboard/[companyId]/candidates/[candidateId]/page.tsx';
const ACTION = 'app/dashboard/[companyId]/candidates/actions.ts';
const root = fileURLToPath(new URL('../', import.meta.url));

// Wszystkie statusy z typu recruitments w lib/supabase/database.types.ts (test sprawdza, że lista jest pełna).
const STATUSES = readFileSync(new URL('../lib/supabase/database.types.ts', import.meta.url), 'utf8')
  .match(/position_id: string; name: string; status: ([^;]+);/)[1].match(/"(\w+)"/g).map(s => s.slice(1, -1));

const NOT_OFFERED = 'Rekrutacje wstrzymane lub zamknięte nie są tu proponowane, bo nie da się w nich prowadzić zgłoszeń.';
const NO_OPEN = 'Nie ma otwartej rekrutacji, do której można przypisać kandydata, bo rekrutacje wstrzymane lub zamknięte nie pozwalają prowadzić zgłoszeń.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const REFUSED = 'Rekrutacja jest wstrzymana lub zamknięta. Kandydat nie został przypisany.';
const NOT_CHOSEN = 'Wybierz kandydata i rekrutację swojej firmy.';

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

const count = (html, text) => html.split(text).length - 1;
const recruitment = (n, name, status) => ({ id: rid(n), company_id: companyId, name, status, position_id: rid('d1'), created_at: '2027-01-01' });
const position = { id: rid('d1'), company_id: companyId, status: 'active' };
const candidate = { id: candidateId, company_id: companyId, first_name: 'Anna', last_name: 'Nowak', email: null, phone: null };

// Atrapa klienta: filtry eq działają na wierszach fikcyjnych; zbiory są awaitowalne jak w Supabase.
function fakeClient(tables, { recruitmentError = false } = {}) {
  return {
    from(table) {
      let rows = [...(tables[table] ?? [])];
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
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then(resolve, reject) {
          const error = table === 'recruitments' && recruitmentError ? { message: 'syntetyczny błąd' } : null;
          return Promise.resolve({ data: error ? null : rows, error }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

async function render({ canEdit = true, recruitments = [], applications = [], recruitmentError = false } = {}) {
  const forms = [];
  const client = fakeClient({ candidates: [candidate], applications, recruitments, positions: [position] }, { recruitmentError });
  const mod = load(PAGE, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    '../../../../../lib/company-access': { companyAccess: async () => ({ client, canEdit, company: { id: companyId, owner_id: 'owner' }, user: { id: 'user' } }) },
    '../../../../../lib/application-withdrawal': withdrawal,
    '../../../../../lib/screening-closed': screeningClosed,
    '../../../../../lib/recruitment-status': recruitmentStatus,
    '../forms': { CandidateDetailsForm: () => null, AssignmentForm: props => { forms.push(props); return createElement('i', { 'data-marker': 'assignment' }); } },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId, candidateId }),
    searchParams: Promise.resolve({}),
  });
  return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), forms };
}

test('każdy status z typów bazy: tylko draft i open są proponowane w formularzu', async () => {
  assert.equal(STATUSES.length, 4, `statusy z typów: ${STATUSES.join(', ')}`);
  for (const status of STATUSES) {
    const offered = ['draft', 'open'].includes(status);
    const { html, forms } = await render({ recruitments: [recruitment(1, 'Rekrutacja testowa', status)] });
    assert.equal(forms.length, offered ? 1 : 0, `${status}: formularz`);
    if (offered) assert.deepEqual(forms[0].recruitments.map(r => r.id), [rid(1)], `${status}: opcja`);
    assert.equal(count(html, NO_OPEN), offered ? 0 : 1, `${status}: zdanie o braku otwartej rekrutacji`);
    assert.equal(count(html, NOT_OFFERED), 0, `${status}: bez zdania o wstrzymanych`);
  }
});

test('lista z mieszanymi statusami: formularz tylko z draft i open, jedno zdanie o wstrzymanych i zamkniętych', async () => {
  const { html, forms } = await render({ recruitments: [
    recruitment(1, 'Szkic', 'draft'), recruitment(2, 'Otwarta', 'open'),
    recruitment(3, 'Wstrzymana', 'paused'), recruitment(4, 'Zamknięta', 'closed'),
  ] });
  assert.equal(forms.length, 1);
  assert.deepEqual(forms[0].recruitments.map(r => r.id), [rid(1), rid(2)]);
  assert.equal(count(html, NOT_OFFERED), 1);
  assert.equal(count(html, NO_OPEN), 0);
});

test('tylko wstrzymane i zamknięte: bez formularza, jedno zdanie, że nie ma otwartej rekrutacji', async () => {
  const { html, forms } = await render({ recruitments: [recruitment(3, 'Wstrzymana', 'paused'), recruitment(4, 'Zamknięta', 'closed')] });
  assert.equal(forms.length, 0);
  assert.equal(count(html, NO_OPEN), 1);
  assert.equal(count(html, NOT_OFFERED), 0);
});

test('brak rekrutacji: bez formularza i bez zdań, jak dotąd', async () => {
  const { html, forms } = await render({ recruitments: [] });
  assert.equal(forms.length, 0);
  assert.equal(count(html, NO_OPEN) + count(html, NOT_OFFERED), 0);
  assert.ok(html.includes('Kandydat nie jest jeszcze przypisany do rekrutacji.'));
});

test('nieznany lub brakujący status nigdy nie jest proponowany', async () => {
  const only = await render({ recruitments: [recruitment(5, 'Archiwum', 'archived'), recruitment(6, 'Bez statusu', null), recruitment(7, 'Bez pola', undefined)] });
  assert.equal(only.forms.length, 0);
  assert.equal(count(only.html, NO_OPEN), 1);

  const mixed = await render({ recruitments: [recruitment(5, 'Archiwum', 'archived'), recruitment(2, 'Otwarta', 'open')] });
  assert.equal(mixed.forms.length, 1);
  assert.deepEqual(mixed.forms[0].recruitments.map(r => r.id), [rid(2)]);
  assert.equal(count(mixed.html, NOT_OFFERED), 0);
});

test('widok tylko do odczytu: bez formularza i bez zdań przy mieszanych i zamkniętych rekrutacjach', async () => {
  for (const recruitments of [
    [recruitment(1, 'Szkic', 'draft'), recruitment(3, 'Wstrzymana', 'paused')],
    [recruitment(4, 'Zamknięta', 'closed')],
  ]) {
    const { html, forms } = await render({ canEdit: false, recruitments });
    assert.equal(forms.length, 0);
    assert.equal(count(html, NOT_OFFERED) + count(html, NO_OPEN) + count(html, READ_ONLY), 0);
  }
});

test('zamknięta rekrutacja nadal ma nazwę w „Rekrutacje kandydata”, a formularz jej nie oferuje', async () => {
  const { html, forms } = await render({
    recruitments: [recruitment(2, 'Otwarta', 'open'), recruitment(4, 'Zamknięta', 'closed')],
    applications: [{ id: rid('b4'), company_id: companyId, recruitment_id: rid(4), candidate_id: candidateId, status: 'new' }],
  });
  assert.ok(html.includes(`<a href="/dashboard/${companyId}/recruitments/${rid(4)}">Zamknięta</a>`));
  assert.deepEqual(forms[0].recruitments.map(r => r.id), [rid(2)]);
});

test('błąd odczytu rekrutacji: nadal odrzuca z komunikatem', async () => {
  await assert.rejects(render({ recruitmentError: true }), { message: 'Nie udało się wczytać rekrutacji.' });
});

// Akcja: atrapa sesji i klienta, który zapisuje wywołania select i insert.
function actionHarness({ canEdit = true, recruitments = [], recruitmentError = false } = {}) {
  const selects = [];
  const inserts = [];
  const rows = { candidates: [{ id: candidateId, company_id: companyId }], recruitments, positions: [position] };
  const client = {
    from(table) {
      const filters = [];
      const query = {
        select(columns) { if (table === 'recruitments') selects.push(columns); return query; },
        eq(column, value) { filters.push([column, value]); return query; },
        async maybeSingle() {
          if (table === 'recruitments' && recruitmentError) return { data: null, error: { message: 'syntetyczny błąd' } };
          const row = (rows[table] ?? []).find(r => filters.every(([column, value]) => r[column] === value)) ?? null;
          return { data: row, error: null };
        },
        async insert(row) { inserts.push({ table, row }); return { error: null }; },
      };
      return query;
    },
  };
  return { client, canEdit, selects, inserts };
}

async function assign(harness, recruitment = recruitmentId) {
  const mod = load(ACTION, {
    'next/cache': { revalidatePath() {} },
    'next/navigation': { redirect() { throw new Error('redirect'); } },
    '../../../../lib/action-access': load('lib/action-access.ts', {}),
    '../../../../lib/company-access': { companyAccess: async () => ({ client: harness.client, canEdit: harness.canEdit }) },
    '../../../../lib/candidate-fields': { parseCandidate() { throw new Error('unused'); } },
    '../../../../lib/screening-closed': screeningClosed,
    '../../../../lib/write-result': writeResult,
  });
  const form = new FormData();
  form.set('recruitment_id', recruitment);
  return mod.assignCandidate(companyId, candidateId, {}, form);
}

const row = (status, company = companyId) => ({ id: recruitmentId, company_id: company, status, position_id: position.id });

test('akcja: podrobiony identyfikator rekrutacji wstrzymanej lub zamkniętej jest odrzucany bez wstawienia', async () => {
  for (const status of ['paused', 'closed']) {
    const harness = actionHarness({ recruitments: [row(status)] });
    assert.deepEqual(await assign(harness), { error: REFUSED }, status);
    assert.deepEqual(harness.inserts, [], `${status}: bez insert`);
  }
});

test('akcja: rekrutacja szkic lub otwarta wstawia zgłoszenie; zapytanie czyta status', async () => {
  for (const status of ['draft', 'open']) {
    const harness = actionHarness({ recruitments: [row(status)] });
    assert.deepEqual(await assign(harness), { saved: true }, status);
    assert.deepEqual(harness.inserts, [{ table: 'applications', row: { company_id: companyId, candidate_id: candidateId, recruitment_id: recruitmentId } }], status);
    assert.ok(harness.selects.some(columns => columns.split(',').map(s => s.trim()).includes('status')), `${status}: select zawiera status`);
  }
});

test('akcja: nieznany lub brakujący status jest odrzucany bez wstawienia', async () => {
  for (const status of ['archived', null, undefined, '']) {
    const harness = actionHarness({ recruitments: [row(status)] });
    assert.deepEqual(await assign(harness), { error: REFUSED }, String(status));
    assert.deepEqual(harness.inserts, [], `${String(status)}: bez insert`);
  }
});

test('akcja: widok tylko do odczytu nie wstawia zgłoszenia', async () => {
  const harness = actionHarness({ canEdit: false, recruitments: [row('open')] });
  assert.deepEqual(await assign(harness), { error: READ_ONLY });
  assert.deepEqual(harness.inserts, []);
});

test('akcja: chwilowy błąd odczytu rekrutacji ma osobny komunikat i nie wstawia', async () => {
  const harness = actionHarness({ recruitments: [row('open')], recruitmentError: true });
  // SC-005v (#835): błąd odczytu nie brzmi już jak brak wiersza.
  assert.deepEqual(await assign(harness), { error: 'Nie przypisano kandydata z powodu chwilowego błędu. Spróbuj ponownie.' });
  assert.deepEqual(harness.inserts, []);
});

test('akcja: rekrutacja z innej firmy nie jest znaleziona i nie wstawia', async () => {
  const harness = actionHarness({ recruitments: [row('open', otherCompanyId)] });
  assert.deepEqual(await assign(harness), { error: NOT_CHOSEN });
  assert.deepEqual(harness.inserts, []);
});
