// SC-005n / issue #789: panel firmy z ponad 50 stanowiskami — formularz „Nowa rekrutacja” i tytuły rekrutacji.
// Strona panelu i lib/company-access.ts (role) działają naprawdę; klient bazy, nawigacja i formularze są atrapami.
// Atrapa klienta stosuje filtry, sortowanie, limit/range i limit wierszy API. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as recruitmentStatus from '../lib/recruitment-status.ts';

const COMPANY_PAGE = 'app/dashboard/[companyId]/page.tsx';
const uuid = (prefix, n) => `${prefix}${n.toString(16).padStart(7, '0')}-1111-4222-8333-444444444444`;
const ids = { company: uuid('a', 1), other: uuid('a', 2), owner: uuid('9', 1), recruiter: uuid('9', 2), viewer: uuid('9', 3) };
const ROLES = [['owner', true], ['recruiter', true], ['viewer', false]];
const READ_ERROR = /Nie udało się wczytać panelu\./;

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
      const spec = { name, filters: [], orders: [], from: 0, to: Infinity };
      const run = () => {
        assert.ok(log.length < 200, 'odczyt nie może się zapętlić');
        log.push(spec);
        if (fail(spec)) return { data: null, count: null, error: { code: 'XX000', message: 'awaria' } };
        const tests = {
          eq: (a, b) => a === b, neq: (a, b) => a !== b, gt: (a, b) => a > b, lt: (a, b) => a < b, in: (a, b) => b.includes(a),
        };
        const all = (tables[name] ?? []).filter(row => spec.filters.every(([op, column, value]) => tests[op](row[column], value)));
        all.sort((a, b) => {
          for (const [column, ascending] of spec.orders)
            if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
          return 0;
        });
        const columns = spec.columns === '*' ? null : spec.columns.split(',').map(c => c.trim());
        const data = all.slice(spec.from, Math.min(spec.to + 1, spec.from + cap))
          .map(row => (columns ? Object.fromEntries(columns.map(c => [c, row[c]])) : { ...row }));
        onRead(spec, tables);
        return { data, error: null, count: all.length };
      };
      const query = {
        select(columns) { spec.columns = columns; return query; },
        order(column, options) { spec.orders.push([column, options?.ascending !== false]); return query; },
        limit(n) { spec.to = spec.from + n - 1; return query; },
        range(from, to) { spec.from = from; spec.to = to; return query; },
        async maybeSingle() { const r = run(); return { ...r, data: r.data?.[0] ?? null }; },
        then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
      };
      for (const op of ['eq', 'neq', 'gt', 'lt', 'in']) query[op] = (column, value) => { spec.filters.push([op, column, value]); return query; };
      return query;
    },
  };
}

// Stanowisko n: im większe n, tym starsze. Id nie idą w kolejności dat.
const position = (n, status = 'active', company = ids.company) => ({
  id: uuid(company === ids.company ? 'd' : 'e', (n * 7919) % 65536), company_id: company, title: `${company === ids.company ? 'Stanowisko' : 'Obce'} nr ${n}`,
  status, summary: 'opis poufny', created_at: new Date(Date.UTC(2027, 0, 1) - n * 60_000).toISOString(),
});
const many = (count, status) => Array.from({ length: count }, (_, n) => position(n, status));
const recruitment = (n, position_id, company = ids.company) => ({
  id: uuid('b', n), company_id: company, name: `Rekrutacja nr ${n}`, position_id, status: 'open', created_at: '2027-01-02',
});

async function render({ role = 'owner', positions = [], recruitments = [], ...options }) {
  const tables = {
    companies: [{ id: ids.company, name: 'Firma próbna', owner_id: ids.owner }, { id: ids.other, name: 'Obca', owner_id: ids.owner }],
    company_members: ['recruiter', 'viewer'].map(r => ({ company_id: ids.company, user_id: ids[r], role: r })),
    positions, recruitments, candidates: [], company_profiles: [],
  };
  const log = [];
  let form = null;
  const access = load('lib/company-access.ts', {
    'next/navigation': { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } },
    './supabase/server': { createClient: async () => fakeClient(tables, options, ids[role], log) },
  });
  const page = load(COMPANY_PAGE, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    '../../../lib/company-access': access,
    '../../../lib/white-label-flag': { whiteLabelEnabled: () => false },
    '../../../lib/recruitment-status': recruitmentStatus,
    './forms': { ProfileForm: () => null, RecruitmentForm(props) { form = props; return null; } },
  }).default;
  const html = renderToStaticMarkup(await page({ params: Promise.resolve({ companyId: ids.company }) })).replace(/<!-- -->/g, '');
  return {
    html, log,
    hasForm: html.includes('<summary>Nowa rekrutacja</summary>'),
    options: form?.positions ?? null,
    listed: [...html.matchAll(/<a href="[^"]*\/positions\/[^"]*-[^"]*">([^<]*)<\/a><span/g)].map(m => m[1]),
    titles: [...html.matchAll(/<a href="[^"]*\/recruitments\/[^"]*">[^<]*<\/a><span class="badge">[^<]*<\/span><p>([^<]*)<\/p>/g)].map(m => m[1]),
  };
}
const titlesOf = rows => rows.map(p => p.title);
const isOptions = q => q.name === 'positions' && q.filters.some(([op, column]) => op === 'neq' && column === 'status');
const isTitles = q => q.name === 'positions' && q.filters.some(([op, column]) => op === 'in' && column === 'id');

test('starsze aktywne stanowisko jest w formularzu, a lista nadal pokazuje 50 najnowszych', async () => {
  const positions = many(60);
  positions[55].status = 'draft';
  positions[3].status = 'archived';
  for (const role of ['owner', 'recruiter']) {
    const page = await render({ role, positions });
    assert.ok(page.hasForm, role);
    assert.deepEqual(titlesOf(page.options), titlesOf(positions.filter(p => p.status !== 'archived')), `wszystkie poza archiwum, od najnowszych (${role})`);
    assert.deepEqual(page.listed, titlesOf(positions.slice(0, 50)), `lista (${role})`);
    assert.ok(page.html.includes('Ostatnie 50 stanowisk.'));
  }
});

test('50 najnowszych w archiwum: formularz zostaje i oferuje starsze aktywne stanowiska', async () => {
  const positions = [...many(50, 'archived'), position(50), position(51, 'draft')];
  const page = await render({ positions });
  assert.ok(page.hasForm);
  assert.deepEqual(titlesOf(page.options), ['Stanowisko nr 50', 'Stanowisko nr 51']);
  assert.ok(page.listed.every((title, n) => title === `Stanowisko nr ${n}`) && page.listed.length === 50);
});

test('rekrutacja na starszym stanowisku pokazuje jego tytuł w każdej roli, także z archiwum', async () => {
  const positions = many(60);
  positions[58].status = 'archived';
  const recruitments = [recruitment(1, positions[0].id), recruitment(2, positions[57].id), recruitment(3, positions[58].id), recruitment(4, positions[57].id)];
  for (const [role] of ROLES) {
    const page = await render({ role, positions, recruitments });
    assert.deepEqual(page.titles, ['Stanowisko nr 0', 'Stanowisko nr 57', 'Stanowisko nr 58', 'Stanowisko nr 57'], role);
  }
});

test('50 rekrutacji na 50 starszych stanowiskach: komplet tytułów, najwyżej 50 id w zapytaniu', async () => {
  const positions = many(110);
  const recruitments = Array.from({ length: 50 }, (_, n) => recruitment(n, positions[60 + n].id));
  const page = await render({ role: 'viewer', positions, recruitments });
  assert.deepEqual(page.titles, titlesOf(positions.slice(60)));
  const reads = page.log.filter(isTitles);
  assert.ok(reads.length > 0 && reads.every(q => q.filters.find(([op]) => op === 'in')[2].length <= 50));
});

test('brak stanowisk poza archiwum: bez formularza; brak tytułu: „Stanowisko”', async () => {
  for (const positions of [[], many(3, 'archived'), many(60, 'archived')])
    assert.equal((await render({ positions })).hasForm, false, `${positions.length} stanowisk`);
  const page = await render({ positions: many(1), recruitments: [recruitment(1, uuid('d', 0xfffff)), recruitment(2, null)] });
  assert.deepEqual(page.titles, ['Stanowisko', 'Stanowisko']);
});

test('widz: bez formularza i bez odczytu listy do formularza', async () => {
  const page = await render({ role: 'viewer', positions: many(60) });
  assert.equal(page.hasForm, false);
  assert.equal(page.log.filter(isOptions).length, 0);
  assert.equal(page.listed.length, 50);
});

test('limit wierszy API mniejszy niż liczba stanowisk nie ukrywa żadnego', async () => {
  for (const [count, cap] of [[60, 7], [130, 100], [1203, 1000], [1000, 500]]) {
    const positions = many(count);
    const page = await render({ positions, cap });
    assert.deepEqual(titlesOf(page.options), titlesOf(positions), `${count} stanowisk, limit ${cap}`);
  }
});

test('zmiany między porcjami nie gubią ani nie powtarzają stanowisk', async () => {
  const positions = many(30);
  let reads = 0;
  const page = await render({
    positions: [...positions], cap: 10,
    onRead(query, tables) {
      if (!isOptions(query)) return;
      reads += 1;
      // Po pierwszej porcji ktoś archiwizuje stanowisko już odczytane, po drugiej ktoś dodaje nowe najnowsze.
      if (reads === 1) tables.positions = tables.positions.map(p => (p.id === [...positions].sort((a, b) => (a.id < b.id ? -1 : 1))[0].id ? { ...p, status: 'archived' } : p));
      if (reads === 2) tables.positions = [position(-1), ...tables.positions];
    },
  });
  assert.ok(reads > 2);
  const got = page.options.map(p => p.id);
  assert.equal(new Set(got).size, got.length, 'bez powtórzeń');
  assert.deepEqual(positions.filter(p => !got.includes(p.id)), [], 'bez luk');
});

test('błąd odczytu jest zgłaszany, a nie pokazany jako pusta lista', async () => {
  const positions = many(60);
  const recruitments = [recruitment(1, positions[55].id)];
  for (const role of ['owner', 'recruiter'])
    await assert.rejects(render({ role, positions, recruitments, fail: isOptions }), READ_ERROR, `lista do formularza (${role})`);
  let reads = 0;
  await assert.rejects(render({ positions, cap: 20, fail: q => isOptions(q) && ++reads === 2 }), READ_ERROR, 'druga porcja');
  for (const [role] of ROLES)
    await assert.rejects(render({ role, positions, recruitments, fail: isTitles }), READ_ERROR, `tytuły rekrutacji (${role})`);
});

test('dane innej firmy nie trafiają do formularza ani tytułów; formularz dostaje tylko id i tytuł', async () => {
  const foreign = Array.from({ length: 60 }, (_, n) => position(n, 'active', ids.other));
  const own = [...many(50, 'archived'), position(50)];
  const page = await render({
    positions: [...foreign, ...own],
    recruitments: [recruitment(1, foreign[55].id), recruitment(2, foreign[0].id, ids.other)],
  });
  assert.deepEqual(page.options, [{ id: own[50].id, title: own[50].title }]);
  assert.deepEqual(page.titles, ['Stanowisko']);
  assert.ok(!page.html.includes('Obce'));
  for (const query of page.log.filter(q => q.name === 'positions'))
    assert.ok(query.filters.some(([op, column, value]) => op === 'eq' && column === 'company_id' && value === ids.company), 'filtr firmy');
});
