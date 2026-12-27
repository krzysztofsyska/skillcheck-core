// ROADMAP R2 SC-015c (issue #722): „Historia etapów”, „Historia decyzji”, „Historia edycji notatki”,
// „Oceny z dowodami” i ich historia pokazują czytelnego autora (Ty / nazwa / Członek zespołu N /
// Osoba spoza obecnego zespołu / nie udało się ustalić) zamiast identyfikatora konta. Strony renderowane
// naprawdę; dostęp do firmy i zapytania do bazy są atrapami, a etykiety autora i formaty są prawdziwe.
// Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as entryAuthor from '../lib/entry-author.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';
import * as behavior from '../lib/behavior-assessment.ts';
import * as behaviorGuide from '../lib/behavior-guide.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as assessmentFields from '../lib/assessment-fields.ts';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as step4Database from '../lib/step4-database.ts';
import * as applicationWithdrawal from '../lib/application-withdrawal.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), position: id('f'),
  candidate: id('5'), stage: id('6'), assessment: id('7'), owner: id('1'), recruiter: id('2'), viewer: id('3'), gone: id('4') };
const WINTER = '2027-01-10T10:00:00+00:00';
const SUMMER = '2026-07-10T10:00:00+00:00';
// Czas polski: zima UTC+1 (11:00), lato UTC+2 (12:00); format z lib/polish-date-time (SC-015d, #731).
const WINTER_PL = '10 stycznia 2027 11:00 (czasu polskiego)';
const SUMMER_PL = '10 lipca 2026 12:00 (czasu polskiego)';
const APP = `applications/[applicationId]/`;
const PAGES = {
  assessments: { file: `app/dashboard/[companyId]/recruitments/[recruitmentId]/${APP}assessments/page.tsx`, up: 8 },
  behaviors: { file: `app/dashboard/[companyId]/recruitments/[recruitmentId]/${APP}behaviors/page.tsx`, up: 8 },
  history: { file: `app/dashboard/[companyId]/recruitments/[recruitmentId]/${APP}behaviors/[areaKey]/history/page.tsx`, up: 10 },
};
const company = { id: ids.company, owner_id: ids.owner };
const teamOk = { data: [{ user_id: ids.recruiter, role: 'recruiter', created_at: '2026-01-01' },
  { user_id: ids.viewer, role: 'viewer', created_at: '2026-01-02' }], error: null };
const namesOk = { data: [{ user_id: ids.owner, display_name: 'szefowa@firma.test' },
  { user_id: ids.recruiter, display_name: 'rekruter@firma.test' }], error: null };
const denied = { data: null, error: { code: '42501', message: 'ac_assessor_names_forbidden' } };
const teamFailed = { data: null, error: { code: 'XX000' } };
const snapshot = { title: 'Planista', description: 'Opis', autonomy_level: null, tasks: [], kpis: [], required_competencies: [], required_behaviors: [] };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

// Atrapa klienta: każda tabela to { data, error }; pojedyncze odczyty (maybeSingle) biorą pierwszy wiersz.
// Wywołania tabel i RPC trafiają do `calls`, żeby sprawdzić, czy zespół był odczytywany.
function mockClient(tables, names, calls) {
  return {
    from(table) {
      calls.push(table);
      const result = tables[table] ?? { data: [], error: null };
      const single = { data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data, error: result.error ?? null };
      const query = {
        maybeSingle: async () => single,
        then: (resolve, reject) => Promise.resolve({ data: result.data, error: result.error ?? null }).then(resolve, reject),
      };
      for (const step of ['select', 'eq', 'order', 'limit', 'lt']) query[step] = () => query;
      return query;
    },
    async rpc(name) {
      calls.push(name);
      return names;
    },
  };
}

const WHEN = { created_at: WINTER };
const noRaw = html => {
  for (const raw of [WINTER, ids.owner, ids.recruiter, ids.viewer, ids.gone, 'Invalid Date']) {
    assert.ok(!html.includes(raw), `surowa wartość na ekranie: ${raw}`);
  }
};
const block = (html, marker) => {
  const start = html.indexOf(marker);
  assert.ok(start >= 0, `brak sekcji: ${marker}`);
  return html.slice(start, html.indexOf('</details>', start));
};

async function renderPage(screen, { user = ids.owner, tables, team = teamOk, names = namesOk }) {
  const calls = [];
  const { file, up } = PAGES[screen];
  const lib = '../'.repeat(up) + 'lib/';
  const client = mockClient({ ...tables, company_members: team }, names, calls);
  const access = { client, company, user: { id: user }, canEdit: false };
  const behaviorContext = { ...access, application: { status: 'in_progress' },
    recruitment: { id: ids.recruitment, name: 'Rekrutacja testowa', status: 'open' },
    candidate: { first_name: 'Anna', last_name: 'Nowak' },
    position: { id: ids.position, title: 'Planista', status: 'active', updated_at: WINTER, required_behaviors: ['Odpowiedzialność: Wysoki'] },
    base: '/zadania' };
  const mocks = {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [lib + 'company-access']: { companyAccess: async () => access },
    [lib + 'behavior-context']: { loadBehaviorContext: async () => behaviorContext },
    [lib + 'entry-author']: entryAuthor,
    [lib + 'polish-date-time']: polishDateTime,
    [lib + 'behavior-assessment']: behavior,
    [lib + 'behavior-guide']: behaviorGuide,
    [lib + 'screening-closed']: screeningClosed,
    [lib + 'assessment-fields']: assessmentFields,
    [lib + 'interview-decision']: interviewDecision,
    [lib + 'step4-database']: step4Database,
    [lib + 'application-withdrawal']: applicationWithdrawal,
    '../../../assessment-forms': { AssessmentForm: () => null, CandidateStageForm: () => null, HumanDecisionForm: () => null },
    '../../../behavior-form': { BehaviorForm: () => null },
  };
  const mod = load(file, mocks);
  const element = await mod.default({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application, areaKey: 'responsibility' }),
    searchParams: Promise.resolve({}),
  });
  return { html: renderToStaticMarkup(element).replace(/<!-- -->/g, ''), calls };
}

// Tabele zgłoszenia dla strony etapów: po jednym etapie, jednej ocenie i trzech historiach z podanymi autorami.
function assessmentTables({ stageBy, noteBy, decisionBy }) {
  return {
    applications: { data: [{ id: ids.application, candidate_id: ids.candidate, current_stage_id: ids.stage,
      human_decision: null, human_decision_reason: null }], error: null },
    recruitments: { data: [{ id: ids.recruitment, name: 'Rekrutacja testowa', position_id: ids.position }], error: null },
    candidates: { data: [{ id: ids.candidate, first_name: 'Anna', last_name: 'Nowak' }], error: null },
    assessment_stages: { data: [{ id: ids.stage, sequence: 1, name: 'Rozmowa', description: null }], error: null },
    candidate_assessments: { data: [{ id: ids.assessment, stage_id: ids.stage, status: 'completed', notes: 'Notatka', completed_at: null }], error: null },
    application_stage_events: { data: [{ id: 'se1', from_stage_id: null, to_stage_id: ids.stage, actor_id: stageBy, ...WHEN }], error: null },
    candidate_assessment_note_revisions: { data: [{ id: 'nr1', assessment_id: ids.assessment, body: 'Treść', author_id: noteBy, ...WHEN }], error: null },
    application_decision_events: { data: [{ id: 'de1', previous_decision: null, new_decision: 'next_stage', reason: 'Powód', actor_id: decisionBy, ...WHEN }], error: null },
  };
}

const ASSESSMENT_MARKERS = { stage: 'Historia zmian etapu', note: 'Historia edycji notatki', decision: 'Historia decyzji' };

test('assessments: własne wpisy we wszystkich trzech historiach to „Ty”, bez odczytu zespołu', async () => {
  const { html, calls } = await renderPage('assessments', { tables: assessmentTables({ stageBy: ids.owner, noteBy: ids.owner, decisionBy: ids.owner }) });
  assert.ok(block(html, ASSESSMENT_MARKERS.stage).includes('autor: Ty'), html);
  assert.ok(block(html, ASSESSMENT_MARKERS.note).includes('autor: Ty'), html);
  assert.ok(block(html, ASSESSMENT_MARKERS.decision).includes('autor: Ty'), html);
  assert.ok(!calls.includes('company_members') && !calls.includes('ac_assessor_display_names'));
  noRaw(html);
});

test('assessments: nazwy innych osób w historii etapu, notatki i decyzji', async () => {
  const asOwner = await renderPage('assessments', { tables: assessmentTables({ stageBy: ids.recruiter, noteBy: ids.recruiter, decisionBy: ids.viewer }) });
  assert.ok(block(asOwner.html, ASSESSMENT_MARKERS.stage).includes('autor: rekruter@firma.test'), asOwner.html);
  assert.ok(block(asOwner.html, ASSESSMENT_MARKERS.note).includes('autor: rekruter@firma.test'), asOwner.html);
  assert.ok(block(asOwner.html, ASSESSMENT_MARKERS.decision).includes('autor: Członek zespołu 2'), asOwner.html);
  noRaw(asOwner.html);
  const asRecruiter = await renderPage('assessments', { user: ids.recruiter, tables: assessmentTables({ stageBy: ids.owner, noteBy: ids.recruiter, decisionBy: ids.owner }) });
  assert.ok(block(asRecruiter.html, ASSESSMENT_MARKERS.stage).includes('autor: szefowa@firma.test (właściciel firmy)'), asRecruiter.html);
  assert.ok(block(asRecruiter.html, ASSESSMENT_MARKERS.note).includes('autor: Ty'), asRecruiter.html);
  assert.ok(block(asRecruiter.html, ASSESSMENT_MARKERS.decision).includes('autor: szefowa@firma.test (właściciel firmy)'), asRecruiter.html);
  noRaw(asRecruiter.html);
});

test('assessments: rola bez prawa do nazw dostaje neutralne etykiety, bez adresów', async () => {
  const { html } = await renderPage('assessments', {
    user: ids.viewer, names: denied, tables: assessmentTables({ stageBy: ids.recruiter, noteBy: ids.owner, decisionBy: ids.viewer }),
  });
  assert.ok(block(html, ASSESSMENT_MARKERS.stage).includes('autor: Członek zespołu 1'), html);
  assert.ok(block(html, ASSESSMENT_MARKERS.note).includes('autor: Właściciel firmy'), html);
  assert.ok(block(html, ASSESSMENT_MARKERS.decision).includes('autor: Ty'), html);
  assert.ok(!html.includes('@firma.test'));
  noRaw(html);
});

test('assessments: osoba spoza zespołu i nieudany odczyt zespołu — neutralne słowa', async () => {
  const left = await renderPage('assessments', { names: denied, tables: assessmentTables({ stageBy: ids.gone, noteBy: ids.gone, decisionBy: ids.gone }) });
  assert.ok(block(left.html, ASSESSMENT_MARKERS.stage).includes('autor: Osoba spoza obecnego zespołu'), left.html);
  assert.ok(block(left.html, ASSESSMENT_MARKERS.decision).includes('autor: Osoba spoza obecnego zespołu'), left.html);
  noRaw(left.html);
  const failed = await renderPage('assessments', {
    team: teamFailed, names: denied, tables: assessmentTables({ stageBy: ids.gone, noteBy: ids.recruiter, decisionBy: ids.gone }),
  });
  assert.ok(block(failed.html, ASSESSMENT_MARKERS.stage).includes('autor: nie udało się ustalić'), failed.html);
  assert.ok(block(failed.html, ASSESSMENT_MARKERS.note).includes('autor: nie udało się ustalić'), failed.html);
  noRaw(failed.html);
});

// Strony z jedną historią autora: oceny z dowodami i ich historia.
const ratingRow = (author, extra = {}) => ({ id: `r-${author}`, area_key: 'responsibility', rating: 'meets', required_level: 'Wysoki',
  evidence: 'Dowód', version: 1, author_id: author, created_at: WINTER, position_id: ids.position, position_updated_at: WINTER, ...extra });
const historyRow = (author, version = 1) => ({ id: `h-${author}-${version}`, version, rating: 'meets', required_level: 'Wysoki',
  evidence: 'Dowód', author_id: author, created_at: WINTER, position_snapshot: snapshot });
const SINGLE = {
  behaviors: { table: 'latest_behavior_assessments', row: ratingRow, text: 'Autor: ' },
  history: { table: 'behavior_assessment_entries', row: historyRow, text: 'Autor: ' },
};

for (const screen of ['behaviors', 'history']) {
  const { table, row } = SINGLE[screen];
  const tables = author => ({ [table]: { data: [row(author)], error: null } });

  test(`${screen}: własny wpis to „Ty”, bez odczytu zespołu`, async () => {
    const { html, calls } = await renderPage(screen, { tables: tables(ids.owner) });
    assert.ok(html.includes('Autor: Ty'), html);
    assert.ok(!calls.includes('company_members') && !calls.includes('ac_assessor_display_names'));
    noRaw(html);
  });

  test(`${screen}: nazwa innej osoby, a z perspektywy rekrutera nazwa właściciela z oznaczeniem`, async () => {
    const asOwner = await renderPage(screen, { tables: tables(ids.recruiter) });
    assert.ok(asOwner.html.includes('Autor: rekruter@firma.test'), asOwner.html);
    noRaw(asOwner.html);
    const asRecruiter = await renderPage(screen, { user: ids.recruiter, tables: tables(ids.owner) });
    assert.ok(asRecruiter.html.includes('Autor: szefowa@firma.test (właściciel firmy)'), asRecruiter.html);
    noRaw(asRecruiter.html);
  });

  test(`${screen}: rola bez prawa do nazw widzi neutralne etykiety, nie adresy ani identyfikatory`, async () => {
    const tablesMany = screen === 'history'
      ? { [table]: { data: [historyRow(ids.recruiter), historyRow(ids.owner, 2)], error: null } }
      : tables(ids.recruiter);
    const { html } = await renderPage(screen, { user: ids.viewer, names: denied, tables: tablesMany });
    assert.ok(html.includes('Autor: Członek zespołu 1'), html);
    if (screen === 'history') assert.ok(html.includes('Autor: Właściciel firmy'), html);
    assert.ok(!html.includes('@firma.test'));
    noRaw(html);
  });

  test(`${screen}: osoba, która odeszła, i nieudany odczyt zespołu — neutralne słowa`, async () => {
    const left = await renderPage(screen, { names: denied, tables: tables(ids.gone) });
    assert.ok(left.html.includes('Autor: Osoba spoza obecnego zespołu'), left.html);
    noRaw(left.html);
    const failed = await renderPage(screen, { team: teamFailed, names: denied, tables: tables(ids.gone) });
    assert.ok(failed.html.includes('Autor: nie udało się ustalić'), failed.html);
    noRaw(failed.html);
  });

  test(`${screen}: brak modułu ocen — ekran pokazuje komunikat, nie czyta zespołu`, async () => {
    const unavailable = { [table]: { data: null, error: { code: '42P01', message: 'missing' } } };
    const { html, calls } = await renderPage(screen, { tables: unavailable });
    assert.ok(html.includes(behavior.behaviorModuleUnavailable), html);
    assert.ok(!calls.includes('company_members') && !calls.includes('ac_assessor_display_names'));
    noRaw(html);
  });
}

// SC-015d (#731): godziny na trzech ekranach w czasie polskim, zima i lato.
test('assessments: godziny etapu, notatki, decyzji i zakończenia w czasie polskim (zima i lato)', async () => {
  const tables = assessmentTables({ stageBy: ids.owner, noteBy: ids.owner, decisionBy: ids.owner });
  tables.candidate_assessment_note_revisions.data[0].created_at = SUMMER;
  tables.candidate_assessments.data[0].completed_at = SUMMER;
  const { html } = await renderPage('assessments', { tables });
  assert.ok(block(html, ASSESSMENT_MARKERS.stage).includes(`autor: Ty`), html);
  assert.ok(block(html, ASSESSMENT_MARKERS.stage).includes(`; ${WINTER_PL}; autor: Ty`), html);
  assert.ok(block(html, ASSESSMENT_MARKERS.note).includes(`<strong>${SUMMER_PL}</strong>`), html);
  assert.ok(block(html, ASSESSMENT_MARKERS.decision).includes(`; ${WINTER_PL}; autor: Ty`), html);
  assert.ok(html.includes(`Zakończono: ${SUMMER_PL}.`), html);
  assert.ok(!html.includes('11:00:00') && !html.includes('12:00:00'), 'stary format godziny na ekranie');
  noRaw(html);
});

test('behaviors: godzina oceny w czasie polskim (zima i lato)', async () => {
  const winter = await renderPage('behaviors', { tables: { latest_behavior_assessments: { data: [ratingRow(ids.owner)], error: null } } });
  assert.ok(winter.html.includes(`${WINTER_PL}.`), winter.html);
  noRaw(winter.html);
  const summer = await renderPage('behaviors', {
    tables: { latest_behavior_assessments: { data: [ratingRow(ids.owner, { created_at: SUMMER })], error: null } },
  });
  assert.ok(summer.html.includes(`${SUMMER_PL}.`), summer.html);
  assert.ok(!summer.html.includes('12:00:00'), 'stary format godziny na ekranie');
  noRaw(summer.html);
});

test('history: godziny wpisów w czasie polskim (zima i lato)', async () => {
  const { html } = await renderPage('history', {
    tables: { behavior_assessment_entries: { data: [historyRow(ids.owner, 2), { ...historyRow(ids.owner, 1), created_at: SUMMER }], error: null } },
  });
  assert.ok(html.includes(`${WINTER_PL} · Autor: Ty`), html);
  assert.ok(html.includes(`${SUMMER_PL} · Autor: Ty`), html);
  assert.ok(!html.includes('12:00:00') && !html.includes('11:00:00'), 'stary format godziny na ekranie');
  noRaw(html);
});
