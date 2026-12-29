// SC-005p / issue #794: strona rekrutacji pokazuje wszystkich kandydatów także przy kilkuset osobach.
// Strona rekrutacji i lib/company-access.ts (role) działają naprawdę; klient bazy, nawigacja i formularze są atrapami.
// Atrapa klienta stosuje filtry, sortowanie, limit i limit wierszy API. Dane fikcyjne.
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

const RECRUITMENT_PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/page.tsx';
const LIB = '../../../../../lib/';
const uuid = (prefix, n) => `${prefix}${n.toString(16).padStart(7, '0')}-1111-4222-8333-444444444444`;
const ids = {
  company: uuid('a', 1), other: uuid('a', 2), owner: uuid('9', 1), recruiter: uuid('9', 2), viewer: uuid('9', 3),
  recruitment: uuid('b', 1), second: uuid('b', 2), position: uuid('d', 1),
};
const ROLES = ['owner', 'recruiter', 'viewer'];
const APPLICATIONS_ERROR = /Nie udało się wczytać zgłoszeń\./;
const CANDIDATES_ERROR = /Nie udało się wczytać kandydatów\./;
const EMPTY = 'Brak przypisanych kandydatów.';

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

// `cap` to limit wierszy API (PostgREST max_rows): nadmiar znika bez błędu. `fail(query)` wskazuje odczyt z błędem.
function fakeClient(tables, { cap = 1000, fail = () => false, onRead = () => {} }, userId, log) {
  return {
    auth: { getUser: async () => ({ data: { user: { id: userId } } }) },
    from(name) {
      const spec = { name, filters: [], orders: [], limit: Infinity };
      const run = () => {
        assert.ok(log.length < 200, 'odczyt nie może się zapętlić');
        log.push(spec);
        if (fail(spec)) return { data: null, error: { code: 'XX000', message: 'awaria' } };
        const tests = { eq: (a, b) => a === b, gt: (a, b) => a > b, in: (a, b) => b.includes(a), is: (a, b) => (a ?? null) === b };
        const all = (tables[name] ?? []).filter(row => spec.filters.every(([op, column, value]) => tests[op](row[column], value)));
        all.sort((a, b) => {
          for (const [column, ascending] of spec.orders)
            if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
          return 0;
        });
        const columns = spec.columns === '*' ? null : spec.columns.split(',').map(c => c.trim());
        const data = all.slice(0, Math.min(spec.limit, cap))
          .map(row => (columns ? Object.fromEntries(columns.map(c => [c, row[c]])) : { ...row }));
        onRead(spec, tables);
        return { data, error: null };
      };
      const query = {
        select(columns) { spec.columns = columns; return query; },
        order(column, options) { spec.orders.push([column, options?.ascending !== false]); return query; },
        limit(n) { spec.limit = n; return query; },
        async maybeSingle() { const r = run(); return { ...r, data: r.data?.[0] ?? null }; },
        then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
      };
      for (const op of ['eq', 'gt', 'in', 'is']) query[op] = (column, value) => { spec.filters.push([op, column, value]); return query; };
      return query;
    },
    async rpc(name) {
      if (name === 'get_preselection_groups') return { data: [], error: null };
      throw new Error('unexpected rpc ' + name);
    },
  };
}

const STATUSES = Object.keys(withdrawal.applicationStatuses);
// Id zgłoszeń i kandydatów są przemieszane: kolejność wierszy w bazie nie jest kolejnością id.
const pair = (n, { company = ids.company, recruitment = ids.recruitment, base = 0 } = {}) => {
  const candidate = uuid('c', base + ((n * 7919) % 65536));
  return {
    application: { id: uuid('e', base + ((n * 104729) % 65536)), company_id: company, recruitment_id: recruitment, candidate_id: candidate, status: STATUSES[n % STATUSES.length] },
    candidate: { id: candidate, company_id: company, first_name: company === ids.company ? 'Osoba' : 'Obca', last_name: `nr ${base + n}`, email: 'poufne@example.test' },
  };
};
const many = (count, options) => Array.from({ length: count }, (_, n) => pair(n, options));

async function render({ role = 'owner', pairs = [], applications, candidates, ...options }) {
  const tables = {
    companies: [{ id: ids.company, name: 'Firma próbna', owner_id: ids.owner }, { id: ids.other, name: 'Obca', owner_id: ids.owner }],
    company_members: ['recruiter', 'viewer'].map(r => ({ company_id: ids.company, user_id: ids[r], role: r })),
    recruitments: [{ id: ids.recruitment, company_id: ids.company, name: 'Analityk danych', position_id: ids.position, status: 'open' }],
    positions: [{ id: ids.position, company_id: ids.company, status: 'active' }],
    applications: applications ?? pairs.map(p => p.application),
    candidates: candidates ?? pairs.map(p => p.candidate),
    assessment_stages: [],
  };
  const log = [];
  const access = load('lib/company-access.ts', {
    'next/navigation': { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } },
    './supabase/server': { createClient: async () => fakeClient(tables, options, ids[role], log) },
  });
  const page = load(RECRUITMENT_PAGE, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [LIB + 'company-access']: access,
    [LIB + 'application-withdrawal']: withdrawal,
    [LIB + 'recruitment-status']: recruitmentStatus,
    [LIB + 'screening-closed']: screeningClosed,
    [LIB + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => false },
    [LIB + 'shortlist-test-states']: shortlistTestStates,
    [LIB + 'preselection-currency']: {
      loadCurrentRanking: async () => new Map(),
      withGroupCurrency: rows => rows,
      withClosedNotice: async (_client, _company, _recruitment, rows) => rows,
    },
    './assessment-forms': { StageForm: () => null, StageControls: () => null },
    './recruitment-forms': { RecruitmentNameForm: () => null, RecruitmentStatusForm: () => null },
    './bulk/groups': { PreselectionGroups: () => null },
  }).default;
  const html = renderToStaticMarkup(await page({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment }),
  })).replace(/<!-- -->/g, '');
  const list = html.match(/<h2 id="candidates">Kandydaci w rekrutacji<\/h2>(?:<ul>([\s\S]*?)<\/ul>|<p>)/);
  assert.ok(list, 'sekcja kandydatów');
  return { html, log, rows: [...(list[1] ?? '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1]) };
}

// Pełna treść wiersza, taka sama jak przed zmianą.
function row({ application, candidate }) {
  const base = `/dashboard/${ids.company}`;
  const link = (path, label) => `<a href="${base}/recruitments/${ids.recruitment}/applications/${application.id}/${path}">${label}</a>`;
  return `<a href="${base}/candidates/${candidate.id}">${candidate.first_name} ${candidate.last_name}</a> — ${withdrawal.applicationStatuses[application.status]} · `
    + [link('screening', 'Preselekcja AI'), link('interview', 'Pytania na rozmowę'), link('assessments', 'Etapy oceny'), link('report', 'Raport kandydata')].join(' · ');
}
const expected = pairs => [...pairs].sort((a, b) => (a.application.id < b.application.id ? -1 : 1)).map(row);
const reads = (log, name) => log.filter(q => q.name === name);
const idList = q => q.filters.find(([op, column]) => op === 'in' && column === 'id')?.[2];

test('0, 1, 51 i 450 kandydatów: każdy raz, w stałej kolejności, z pełną treścią wiersza, w każdej roli', async () => {
  for (const count of [0, 1, 51, 450]) {
    const pairs = many(count);
    for (const role of ROLES) {
      const page = await render({ role, pairs });
      assert.deepEqual(page.rows, expected(pairs), `${count} kandydatów, ${role}`);
      assert.equal(page.html.includes(EMPTY), count === 0, `komunikat o braku (${count}, ${role})`);
    }
    // Inna kolejność wierszy w bazie nie zmienia listy.
    assert.deepEqual((await render({ pairs: [...pairs].reverse() })).rows, expected(pairs), `${count} kandydatów, odwrotnie`);
  }
});

test('identyfikatory kandydatów idą w porcjach po najwyżej 50', async () => {
  const pairs = many(450);
  const { log } = await render({ pairs });
  const lists = reads(log, 'candidates').map(idList);
  assert.ok(lists.every(list => list && list.length <= 50), `najdłuższa lista: ${Math.max(...lists.map(list => list?.length ?? Infinity))}`);
  assert.deepEqual(new Set(lists.flat()), new Set(pairs.map(p => p.candidate.id)));
});

test('limit wierszy API mniejszy niż porcja nie ukrywa nikogo', async () => {
  for (const [count, cap] of [[51, 7], [450, 20], [450, 100], [1203, 1000]]) {
    const pairs = many(count);
    assert.deepEqual((await render({ pairs, cap })).rows, expected(pairs), `${count} kandydatów, limit ${cap}`);
  }
});

test('nieudana druga porcja zgłoszeń albo kandydatów to błąd, a nie krótsza lista', async () => {
  const pairs = many(120);
  for (const role of ROLES) {
    for (const [table, error] of [['applications', APPLICATIONS_ERROR], ['candidates', CANDIDATES_ERROR]]) {
      let seen = 0;
      await assert.rejects(render({ role, pairs, cap: 60, fail: q => q.name === table && ++seen === 2 }), error, `${table}, ${role}`);
      assert.equal(seen, 2, `${table}: błąd w drugiej porcji (${role})`);
    }
  }
});

test('kandydat, którego nie da się odczytać, to błąd odczytu', async () => {
  const pairs = many(51);
  for (const missing of [0, 50])
    await assert.rejects(render({ pairs, candidates: pairs.filter((_, n) => n !== missing).map(p => p.candidate) }), CANDIDATES_ERROR);
  // Wiersz kandydata innej firmy nie zastępuje brakującego.
  await assert.rejects(render({ pairs, candidates: pairs.map((p, n) => (n ? p.candidate : { ...p.candidate, company_id: ids.other })) }), CANDIDATES_ERROR);
});

test('zgłoszenie dodane albo usunięte między porcjami nie gubi ani nie powtarza pozostałych', async () => {
  const pairs = many(30);
  const sorted = [...pairs].sort((a, b) => (a.application.id < b.application.id ? -1 : 1));
  let seen = 0;
  const page = await render({
    pairs, cap: 10,
    onRead(query, tables) {
      if (query.name !== 'applications' || ++seen !== 1) return;
      const added = pair(1, { base: 0x100000 });
      tables.applications = [added.application, ...tables.applications.filter(a => a.id !== sorted[0].application.id)];
      tables.candidates = [added.candidate, ...tables.candidates];
    },
  });
  assert.ok(seen > 2);
  assert.equal(new Set(page.rows).size, page.rows.length, 'bez powtórzeń');
  assert.deepEqual(expected(pairs).filter(r => !page.rows.includes(r)), [], 'bez luk');
});

test('dane innej firmy i innej rekrutacji nie trafiają na listę; każdy odczyt ma filtr firmy', async () => {
  const own = many(51);
  const foreign = many(60, { company: ids.other, base: 0x200000 });
  // Zgłoszenia innej firmy z tym samym id rekrutacji i zgłoszenia tej firmy w innej rekrutacji.
  const elsewhere = many(60, { recruitment: ids.second, base: 0x300000 });
  for (const role of ROLES) {
    const page = await render({ role, pairs: [...foreign, ...elsewhere, ...own], cap: 20 });
    assert.deepEqual(page.rows, expected(own), role);
    assert.ok(!page.html.includes('Obca') && !page.html.includes('poufne@'));
    for (const query of [...reads(page.log, 'applications'), ...reads(page.log, 'candidates')])
      assert.ok(query.filters.some(([op, column, value]) => op === 'eq' && column === 'company_id' && value === ids.company), 'filtr firmy');
    assert.deepEqual([...new Set(reads(page.log, 'candidates').map(q => q.columns))], ['id,first_name,last_name']);
  }
});
