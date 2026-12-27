// SC-005o / issue #790: panel firmy — strony listy stanowisk i listy rekrutacji, niezależne od siebie.
// Strona panelu i lib/company-access.ts (role) działają naprawdę; klient bazy, nawigacja i formularze są atrapami.
// Atrapa klienta stosuje filtry, sortowanie, limit/range, limit wierszy API i błąd 416. Dane fikcyjne.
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
const ROLES = ['owner', 'recruiter', 'viewer'];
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
function fakeClient(tables, { cap = 1000, fail = () => false }, userId, log) {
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
        // PostgREST: przy proszeniu o liczbę wierszy zakres za końcem to błąd 416, bez niej — pusta lista.
        if (spec.count && spec.from > all.length) return { data: null, count: null, error: { code: 'PGRST103', message: 'Requested range not satisfiable' } };
        const columns = spec.columns === '*' ? null : spec.columns.split(',').map(c => c.trim());
        const data = all.slice(spec.from, Math.min(spec.to + 1, spec.from + cap))
          .map(row => (columns ? Object.fromEntries(columns.map(c => [c, row[c]])) : { ...row }));
        return { data, error: null, count: spec.count ? all.length : null };
      };
      const query = {
        select(columns, options) { spec.columns = columns; spec.count = options?.count; return query; },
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

// Wiersz n: im większe n, tym starszy. Id nie idą w kolejności dat.
const row = (kind, n, company = ids.company, created_at = new Date(Date.UTC(2027, 0, 1) - n * 60_000).toISOString()) => ({
  id: uuid({ positions: 'd', recruitments: 'b' }[kind], ((n * 7919) % 65536) + (company === ids.company ? 0 : 65536)), company_id: company,
  title: `${company === ids.company ? 'Stanowisko' : 'Obce stanowisko'} nr ${n}`, name: `${company === ids.company ? 'Rekrutacja' : 'Obca rekrutacja'} nr ${n}`,
  position_id: null, status: kind === 'positions' ? 'active' : 'open', created_at,
});
const many = (kind, count, ...rest) => Array.from({ length: count }, (_, n) => row(kind, n, ...rest));
const LISTS = [
  { kind: 'positions', param: 'positionsPage', label: 'title', nav: 'Strony stanowisk', copy: 'Ostatnie 50 stanowisk.', empty: 'Nie masz jeszcze stanowisk', beyond: 'Brak stanowisk na tej stronie.', anchor: 'stanowiska' },
  { kind: 'recruitments', param: 'recruitmentsPage', label: 'name', nav: 'Strony rekrutacji', copy: 'Ostatnie 50 rekrutacji.', empty: 'Brak rekrutacji. Utwórz', beyond: 'Brak rekrutacji na tej stronie.', anchor: 'rekrutacje' },
];

// `search` to adres z linku („?…#…”) albo gotowy obiekt parametrów; bez niego strona nie dostaje searchParams.
async function render({ role = 'owner', positions = [], recruitments = [], search, ...options }) {
  const tables = {
    companies: [{ id: ids.company, name: 'Firma próbna', owner_id: ids.owner }, { id: ids.other, name: 'Obca', owner_id: ids.owner }],
    company_members: ['recruiter', 'viewer'].map(r => ({ company_id: ids.company, user_id: ids[r], role: r })),
    positions, recruitments, candidates: [], company_profiles: [],
  };
  const log = [];
  const access = load('lib/company-access.ts', {
    'next/navigation': { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } },
    './supabase/server': { createClient: async () => fakeClient(tables, options, ids[role], log) },
  });
  const page = load(COMPANY_PAGE, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    '../../../lib/company-access': access,
    '../../../lib/white-label-flag': { whiteLabelEnabled: () => false },
    '../../../lib/recruitment-status': recruitmentStatus,
    './forms': { ProfileForm: () => null, RecruitmentForm: () => null },
  }).default;
  const params = typeof search === 'string' ? Object.fromEntries(new URL(search, 'https://panel.test/').searchParams) : search;
  const html = renderToStaticMarkup(await page({
    params: Promise.resolve({ companyId: ids.company }), ...(params && { searchParams: Promise.resolve(params) }),
  })).replace(/<!-- -->/g, '');
  const links = nav => {
    const inside = html.match(new RegExp(`<nav aria-label="${nav}">(.*?)</nav>`))?.[1] ?? '';
    const href = text => inside.match(new RegExp(`<a href="([^"]*)">[^<]*${text}`))?.[1].replaceAll('&amp;', '&') ?? null;
    return { previous: href('Poprzednia'), next: href('Następna') };
  };
  return {
    html, log,
    positions: [...html.matchAll(/<a href="[^"]*\/positions\/[^"]*-[^"]*">([^<]*)<\/a><span/g)].map(m => m[1]),
    recruitments: [...html.matchAll(/<a href="[^"]*\/recruitments\/[^"]*">([^<]*)<\/a><span/g)].map(m => m[1]),
    titles: [...html.matchAll(/<a href="[^"]*\/recruitments\/[^"]*">[^<]*<\/a><span class="badge">[^<]*<\/span><p>([^<]*)<\/p>/g)].map(m => m[1]),
    links: Object.fromEntries(LISTS.map(l => [l.kind, links(l.nav)])),
  };
}
// Przejście całej listy linkami „Następna”, od pierwszej strony.
async function walk(kind, options) {
  const pages = [];
  for (let search; ;) {
    const page = await render({ ...options, search });
    pages.push(page);
    assert.ok(pages.length < 10, 'linki nie mogą się zapętlić');
    search = page.links[kind].next;
    if (!search) return pages;
  }
}

for (const list of LISTS) {
  const { kind } = list;
  const labels = rows => rows.map(r => r[list.label]);

  test(`${kind}: wiersz 51 da się otworzyć z panelu w każdej roli`, async () => {
    const rows = many(kind, 51);
    for (const role of ROLES) {
      const pages = await walk(kind, { role, [kind]: rows });
      assert.deepEqual(pages.map(p => p[kind]), [labels(rows.slice(0, 50)), labels(rows.slice(50))], role);
    }
  });

  test(`${kind}: 0, 50 i 120 wierszy — komplet, linki i opis na każdej stronie`, async () => {
    for (const [count, sizes] of [[0, [0]], [50, [50]], [100, [50, 50]], [120, [50, 50, 20]]]) {
      const rows = many(kind, count);
      const pages = await walk(kind, { [kind]: rows });
      assert.deepEqual(pages.map(p => p[kind].length), sizes, `${count} wierszy`);
      assert.deepEqual(pages.flatMap(p => p[kind]), labels(rows), `${count} wierszy, od najnowszych`);
      pages.forEach((page, n) => {
        assert.equal(page.links[kind].previous !== null, n > 0, `„Poprzednia” na stronie ${n + 1}`);
        assert.equal(page.html.includes(list.copy), n === 0, '„Ostatnie 50” tylko na pierwszej stronie');
        assert.equal(page.html.includes(list.empty), count === 0);
        assert.ok(!page.html.includes(list.beyond));
      });
      for (let n = 1; n < pages.length; n += 1)
        assert.deepEqual((await render({ [kind]: rows, search: pages[n].links[kind].previous }))[kind], pages[n - 1][kind], '„Poprzednia” wraca');
    }
  });

  test(`${kind}: równe daty — stała kolejność według id, bez luk i powtórzeń`, async () => {
    const rows = many(kind, 120, ids.company, '2027-01-01T00:00:00+00:00');
    const expected = labels([...rows].sort((a, b) => (a.id < b.id ? -1 : 1)));
    for (const input of [rows, [...rows].reverse()])
      assert.deepEqual((await walk(kind, { [kind]: input })).flatMap(p => p[kind]), expected);
  });

  test(`${kind}: błędny numer strony pokazuje pierwszą stronę`, async () => {
    const rows = many(kind, 120);
    for (const value of ['0', '-1', 'abc', '', ' 2', '1.5', '2.0', '1e1', '0x2', '02', 'NaN', 'Infinity', '100000000', '9'.repeat(400), ['2'], ['2', '3'], undefined]) {
      const page = await render({ [kind]: rows, search: { [list.param]: value } });
      assert.deepEqual(page[kind], labels(rows.slice(0, 50)), JSON.stringify(value));
      assert.equal(page.links[kind].previous, null);
    }
    assert.deepEqual((await render({ [kind]: rows, search: { [list.param]: '2' } }))[kind], labels(rows.slice(50, 100)));
  });

  test(`${kind}: strona za końcem mówi o pustej stronie, nie o pustej firmie, i prowadzi do pierwszej`, async () => {
    for (const [count, value] of [[50, '2'], [51, '3'], [120, '99999'], [0, '2']]) {
      const page = await render({ [kind]: many(kind, count), search: { [list.param]: value } });
      assert.deepEqual(page[kind], []);
      assert.ok(page.html.includes(list.beyond), `${count} wierszy, strona ${value}`);
      assert.ok(!page.html.includes(list.empty) && !page.html.includes(list.copy));
      assert.equal(page.links[kind].next, null);
      const first = page.html.match(/<a href="([^"]*)">Pierwsza strona<\/a>/)[1].replaceAll('&amp;', '&');
      assert.equal((await render({ [kind]: many(kind, count), search: first }))[kind].length, Math.min(count, 50));
    }
  });

  test(`${kind}: wiersze innej firmy nie są widoczne i nie tworzą następnej strony`, async () => {
    const foreign = many(kind, 120, ids.other);
    for (const role of ROLES) {
      const page = await render({ role, [kind]: [...foreign, ...many(kind, 50)] });
      assert.equal(page[kind].length, 50);
      assert.equal(page.links[kind].next, null);
      const second = await render({ role, [kind]: [...foreign, ...many(kind, 51)], search: { [list.param]: '2' } });
      assert.deepEqual(second[kind], labels([row(kind, 50)]));
      for (const query of [...page.log, ...second.log].filter(q => ['positions', 'recruitments'].includes(q.name)))
        assert.ok(query.filters.some(([op, column, value]) => op === 'eq' && column === 'company_id' && value === ids.company), 'filtr firmy');
    }
  });

  test(`${kind}: błąd odczytu dalszej strony jest zgłaszany`, async () => {
    await assert.rejects(render({ [kind]: many(kind, 60), search: { [list.param]: '2' }, fail: q => q.name === kind && q.from === 50 }), READ_ERROR);
  });
}

test('listy są niezależne: linki jednej zachowują stronę drugiej i prowadzą do swojej listy', async () => {
  const data = { positions: many('positions', 160), recruitments: many('recruitments', 160) };
  for (const [list, other] of [LISTS, [...LISTS].reverse()]) {
    const start = await render({ ...data, search: { [list.param]: '2', [other.param]: '3' } });
    for (const [direction, from] of [['previous', 0], ['next', 100]]) {
      const href = start.links[list.kind][direction];
      assert.ok(href.endsWith('#' + list.anchor) && start.html.includes(`<h2 id="${list.anchor}">`), href);
      const moved = await render({ ...data, search: href });
      assert.deepEqual(moved[list.kind], data[list.kind].slice(from, from + 50).map(r => r[list.label]));
      assert.deepEqual(moved[other.kind], start[other.kind], 'druga lista bez zmian');
    }
    // Błędny numer jednej listy nie cofa drugiej.
    const wrong = await render({ ...data, search: { [list.param]: 'abc', [other.param]: '3' } });
    assert.deepEqual([wrong[list.kind].length, wrong[other.kind]], [50, start[other.kind]]);
  }
});

test('tytuł stanowiska przy rekrutacji nie zależy od strony żadnej z list', async () => {
  const positions = many('positions', 120);
  const recruitments = many('recruitments', 60).map((r, n) => ({ ...r, position_id: positions[(n * 2) % 120].id }));
  for (const positionsPage of ['1', '2', '3', '9'])
    for (const recruitmentsPage of ['1', '2']) {
      const page = await render({ role: 'viewer', positions, recruitments, search: { positionsPage, recruitmentsPage } });
      const shown = recruitments.map((_, n) => `Stanowisko nr ${(n * 2) % 120}`);
      assert.deepEqual(page.titles, recruitmentsPage === '1' ? shown.slice(0, 50) : shown.slice(50));
    }
});
