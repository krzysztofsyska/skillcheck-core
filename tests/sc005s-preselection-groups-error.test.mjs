// SC-005s (issue #807): strona rekrutacji mówi, że nie udało się odczytać wyników preselekcji, zamiast
// twierdzić, że ich nie ma i prosić o wgranie paczki CV.
// Strona, bulk/groups.tsx, lib/company-access.ts (role) i lib/preselection-currency.ts działają naprawdę;
// atrapami są klient bazy, nawigacja, formularze etapów, akcja przenoszenia i przycisk zapisu. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as cvBulk from '../lib/cv-bulk.ts';
import * as currency from '../lib/preselection-currency.ts';
import * as recruitmentStatus from '../lib/recruitment-status.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as shortlistTestStates from '../lib/shortlist-test-states.ts';
import * as withdrawal from '../lib/application-withdrawal.ts';

const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const LIB = '../../../../../lib/';
const uuid = (prefix, n) => `${prefix}${n.toString(16).padStart(7, '0')}-1111-4222-8333-444444444444`;
const ids = {
  company: uuid('a', 1), owner: uuid('9', 1), recruiter: uuid('9', 2), viewer: uuid('9', 3),
  recruitment: uuid('b', 1), position: uuid('d', 1),
};
const ROLES = ['owner', 'recruiter', 'viewer'];
const FAILED = '<p role="alert">Nie udało się wczytać wyników preselekcji — odśwież stronę.</p>';
const EMPTY = '<p>Brak wyników automatycznej preselekcji. Wgraj paczkę CV, aby system przygotował grupy.</p>';
const SECRET = 'SEKRET: relation private.preselection does not exist';
const PEOPLE = [['Celina', 'Przykładowa', 'passed', 71], ['Zenon', 'Próbny', 'rejected', 42]].map(([first, last, group, score], n) => ({
  application: uuid('e', n + 1), candidate: uuid('c', n + 1), analysis: uuid('f', n + 1), first, last, group, score,
}));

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

const groupRows = PEOPLE.map(p => ({ application_id: p.application, candidate_id: p.candidate, candidate_name: `${p.first} ${p.last}`,
  has_phone: true, group_key: p.group, source: 'auto', raw_score: p.score, coverage: 0.9, updated_at: '2026-12-01T10:00:00Z',
  application_status: 'new', analysis_id: p.analysis }));
const ranking = PEOPLE.map(p => ({ application_id: p.application, analysis_id: p.analysis, eligibility_reason: 'eligible' }));

/** groups: odpowiedź get_preselection_groups; rankingFails: nieudany odczyt rankingu. */
async function render({ role = 'owner', groups = { data: groupRows, error: null }, rankingFails = false }) {
  const tables = {
    companies: [{ id: ids.company, name: 'Firma próbna', owner_id: ids.owner }],
    company_members: ['recruiter', 'viewer'].map(r => ({ company_id: ids.company, user_id: ids[r], role: r })),
    recruitments: [{ id: ids.recruitment, company_id: ids.company, name: 'Analityk danych', position_id: ids.position, status: 'open' }],
    positions: [{ id: ids.position, company_id: ids.company, status: 'active' }],
    applications: PEOPLE.map(p => ({ id: p.application, company_id: ids.company, recruitment_id: ids.recruitment, candidate_id: p.candidate, status: 'new' })),
    candidates: PEOPLE.map(p => ({ id: p.candidate, company_id: ids.company, first_name: p.first, last_name: p.last })),
    recruitment_shortlist_entries: [],
    assessment_stages: [{ id: uuid('7', 1), company_id: ids.company, recruitment_id: ids.recruitment, sequence: 1, name: 'Rozmowa próbna', description: null }],
  };
  const rpcs = [];
  const query = run => {
    const filters = [];
    let from = 0, to = Infinity;
    const chain = {
      select: () => chain, order: () => chain,
      eq(column, value) { filters.push(row => row[column] === value); return chain; },
      gt(column, value) { filters.push(row => row[column] > value); return chain; },
      is(column, value) { filters.push(row => (row[column] ?? null) === value); return chain; },
      in(column, values) { filters.push(row => values.includes(row[column])); return chain; },
      limit(n) { to = n - 1; return chain; },
      range(a, b) { from = a; to = b; return chain; },
      async maybeSingle() { const r = await chain; return { ...r, data: r.data?.[0] ?? null }; },
      then(resolve, reject) {
        return Promise.resolve().then(() => run(rows => rows.filter(row => filters.every(f => f(row))).slice(from, to + 1))).then(resolve, reject);
      },
    };
    return chain;
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: ids[role] } } }) },
    from: name => query(cut => ({ data: structuredClone(cut(tables[name])), error: null })),
    rpc(name) {
      rpcs.push(name);
      if (name === 'get_preselection_groups') return query(() => structuredClone(groups));
      assert.equal(name, 'get_screening_ranking');
      return query(cut => rankingFails ? { data: null, error: { code: 'XX000', message: SECRET } } : { data: cut(ranking), error: null });
    },
  };
  const link = { default: props => createElement('a', { href: props.href }, props.children) };
  const access = load('lib/company-access.ts', {
    'next/navigation': { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } },
    './supabase/server': { createClient: async () => client },
  });
  const bulkGroups = load(DIR + 'bulk/groups.tsx', {
    'next/link': link,
    '../../../../../../lib/cv-bulk': cvBulk,
    '../../../../../components/submit-button': { SubmitButton: () => null },
    './actions': { movePreselectionGroup: async () => ({}) },
  });
  const page = load(DIR + 'page.tsx', {
    'next/link': link,
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [LIB + 'company-access']: access,
    [LIB + 'application-withdrawal']: withdrawal,
    [LIB + 'recruitment-status']: recruitmentStatus,
    [LIB + 'screening-closed']: screeningClosed,
    [LIB + 'shortlist-test-states']: shortlistTestStates,
    [LIB + 'preselection-currency']: currency,
    [LIB + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => false },
    './assessment-forms': { StageForm: () => null, StageControls: () => null },
    './recruitment-forms': { RecruitmentNameForm: () => null, RecruitmentStatusForm: () => null },
    './bulk/groups': bulkGroups,
  }).default;
  const html = renderToStaticMarkup(await page({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment }),
  })).replace(/<!-- -->/g, '');
  const section = html.match(/<h2 id="preselekcja">Wyniki preselekcji \(grupy\)<\/h2>([\s\S]*?)<h2 id="candidates">/);
  assert.ok(section, 'sekcja preselekcji');
  return { html, section: section[1], rpcs };
}

// Reszta strony: kandydaci, etapy i linki.
function assertRestOfPage(html, label) {
  const base = `/dashboard/${ids.company}/recruitments/${ids.recruitment}`;
  for (const p of PEOPLE) {
    assert.ok(html.includes(`<a href="/dashboard/${ids.company}/candidates/${p.candidate}">${p.first} ${p.last}</a>`), label);
    assert.ok(html.includes(`href="${base}/applications/${p.application}/report"`), label);
  }
  assert.ok(html.includes('<strong>1. Rozmowa próbna</strong>'), label);
  for (const path of ['interview-guide', 'exercises', 'diagnostyka', 'bulk', 'report'])
    assert.ok(html.includes(`href="${base}/${path}"`), `${label}: ${path}`);
}

for (const [name, groups] of [
  ['błąd odczytu grup', { data: null, error: { code: 'XX000', message: SECRET } }],
  ['brak danych bez błędu', { data: null, error: null }],
]) {
  test(`${name}: jedno zdanie o nieudanym odczycie, reszta strony bez zmian, w każdej roli`, async () => {
    for (const role of ROLES) {
      const page = await render({ role, groups });
      assert.equal(page.section, FAILED, role);
      for (const text of ['Brak wyników', 'Wgraj paczkę', 'SEKRET']) assert.ok(!page.html.includes(text), `${role}: ${text}`);
      assert.deepEqual(page.rpcs, ['get_preselection_groups'], `${role}: bez odczytu rankingu`);
      assertRestOfPage(page.html, role);
    }
  });
}

test('naprawdę pusta lista: tekst jak dotąd, w każdej roli', async () => {
  for (const role of ROLES) {
    const page = await render({ role, groups: { data: [], error: null } });
    assert.equal(page.section, EMPTY, role);
    assert.ok(!page.html.includes('role="alert"'), role);
    assertRestOfPage(page.html, role);
  }
});

test('grupy są: nazwiska w grupach, punkty i brak komunikatu o błędzie; przenoszenie tylko z prawem edycji', async () => {
  for (const role of ROLES) {
    const { html, section } = await render({ role });
    for (const p of PEOPLE) {
      const group = section.match(new RegExp(`<section aria-label="${cvBulk.groupLabel[p.group]}">[\\s\\S]*?</section>`))?.[0];
      assert.ok(group?.includes(`>${p.first} ${p.last}</a>`) && group.includes(`${p.score} pkt`), `${role}: ${p.last}`);
    }
    assert.ok(!html.includes('role="alert"') && !section.includes(cvBulk.groupStateNotice.stale), role);
    assert.equal(section.includes('<summary>Przenieś</summary>'), role !== 'viewer', role);
    assertRestOfPage(html, role);
  }
});

test('nieudany odczyt rankingu: grupy widoczne i wszystkie nieaktualne, bez komunikatu o błędzie grup', async () => {
  for (const role of ROLES) {
    const { html, section } = await render({ role, rankingFails: true });
    for (const p of PEOPLE) assert.ok(section.includes(`>${p.first} ${p.last}</a>`), role);
    assert.equal(section.split(cvBulk.groupStateNotice.stale).length - 1, PEOPLE.length, role);
    assert.ok(!section.includes(' pkt') && !html.includes('role="alert"') && !html.includes('SEKRET'), role);
    assertRestOfPage(html, role);
  }
});
