// SC-008e / issue #1082: strona rekrutacji pokazuje, kto jest teraz na shortliście, z linkami do analizy i zadań.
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
const SHORTLIST = 'recruitment_shortlist_entries';
const FAILED = '<p role="alert">Nie udało się wczytać shortlisty — odśwież stronę.</p>';
const EMPTY = 'Nikogo nie ma teraz na shortliście.';
const HINT = ' Osobę dodasz na ekranie „Preselekcja AI” przy jej nazwisku, po zatwierdzeniu analizy CV.';
const finishedNote = count => `<p>Zgłoszenia zakończone lub wycofane na tej liście: ${count}. Tym osobom nie można już wydać dostępu do testu.</p>`;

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
        const failure = fail(spec);
        if (failure) return failure === true ? { data: null, error: { code: 'XX000', message: 'SEKRET' } } : failure;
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

async function render({ role = 'owner', pairs = [], entries = [], ...options }) {
  const tables = {
    companies: [{ id: ids.company, name: 'Firma próbna', owner_id: ids.owner }, { id: ids.other, name: 'Obca', owner_id: ids.owner }],
    company_members: ['recruiter', 'viewer'].map(r => ({ company_id: ids.company, user_id: ids[r], role: r })),
    recruitments: [{ id: ids.recruitment, company_id: ids.company, name: 'Analityk danych', position_id: ids.position, status: 'open' }],
    positions: [{ id: ids.position, company_id: ids.company, status: 'active' }],
    applications: pairs.map(p => p.application),
    candidates: pairs.map(p => p.candidate),
    assessment_stages: [{ id: uuid('7', 1), company_id: ids.company, recruitment_id: ids.recruitment, sequence: 1, name: 'Rozmowa próbna', description: null }],
    [SHORTLIST]: entries,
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
  const section = html.match(/<h2 id="shortlista">([^<]*)<\/h2>([\s\S]*?)<h2 id="preselekcja">/);
  assert.ok(section, 'sekcja shortlisty');
  // Reszta strony jest zawsze: pełna lista kandydatów i etapy.
  const list = html.match(/<h2 id="candidates">Kandydaci w rekrutacji<\/h2>(?:<ul>([\s\S]*?)<\/ul>|<p>)/);
  assert.equal([...(list[1] ?? '').matchAll(/<li>/g)].length, pairs.filter(p => p.application.company_id === ids.company && p.application.recruitment_id === ids.recruitment).length);
  assert.ok(html.includes('Rozmowa próbna') && !html.includes('SEKRET') && !html.includes('poufne@'));
  return { html, log, title: section[1], body: section[2], rows: [...section[2].matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1]) };
}

let entryNumber = 0;
const entry = (p, removed_at = null) => ({ id: uuid('f', ++entryNumber), company_id: p.application.company_id,
  recruitment_id: p.application.recruitment_id, application_id: p.application.id, removed_at });
const withStatus = (n, status) => { const p = pair(n); p.application.status = status; return p; };
const open = count => Array.from({ length: count }, (_, n) => withStatus(n, n % 2 ? 'new' : 'in_progress'));
function row({ application, candidate }) {
  const base = `/dashboard/${ids.company}`;
  const link = (path, label) => `<a href="${base}/recruitments/${ids.recruitment}/applications/${application.id}/${path}">${label}</a>`;
  return `<a href="${base}/candidates/${candidate.id}">${candidate.first_name} ${candidate.last_name}</a> — ${withdrawal.applicationStatuses[application.status]} · `
    + [link('screening', 'Analiza CV i shortlista'), link('exercises', 'Zadania')].join(' · ');
}
const expected = pairs => [...pairs].sort((a, b) => (a.application.id < b.application.id ? -1 : 1)).map(row);
const reads = log => log.filter(q => q.name === SHORTLIST);

test('osoby z shortlisty: liczba, nazwisko, status i linki do analizy i zadań, w każdej roli', async () => {
  const pairs = open(9), on = [pairs[1], pairs[4], pairs[7]];
  for (const role of ROLES) {
    const page = await render({ role, pairs, entries: on.map(p => entry(p)) });
    assert.equal(page.title, 'Shortlista (3)', role);
    assert.deepEqual(page.rows, expected(on), role);
    assert.ok(!page.html.includes('role="alert"') && !page.body.includes('zakończone'), role);
  }
});

test('linki prowadzą do istniejących ekranów', () => {
  for (const path of ['screening', 'exercises'])
    assert.ok(readFileSync(new URL(`../app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/${path}/page.tsx`, import.meta.url), 'utf8'));
});

test('pusta shortlista: jedno zdanie, a wskazówka o dodaniu tylko z prawem edycji', async () => {
  const pairs = open(3);
  for (const role of ROLES) for (const entries of [[], [entry(pairs[0], '2026-12-01T10:00:00Z')]]) {
    const page = await render({ role, pairs, entries });
    assert.equal(page.title, 'Shortlista (0)', role);
    assert.equal(page.body, `<p>${EMPTY}${role === 'viewer' ? '' : HINT}</p>`, role);
  }
});

test('usunięcie i ponowne dodanie: liczy się tylko wpis bez daty usunięcia, a osoba jest na liście raz', async () => {
  const pairs = open(4), [gone, back, stays] = pairs;
  const day = n => `2026-12-0${n}T10:00:00Z`;
  const entries = [entry(gone, day(1)), entry(gone, day(3)), entry(back, day(1)), entry(back, day(2)), entry(back), entry(stays)];
  for (const order of [entries, [...entries].reverse()]) {
    const page = await render({ pairs, entries: order });
    assert.equal(page.title, 'Shortlista (2)');
    assert.deepEqual(page.rows, expected([back, stays]));
  }
});

test('kilkaset osób, także gdy API oddaje mniej wierszy, niż prosimy; bez listy id w adresie', async () => {
  for (const [count, cap] of [[450, 1000], [450, 60], [1203, 1000]]) {
    const pairs = open(count), on = pairs.filter((_, n) => n % 7 !== 0);
    // Historia usunięć dłuższa niż limit API nie wypycha obecnych wpisów.
    const removed = pairs.flatMap(p => [entry(p, '2026-12-01T10:00:00Z'), entry(p, '2026-12-02T10:00:00Z')]);
    const page = await render({ pairs, cap, entries: [...removed, ...on.map(p => entry(p))] });
    assert.equal(page.title, `Shortlista (${on.length})`, `${count}, limit ${cap}`);
    assert.deepEqual(page.rows, expected(on), `${count}, limit ${cap}`);
    assert.ok(reads(page.log).every(q => !q.filters.some(([op]) => op === 'in')));
  }
});

test('nieudany odczyt, także dalszej porcji: komunikat zamiast liczby i listy, reszta strony zostaje', async () => {
  const pairs = open(30), entries = pairs.slice(0, 25).map(p => entry(p));
  for (const role of ROLES) for (const failure of [true, { data: null, error: null }]) for (const at of [1, 2, 4]) {
    let seen = 0;
    const page = await render({ role, pairs, entries, cap: 10, fail: q => q.name === SHORTLIST && ++seen === at && failure });
    assert.equal(seen, at, 'po błędzie nie czytamy dalej');
    assert.equal(page.title, 'Shortlista', role);
    assert.equal(page.body, FAILED, role);
    assert.ok(!page.html.includes(EMPTY), role);
  }
});

test('wpis osoby, której nie ma na liście kandydatów strony: komunikat, a nie krótsza shortlista', async () => {
  const pairs = open(5);
  const page = await render({ pairs, entries: [entry(pairs[0]), entry(pair(77))] });
  assert.deepEqual([page.title, page.body], ['Shortlista', FAILED]);
});

test('wycofani i zakończeni zostają widoczni ze statusem i zdaniem, że testu nie można im już wydać', async () => {
  const pairs = ['new', 'withdrawn', 'rejected', 'hired', 'in_progress'].map((status, n) => withStatus(n, status));
  for (const role of ROLES) {
    const page = await render({ role, pairs, entries: pairs.map(p => entry(p)) });
    assert.equal(page.title, 'Shortlista (5)');
    assert.deepEqual(page.rows, expected(pairs));
    assert.ok(page.body.includes('— Wycofany ·') && page.body.endsWith(finishedNote(3)), role);
  }
});

test('shortlista innej firmy i innej rekrutacji nie trafia na stronę; odczyt ma filtr firmy i rekrutacji', async () => {
  const own = open(12), on = own.slice(0, 5);
  const foreign = many(20, { company: ids.other, base: 0x200000 });
  const elsewhere = many(20, { recruitment: ids.second, base: 0x300000 });
  for (const role of ROLES) {
    const page = await render({ role, cap: 7, pairs: [...foreign, ...elsewhere, ...own], entries: [...foreign, ...elsewhere, ...on].map(p => entry(p)) });
    assert.deepEqual(page.rows, expected(on), role);
    for (const query of reads(page.log)) {
      assert.equal(query.columns, 'application_id');
      for (const [column, value] of [['company_id', ids.company], ['recruitment_id', ids.recruitment]])
        assert.ok(query.filters.some(f => f[0] === 'eq' && f[1] === column && f[2] === value), column);
      assert.ok(query.filters.some(f => f[0] === 'is' && f[1] === 'removed_at' && f[2] === null));
    }
  }
});
