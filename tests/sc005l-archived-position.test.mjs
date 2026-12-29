// SC-005l (issue #780): rekrutacja na zarchiwizowane stanowisko nie jest proponowana tam, gdzie nic nie da się
// z nią zrobić: w „Przypisz do rekrutacji” na karcie kandydata i w linku „Wgraj wiele CV” na stronie rekrutacji.
// Akcja assignCandidate odmawia podrobionego identyfikatora z tym samym powodem. Strony i akcja działają
// naprawdę; atrapy tylko dla sesji (companyAccess), nawigacji, formularzy i next/cache. Dane syntetyczne.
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
import * as writeResult from '../lib/write-result.ts';

const uuid = n => `90000000-0000-4000-8000-0000000000${n}`;
const companyId = uuid('c1');
const otherCompanyId = uuid('c2');
const candidateId = uuid('e1');
const recruitmentId = uuid('a1');
const CANDIDATE_PAGE = 'app/dashboard/[companyId]/candidates/[candidateId]/page.tsx';
const ACTION = 'app/dashboard/[companyId]/candidates/actions.ts';
const RECRUITMENT_PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx';
const bulkHref = `/dashboard/${companyId}/recruitments/${recruitmentId}/bulk`;
const ROLES = [['edytor', true], ['widz', false]];
const USABLE = ['draft', 'open'];

// Statusy z typów bazy, żeby nowy status stanowiska nie ominął testu.
const types = readFileSync(new URL('../lib/supabase/database.types.ts', import.meta.url), 'utf8');
const literals = text => text.match(/"(\w+)"/g).map(s => s.slice(1, -1));
const POSITION_STATUSES = literals(types.match(/status: ((?:"\w+"\s*\|\s*)*"archived"(?:\s*\|\s*"\w+")*)/)[1]);
const RECRUITMENT_STATUSES = literals(types.match(/position_id: string; name: string; status: ([^;]+);/)[1]);

const REASON = screeningClosed.closedProcessReason({
  application: { status: 'new' }, recruitment: { status: 'open' }, position: { status: 'archived' },
});
const REFUSED = `${REASON} Kandydat nie został przypisany.`;
const REFUSED_RECRUITMENT = 'Rekrutacja jest wstrzymana lub zamknięta. Kandydat nie został przypisany.';
const REFUSED_UNREAD = 'Nie udało się wczytać stanowiska. Kandydat nie został przypisany.';
const hiddenSentence = what => `Rekrutacje ${what} nie są tu proponowane, bo nie da się w nich prowadzić zgłoszeń.`;
const noneSentence = what => `Nie ma otwartej rekrutacji, do której można przypisać kandydata, bo rekrutacje ${what} nie pozwalają prowadzić zgłoszeń.`;
const STOPPED = 'wstrzymane lub zamknięte';
const ARCHIVED = 'na zarchiwizowane stanowiska';
const FORM_UNREAD = 'Nie udało się wczytać stanowisk, więc nie można teraz przypisać kandydata. Odśwież stronę.';
const PAGE_ARCHIVED = 'Stanowisko jest zarchiwizowane — nie można dodawać CV.';
const PAGE_CLOSED = 'Rekrutacja jest wstrzymana lub zamknięta — nie można dodawać CV.';
const PAGE_UNREAD = 'Nie udało się wczytać stanowiska, więc nie można teraz dodawać CV. Odśwież stronę.';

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

// Atrapa klienta: filtry eq/in działają na wierszach, select zwraca tylko wymienione kolumny,
// a każde zapytanie o stanowiska i każde wstawienie jest zapisane.
function fakeClient(tables, { positionError = false, rowLimit = Infinity } = {}) {
  const positionReads = [];
  const inserts = [];
  const client = {
    from(table) {
      let rows = [...(tables[table] ?? [])];
      const orders = [];
      let columns = null;
      const filters = {};
      if (table === 'positions') positionReads.push(filters);
      const result = () => (table === 'positions' && positionError
        ? { data: null, error: { message: 'syntetyczny błąd' } }
        : { data: rows.slice(0, rowLimit).map(row => (columns ? Object.fromEntries(columns.map(c => [c, row[c]])) : row)), error: null });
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
        is(column, value) { rows = rows.filter(row => (row[column] ?? null) === value); return query; },
        eq(column, value) { filters[column] = value; rows = rows.filter(row => row[column] === value); return query; },
        in(column, values) { rows = rows.filter(row => values.includes(row[column])); return query; },
        async maybeSingle() { const { data, error } = result(); return { data: data?.[0] ?? null, error }; },
        async insert(row) { inserts.push({ table, row }); return { error: null }; },
        then(resolve, reject) { return Promise.resolve(result()).then(resolve, reject); },
      };
      return query;
    },
    async rpc(name) {
      if (name === 'get_preselection_groups') return { data: [], error: null };
      throw new Error('unexpected rpc ' + name);
    },
  };
  return { client, positionReads, inserts };
}

// Jedna para rekrutacja + jej stanowisko; positionStatus null = stanowiska nie widać (brak wiersza).
const pair = (n, recruitment, positionStatus, positionCompany = companyId) => ({
  recruitment: { id: uuid(`a${n}`), company_id: companyId, name: `Rekrutacja ${n}`, status: recruitment, position_id: uuid(`d${n}`) },
  position: positionStatus === null ? null : { id: uuid(`d${n}`), company_id: positionCompany, status: positionStatus },
});
const tablesOf = (pairs, applications = []) => ({
  candidates: [{ id: candidateId, company_id: companyId, first_name: 'Anna', last_name: 'Nowak', email: null, phone: null }],
  recruitments: pairs.map(p => p.recruitment),
  positions: pairs.map(p => p.position).filter(Boolean),
  applications,
  assessment_stages: [],
});
const access = (client, canEdit) => ({ client, canEdit, company: { id: companyId, owner_id: 'owner' }, user: { id: 'user' } });
const linkMocks = {
  'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
  'next/navigation': { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } },
};
const toHtml = element => renderToStaticMarkup(element).replace(/<!-- -->/g, '');

async function renderCandidate(pairs, { canEdit = true, applications = [], positionError = false, rowLimit, otherPositions = [] } = {}) {
  const forms = [];
  const tables = tablesOf(pairs, applications);
  tables.positions.unshift(...otherPositions);
  const fake = fakeClient(tables, { positionError, rowLimit });
  const mod = load(CANDIDATE_PAGE, {
    ...linkMocks,
    '../../../../../lib/company-access': { companyAccess: async () => access(fake.client, canEdit) },
    '../../../../../lib/application-withdrawal': withdrawal,
    '../../../../../lib/screening-closed': screeningClosed,
    '../../../../../lib/recruitment-status': recruitmentStatus,
    '../forms': { CandidateDetailsForm: () => null, AssignmentForm: props => { forms.push(props); return null; } },
  });
  const html = toHtml(await mod.default({ params: Promise.resolve({ companyId, candidateId }) }));
  return { html, offered: forms.flatMap(f => f.recruitments.map(r => r.id)), forms, positionReads: fake.positionReads };
}

async function renderRecruitment(single, { canEdit = true, positionError = false } = {}) {
  const fake = fakeClient(tablesOf([single]), { positionError });
  const mod = load(RECRUITMENT_PAGE, {
    ...linkMocks,
    '../../../../../lib/company-access': { companyAccess: async () => access(fake.client, canEdit) },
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
  const html = toHtml(await mod.default({ params: Promise.resolve({ companyId, recruitmentId }) }));
  return {
    html,
    upload: html.includes('<strong>Wgraj wiele CV</strong>'),
    batches: html.includes(`<a href="${bulkHref}">paczki CV i postęp przetwarzania</a>`),
    notices: [...html.matchAll(/<p role="status">([^<]*)<\/p>/g)].map(m => m[1]),
    positionReads: fake.positionReads,
  };
}

async function assign(pairs, { canEdit = true, positionError = false, id = recruitmentId } = {}) {
  const fake = fakeClient(tablesOf(pairs), { positionError });
  const mod = load(ACTION, {
    ...linkMocks,
    'next/cache': { revalidatePath() {} },
    '../../../../lib/action-access': load('lib/action-access.ts', {}),
    '../../../../lib/company-access': { companyAccess: async () => access(fake.client, canEdit) },
    '../../../../lib/candidate-fields': { parseCandidate() { throw new Error('unused'); } },
    '../../../../lib/screening-closed': screeningClosed,
    '../../../../lib/write-result': writeResult,
  });
  const form = new FormData();
  form.set('recruitment_id', id);
  return { state: await mod.assignCandidate(companyId, candidateId, {}, form), inserts: fake.inserts, positionReads: fake.positionReads };
}

test('statusy z typów bazy i wspólny powód', () => {
  assert.deepEqual([...POSITION_STATUSES].sort(), ['active', 'archived', 'draft']);
  assert.deepEqual([...RECRUITMENT_STATUSES].sort(), ['closed', 'draft', 'open', 'paused']);
  assert.equal(REASON, 'Stanowisko jest zarchiwizowane.');
});

test('karta kandydata: każdy status rekrutacji i stanowiska, obie role', async () => {
  for (const recruitment of RECRUITMENT_STATUSES) for (const position of POSITION_STATUSES) for (const [role, canEdit] of ROLES) {
    const where = `rekrutacja ${recruitment}, stanowisko ${position}, ${role}`;
    const { html, offered } = await renderCandidate([pair(1, recruitment, position)], { canEdit });
    const usable = USABLE.includes(recruitment);
    assert.deepEqual(offered, canEdit && usable && position !== 'archived' ? [recruitmentId] : [], `opcje (${where})`);
    assert.equal(html.includes(noneSentence(ARCHIVED)), canEdit && usable && position === 'archived', `powód: stanowisko (${where})`);
    assert.equal(html.includes(noneSentence(STOPPED)), canEdit && !usable, `powód: rekrutacja (${where})`);
    assert.ok(!html.includes('nie są tu proponowane'), `jedno zdanie (${where})`);
  }
});

test('karta kandydata: lista mieszana proponuje tylko używalne i jednym zdaniem podaje powody', async () => {
  const good = [pair(1, 'open', 'active'), pair(2, 'draft', 'draft')];
  for (const [extra, what] of [
    [[], null],
    [[pair(3, 'open', 'archived')], ARCHIVED],
    [[pair(4, 'paused', 'active')], STOPPED],
    [[pair(3, 'open', 'archived'), pair(4, 'closed', 'active')], `${STOPPED} oraz ${ARCHIVED}`],
    // Wstrzymana rekrutacja na zarchiwizowane stanowisko: powodem jest rekrutacja, jak w closedProcessReason.
    [[pair(5, 'paused', 'archived')], STOPPED],
  ]) {
    const { html, offered } = await renderCandidate([...good, ...extra]);
    assert.deepEqual(offered, [uuid('a1'), uuid('a2')], String(what));
    assert.equal(html.split('nie są tu proponowane').length - 1, what ? 1 : 0, String(what));
    if (what) assert.ok(html.includes(hiddenSentence(what)), String(what));
  }
  const none = await renderCandidate([pair(3, 'open', 'archived'), pair(4, 'closed', 'active')]);
  assert.equal(none.forms.length, 0);
  assert.ok(none.html.includes(noneSentence(`${STOPPED} oraz ${ARCHIVED}`)));
});

test('karta kandydata: istniejące zgłoszenie na zarchiwizowane stanowisko dalej jest na liście', async () => {
  const applications = [{ id: uuid('b1'), company_id: companyId, recruitment_id: recruitmentId, candidate_id: candidateId, status: 'new' }];
  for (const [role, canEdit] of ROLES) {
    const { html, offered } = await renderCandidate([pair(1, 'open', 'archived')], { canEdit, applications });
    assert.ok(html.includes(`<a href="/dashboard/${companyId}/recruitments/${recruitmentId}">Rekrutacja 1</a>`), role);
    assert.ok(html.includes(`/applications/${uuid('b1')}/report`), role);
    assert.deepEqual(offered, [], role);
  }
});

test('karta kandydata: błąd odczytu stanowisk ukrywa tylko formularz; stanowisko niewidoczne lub z innej firmy nie jest proponowane', async () => {
  const applications = [{ id: uuid('b1'), company_id: companyId, recruitment_id: recruitmentId, candidate_id: candidateId, status: 'new' }];
  const failed = await renderCandidate([pair(1, 'open', 'active')], { positionError: true, applications });
  assert.equal(failed.forms.length, 0);
  assert.ok(failed.html.includes(FORM_UNREAD));
  assert.ok(!failed.html.includes('Nie ma otwartej rekrutacji'));
  assert.ok(failed.html.includes('>Rekrutacja 1</a>'), 'lista rekrutacji kandydata zostaje');
  const viewer = await renderCandidate([pair(1, 'open', 'active')], { positionError: true, canEdit: false });
  assert.ok(!viewer.html.includes(FORM_UNREAD));

  for (const hidden of [pair(1, 'open', null), pair(1, 'open', 'active', otherCompanyId)]) {
    const { offered, positionReads } = await renderCandidate([hidden, pair(2, 'open', 'active')]);
    assert.deepEqual(offered, [uuid('a2')]);
    assert.ok(positionReads.length > 0 && positionReads.every(f => f.company_id === companyId), 'odczyt stanowisk w granicach firmy');
  }
});

test('akcja: podrobiony identyfikator rekrutacji na zarchiwizowane stanowisko jest odrzucany z tym samym powodem', async () => {
  for (const recruitment of USABLE) {
    const { state, inserts, positionReads } = await assign([pair(1, recruitment, 'archived')]);
    assert.deepEqual(state, { error: REFUSED }, recruitment);
    assert.deepEqual(inserts, [], recruitment);
    assert.deepEqual(positionReads, [{ company_id: companyId, id: uuid('d1') }], 'odczyt w granicach firmy');
  }
});

test('akcja: każdy status rekrutacji i stanowiska, obie role', async () => {
  for (const recruitment of RECRUITMENT_STATUSES) for (const position of POSITION_STATUSES) for (const [role, canEdit] of ROLES) {
    const where = `rekrutacja ${recruitment}, stanowisko ${position}, ${role}`;
    const { state, inserts } = await assign([pair(1, recruitment, position)], { canEdit });
    const expected = !canEdit ? { error: 'Masz dostęp tylko do odczytu.' }
      : !USABLE.includes(recruitment) ? { error: REFUSED_RECRUITMENT }
      : position === 'archived' ? { error: REFUSED } : { saved: true };
    assert.deepEqual(state, expected, where);
    assert.deepEqual(inserts, expected.saved
      ? [{ table: 'applications', row: { company_id: companyId, candidate_id: candidateId, recruitment_id: recruitmentId } }] : [], where);
  }
});

test('akcja: błąd odczytu stanowiska, brak stanowiska i stanowisko innej firmy nie wstawiają zgłoszenia', async () => {
  for (const [pairs, options] of [
    [[pair(1, 'open', 'active')], { positionError: true }],
    [[pair(1, 'open', null)], {}],
    [[pair(1, 'open', 'active', otherCompanyId)], {}],
  ]) {
    const { state, inserts } = await assign(pairs, options);
    assert.deepEqual(state, { error: REFUSED_UNREAD });
    assert.deepEqual(inserts, []);
  }
});

test('strona rekrutacji: każdy status rekrutacji i stanowiska, obie role', async () => {
  for (const recruitment of RECRUITMENT_STATUSES) for (const position of POSITION_STATUSES) for (const [role, canEdit] of ROLES) {
    const where = `rekrutacja ${recruitment}, stanowisko ${position}, ${role}`;
    const page = await renderRecruitment(pair(1, recruitment, position), { canEdit });
    const usable = USABLE.includes(recruitment);
    assert.equal(page.upload, canEdit && usable && position !== 'archived', `link wgrywania (${where})`);
    assert.deepEqual(page.notices, !usable ? [PAGE_CLOSED] : position === 'archived' ? [PAGE_ARCHIVED] : [], `zdanie (${where})`);
    assert.ok(page.batches, `lista paczek zostaje (${where})`);
    assert.ok(page.positionReads.every(f => f.company_id === companyId && f.id === uuid('d1')), `odczyt w granicach firmy (${where})`);
  }
});

test('strona rekrutacji: nieodczytane stanowisko nie daje linku wgrywania, reszta strony zostaje', async () => {
  for (const [single, options] of [
    [pair(1, 'open', 'active'), { positionError: true }],
    [pair(1, 'open', null), {}],
    [pair(1, 'open', 'active', otherCompanyId), {}],
  ]) for (const [role, canEdit] of ROLES) {
    const page = await renderRecruitment(single, { ...options, canEdit });
    assert.equal(page.upload, false, role);
    assert.deepEqual(page.notices, canEdit ? [PAGE_UNREAD] : [], role);
    assert.ok(page.batches, role);
  }
});

// Uwaga z przeglądu #785: Supabase ucina odpowiedź na limicie wierszy bez błędu.
test('karta kandydata: limit wierszy API nie ukrywa rekrutacji na aktywne stanowisko', async () => {
  const otherPositions = Array.from({ length: 150 }, (_, i) => ({ id: `inne-${i}`, company_id: companyId, status: 'active' }));
  const one = await renderCandidate([pair(1, 'open', 'active')], { otherPositions, rowLimit: 100 });
  assert.deepEqual(one.offered, [uuid('a1')]);

  // Więcej niż jedna partia: 250 rekrutacji, każda na inne stanowisko, co piąte zarchiwizowane.
  const many = Array.from({ length: 250 }, (_, i) => pair(`-${i}`, 'open', i % 5 ? 'active' : 'archived'));
  // Od najnowszej, żeby oczekiwana kolejność nie zależała od rozstrzygania remisów po id.
  many.forEach((p, i) => { p.recruitment.created_at = new Date(Date.UTC(2027, 0, 1) - i * 1000).toISOString(); });
  const all = await renderCandidate(many, { rowLimit: 250 });
  assert.equal(all.positionReads.length, 3);
  assert.deepEqual(all.offered, many.filter((_, i) => i % 5).map(p => p.recruitment.id));
  assert.ok(all.html.includes(hiddenSentence(ARCHIVED)));
});
