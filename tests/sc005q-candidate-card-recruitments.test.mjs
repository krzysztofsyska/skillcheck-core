// SC-005q / issue #798: karta kandydata nazywa każdą rekrutację kandydata i proponuje każdą otwartą także wtedy,
// gdy firma ma więcej rekrutacji, niż zwraca jedna odpowiedź API.
// Strona i lib/company-access.ts (role) działają naprawdę; klient bazy, nawigacja i formularz są atrapami.
// Atrapa klienta stosuje filtry, sortowanie, zakres i limit wierszy API. Dane fikcyjne.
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
import * as withdrawal from '../lib/application-withdrawal.ts';

const PAGE = 'app/dashboard/[companyId]/candidates/[candidateId]/page.tsx';
const LIB = '../../../../../lib/';
const uuid = (prefix, n) => `${prefix}${n.toString(16).padStart(7, '0')}-1111-4222-8333-444444444444`;
const ids = {
  company: uuid('a', 1), other: uuid('a', 2), owner: uuid('9', 1), recruiter: uuid('9', 2), viewer: uuid('9', 3),
  candidate: uuid('c', 1), otherCandidate: uuid('c', 2),
};
const ROLES = ['owner', 'recruiter', 'viewer'];
const READ_ERROR = /Nie udało się wczytać rekrutacji\./;
const POSITIONS_ERROR = 'Nie udało się wczytać stanowisk, więc nie można teraz przypisać kandydata. Odśwież stronę.';
const EMPTY = 'Kandydat nie jest jeszcze przypisany do rekrutacji.';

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
      const spec = { name, filters: [], orders: [], offset: 0, limit: Infinity };
      const run = () => {
        assert.ok(log.length < 400, 'odczyt nie może się zapętlić');
        log.push(spec);
        if (fail(spec)) return { data: null, error: { code: 'XX000', message: 'awaria' } };
        const tests = { eq: (a, b) => a === b, gt: (a, b) => a > b, in: (a, b) => b.includes(a) };
        const all = (tables[name] ?? []).filter(row => spec.filters.every(([op, column, value]) => tests[op](row[column], value)));
        all.sort((a, b) => {
          for (const [column, ascending] of spec.orders)
            if (a[column] !== b[column]) return (a[column] < b[column] ? -1 : 1) * (ascending ? 1 : -1);
          return 0;
        });
        const columns = spec.columns === '*' ? null : spec.columns.split(',').map(c => c.trim());
        const data = all.slice(spec.offset, spec.offset + Math.min(spec.limit, cap))
          .map(row => (columns ? Object.fromEntries(columns.map(c => [c, row[c]])) : { ...row }));
        onRead(spec, tables);
        return { data, error: null };
      };
      const query = {
        select(columns) { spec.columns = columns; return query; },
        order(column, options) { spec.orders.push([column, options?.ascending !== false]); return query; },
        limit(n) { spec.limit = n; return query; },
        range(from, to) { spec.offset = from; spec.limit = to - from + 1; return query; },
        async maybeSingle() { const r = run(); return { ...r, data: r.data?.[0] ?? null }; },
        then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
      };
      for (const op of ['eq', 'gt', 'in']) query[op] = (column, value) => { spec.filters.push([op, column, value]); return query; };
      return query;
    },
  };
}

const RECRUITMENT_STATUSES = ['open', 'draft', 'paused', 'closed'];
const APPLICATION_STATUSES = Object.keys(withdrawal.applicationStatuses);
const NOTE = { paused: ' (rekrutacja wstrzymana)', closed: ' (rekrutacja zamknięta)' };
// Rekrutacja nr n ze swoim stanowiskiem i zgłoszeniem kandydata. Id są przemieszane: ich kolejność nie jest kolejnością
// dat. Trzy kolejne rekrutacje mają tę samą datę, a co siódma jest na zarchiwizowane stanowisko.
const item = (n, { company = ids.company, candidate = ids.candidate, base = 0 } = {}) => {
  const recruitment = {
    id: uuid('b', base + ((n * 7919) % 65536)), company_id: company, name: `${company === ids.company ? 'Rekrutacja' : 'Obca'} nr ${base + n}`,
    status: RECRUITMENT_STATUSES[n % 4], position_id: uuid('d', base + n),
    created_at: new Date(Date.UTC(2027, 0, 1) + Math.floor(n / 3) * 60000).toISOString(),
  };
  return {
    recruitment,
    position: { id: recruitment.position_id, company_id: company, status: n % 7 === 6 ? 'archived' : 'active' },
    application: {
      id: uuid('e', base + ((n * 104729) % 65536)), company_id: company, recruitment_id: recruitment.id, candidate_id: candidate,
      status: APPLICATION_STATUSES[n % APPLICATION_STATUSES.length],
    },
  };
};
const many = (count, options) => Array.from({ length: count }, (_, n) => item(n, options));

async function render({ role = 'owner', items = [], ...options }) {
  const tables = {
    companies: [{ id: ids.company, name: 'Firma próbna', owner_id: ids.owner }, { id: ids.other, name: 'Obca', owner_id: ids.owner }],
    company_members: ['recruiter', 'viewer'].map(r => ({ company_id: ids.company, user_id: ids[r], role: r })),
    candidates: [{ id: ids.candidate, company_id: ids.company, first_name: 'Anna', last_name: 'Nowak', email: null, phone: null }],
    recruitments: items.map(i => i.recruitment),
    positions: items.map(i => i.position),
    applications: items.map(i => i.application),
  };
  const log = [];
  const forms = [];
  const access = load('lib/company-access.ts', {
    'next/navigation': { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } },
    './supabase/server': { createClient: async () => fakeClient(tables, options, ids[role], log) },
  });
  const page = load(PAGE, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [LIB + 'company-access']: access,
    [LIB + 'application-withdrawal']: withdrawal,
    [LIB + 'recruitment-status']: recruitmentStatus,
    [LIB + 'screening-closed']: screeningClosed,
    '../forms': { CandidateDetailsForm: () => null, AssignmentForm: props => { forms.push(props); return null; } },
  }).default;
  const html = renderToStaticMarkup(await page({
    params: Promise.resolve({ companyId: ids.company, candidateId: ids.candidate }),
  })).replace(/<!-- -->/g, '');
  const list = html.match(/<h2>Rekrutacje kandydata<\/h2>(?:<ul>([\s\S]*?)<\/ul>|<p>)/);
  assert.ok(list, 'sekcja rekrutacji kandydata');
  return {
    html, log, forms,
    rows: [...(list[1] ?? '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1]),
    offered: forms.flatMap(f => f.recruitments.map(r => r.id)),
  };
}

// Pełna treść wiersza, taka sama jak przed zmianą.
function row({ application: a, recruitment: r }, canEdit) {
  const base = `/dashboard/${ids.company}`;
  return `<a href="${base}/recruitments/${r.id}">${r.name}</a>${NOTE[r.status] ?? ''} — ${withdrawal.applicationStatuses[a.status]}`
    + ` · <a href="${base}/recruitments/${r.id}/applications/${a.id}/report">Raport kandydata</a>`
    + (canEdit && withdrawal.withdrawalStage(a.status) === 'open'
      ? ` · <a href="${base}/candidates/${ids.candidate}/withdrawal/${a.id}">Kandydat się wycofał</a>` : '');
}
const expectedRows = (items, role = 'owner') => [...items]
  .sort((a, b) => (a.application.id < b.application.id ? -1 : 1)).map(i => row(i, role !== 'viewer'));
// Od najnowszej; przy równej dacie po id.
const expectedOffer = (items, role = 'owner') => (role === 'viewer' ? [] : items)
  .filter(i => ['open', 'draft'].includes(i.recruitment.status) && i.position.status !== 'archived').map(i => i.recruitment)
  .sort((a, b) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? 1 : -1) : a.id < b.id ? -1 : 1)).map(r => r.id);
const reads = (log, name) => log.filter(q => q.name === name);

test('0, 1, 51 i 1200 rekrutacji: każda nazwana i każda otwarta proponowana, w stałej kolejności, w każdej roli', async () => {
  for (const count of [0, 1, 51, 1200]) {
    const items = many(count);
    for (const role of ROLES) for (const order of [items, [...items].reverse()]) {
      const page = await render({ role, items: order });
      const where = `${count} rekrutacji, ${role}`;
      assert.deepEqual(page.rows, expectedRows(items, role), where);
      assert.deepEqual(page.offered, expectedOffer(items, role), where);
      assert.equal(page.html.includes(EMPTY), count === 0, `komunikat o braku (${where})`);
    }
  }
});

test('najstarsza z 1200 rekrutacji ma nazwę i dopisek, a najstarsza otwarta jest proponowana', async () => {
  const items = many(1200);
  // Kandydat jest tylko w trzeciej najstarszej rekrutacji (wstrzymanej).
  const page = await render({ items: items.map((i, n) => (n === 2 ? i : { ...i, application: { ...i.application, candidate_id: ids.otherCandidate } })) });
  assert.deepEqual(page.rows, [row(items[2], true)]);
  assert.ok(page.rows[0].includes('>Rekrutacja nr 2</a> (rekrutacja wstrzymana)'));
  assert.ok(page.offered.includes(items[0].recruitment.id));
});

test('limit wierszy API mniejszy niż porcja nie ukrywa rekrutacji, zgłoszeń ani stanowisk', async () => {
  for (const [count, cap] of [[51, 7], [450, 20], [450, 99], [1200, 100]]) {
    const items = many(count);
    const page = await render({ items, cap });
    assert.deepEqual(page.rows, expectedRows(items), `${count} rekrutacji, limit ${cap}`);
    assert.deepEqual(page.offered, expectedOffer(items), `${count} rekrutacji, limit ${cap}`);
  }
});

test('nieudana druga porcja rekrutacji albo zgłoszeń to dotychczasowy błąd, a nie krótsza lista', async () => {
  const items = many(120);
  for (const role of ROLES) for (const table of ['recruitments', 'applications']) {
    let seen = 0;
    await assert.rejects(render({ role, items, cap: 60, fail: q => q.name === table && ++seen === 2 }), READ_ERROR, `${table}, ${role}`);
    assert.equal(seen, 2, `${table}: błąd w drugiej porcji (${role})`);
  }
});

test('nieudany dalszy odczyt stanowisk ukrywa tylko formularz, z dotychczasowym zdaniem', async () => {
  const items = many(120);
  let seen = 0;
  const page = await render({ items, cap: 20, fail: q => q.name === 'positions' && ++seen === 2 });
  assert.ok(seen >= 2);
  assert.equal(page.forms.length, 0);
  assert.ok(page.html.includes(POSITIONS_ERROR));
  assert.deepEqual(page.rows, expectedRows(items));
});

test('niewidoczne stanowisko: jego rekrutacja nie jest proponowana, pozostałe są', async () => {
  const items = many(51);
  const hidden = items.map((i, n) => (n === 0 ? { ...i, position: { ...i.position, company_id: ids.other } } : i));
  const page = await render({ items: hidden, cap: 7 });
  assert.deepEqual(page.offered, expectedOffer(items).filter(id => id !== items[0].recruitment.id));
});

test('rekrutacja dodana między porcjami nie gubi ani nie powtarza pozostałych', async () => {
  const items = many(30);
  let seen = 0;
  const page = await render({
    items, cap: 10,
    onRead(query, tables) {
      if (query.name !== 'recruitments' || ++seen !== 1) return;
      tables.recruitments = [{ ...item(0, { base: 0x100000 }).recruitment, created_at: '2028-01-01T00:00:00.000Z' }, ...tables.recruitments];
    },
  });
  assert.ok(seen > 2);
  assert.deepEqual(page.rows, expectedRows(items));
  assert.deepEqual(page.offered, expectedOffer(items));
});

test('dane innej firmy i innego kandydata nie trafiają na kartę; odczyty mają filtr firmy i te same kolumny', async () => {
  const own = many(51);
  // Zgłoszenia innej firmy z tym samym id kandydata oraz inny kandydat w tej samej firmie i tych samych rekrutacjach.
  const foreign = many(60, { company: ids.other, base: 0x200000 });
  const others = own.map((i, n) => ({ ...i.application, id: uuid('e', 0x300000 + n), candidate_id: ids.otherCandidate }));
  for (const role of ROLES) {
    const items = [...foreign, ...own];
    const page = await render({ role, items: [...items, ...others.map(application => ({ application, recruitment: { company_id: '' }, position: { company_id: '' } }))], cap: 20 });
    assert.deepEqual(page.rows, expectedRows(own, role), role);
    assert.deepEqual(page.offered, expectedOffer(own, role), role);
    assert.ok(!page.html.includes('Obca'));
    for (const name of ['recruitments', 'applications', 'positions']) for (const query of reads(page.log, name))
      assert.ok(query.filters.some(([op, column, value]) => op === 'eq' && column === 'company_id' && value === ids.company), `${name}: filtr firmy`);
    assert.deepEqual([...new Set(reads(page.log, 'recruitments').map(q => q.columns))], ['id,name,status,position_id']);
  }
});
