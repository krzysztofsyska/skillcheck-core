// ROADMAP R2 SC-015k (issue #777): ekran „Etapy oceny” pokazuje status zgłoszenia pod nazwą rekrutacji
// (np. „Status zgłoszenia: W trakcie”). Nieznany status — bez tej linii. Etapy, notatki, formularze,
// decyzja człowieka i historia są takie same dla każdego statusu i każdej roli.
// Strona renderowana naprawdę; atrapa klienta zwraca tylko kolumny z listy select, więc bez `status`
// w zapytaniu linia się nie pojawi. Formularze są atrapami z JSON-em propsów. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as withdrawal from '../lib/application-withdrawal.ts';
import * as assessmentFields from '../lib/assessment-fields.ts';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as step4Database from '../lib/step4-database.ts';
import * as entryAuthor from '../lib/entry-author.ts';
import * as polishDateTime from '../lib/polish-date-time.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), position: id('d'), candidate: id('e'),
  stage1: id('6'), stage2: id('7'), assessment: id('8'), owner: id('9') };
const PAGE = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/assessments/page.tsx';
const LIB = '../../../../../../../../lib/';
const ROLES = [{ name: 'edytor', canEdit: true }, { name: 'widz', canEdit: false }];
const KNOWN = Object.keys(withdrawal.applicationStatuses);
const UNKNOWN = ['archived', 'toString', 'constructor', '__proto__'];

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

// Dane fikcyjne: dwa etapy, jedna ocena, puste historie.
function fixtureTables(status) {
  const scope = { company_id: ids.company, recruitment_id: ids.recruitment, application_id: ids.application };
  return {
    applications: [{ id: ids.application, company_id: ids.company, recruitment_id: ids.recruitment,
      candidate_id: ids.candidate, current_stage_id: ids.stage1, human_decision: null, human_decision_reason: null, status }],
    recruitments: [{ id: ids.recruitment, company_id: ids.company, name: 'Rekrutacja testowa', position_id: ids.position }],
    candidates: [{ id: ids.candidate, company_id: ids.company, first_name: 'Anna', last_name: 'Nowak' }],
    assessment_stages: [
      { id: ids.stage1, company_id: ids.company, recruitment_id: ids.recruitment, sequence: 1, name: 'Rozmowa', description: null },
      { id: ids.stage2, company_id: ids.company, recruitment_id: ids.recruitment, sequence: 2, name: 'Test kompetencji', description: 'Opis etapu' },
    ],
    candidate_assessments: [{ id: ids.assessment, ...scope, stage_id: ids.stage1, status: 'completed', notes: 'Notatka', completed_at: null }],
    application_stage_events: [],
    application_decision_events: [],
    candidate_assessment_note_revisions: [],
  };
}

// Atrapa klienta: filtry eq działają na pełnych wierszach, a select zwraca tylko wymienione kolumny.
function fakeClient(tables) {
  return {
    from(name) {
      let rows = (tables[name] ?? []).map(row => ({ ...row }));
      let columns = null;
      const project = list => (columns === null
        ? list
        : list.map(row => Object.fromEntries(columns.filter(c => c in row).map(c => [c, row[c]]))));
      const query = {
        select(list) {
          columns = list && list !== '*' ? list.split(',').map(c => c.trim()) : null;
          return query;
        },
        eq(column, value) { rows = rows.filter(row => row[column] === value); return query; },
        order() { return query; },
        maybeSingle: async () => ({ data: project(rows)[0] ?? null, error: null }),
        then(resolve, reject) { return Promise.resolve({ data: project(rows), error: null }).then(resolve, reject); },
      };
      return query;
    },
    async rpc() { return { data: [], error: null }; },
  };
}

// Atrapy formularzy: znacznik z nazwą i propsami (JSON), żeby było widać, co dostaje każdy formularz.
const formMock = name => props => createElement('section', { 'data-form': name, 'data-props': JSON.stringify(props) });

async function renderPage({ status = 'in_progress', canEdit = true, tables = fixtureTables(status) } = {}) {
  const access = { client: fakeClient(tables), canEdit, company: { id: ids.company, owner_id: ids.owner }, user: { id: ids.owner } };
  const mod = load(PAGE, {
    'next/link': { default: props => createElement('a', { href: props.href }, props.children) },
    'next/navigation': { notFound() { throw new Error('notFound'); } },
    [LIB + 'company-access']: { companyAccess: async () => access },
    [LIB + 'application-withdrawal']: withdrawal,
    [LIB + 'assessment-fields']: assessmentFields,
    [LIB + 'interview-decision']: interviewDecision,
    [LIB + 'step4-database']: step4Database,
    [LIB + 'entry-author']: entryAuthor,
    [LIB + 'polish-date-time']: polishDateTime,
    '../../../assessment-forms': {
      AssessmentForm: formMock('AssessmentForm'),
      CandidateStageForm: formMock('CandidateStageForm'),
      HumanDecisionForm: formMock('HumanDecisionForm'),
    },
  });
  const element = await mod.default({
    params: Promise.resolve({ companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application }),
  });
  return renderToStaticMarkup(element).replace(/<!-- -->/g, '');
}

const statusLine = label => `<p>Status zgłoszenia: <strong>${label}</strong></p>`;
const withoutStatusLine = html => html.replace(/<p>Status zgłoszenia: <strong>[^<]*<\/strong><\/p>/g, '');
const countOf = (html, pattern) => (html.match(pattern) ?? []).length;

for (const role of ROLES) {
  test(`etapy oceny (${role.name}): każdy znany status pokazuje swoją etykietę pod nazwą rekrutacji`, async () => {
    for (const status of KNOWN) {
      const html = await renderPage({ status, canEdit: role.canEdit });
      const label = withdrawal.applicationStatuses[status];
      assert.ok(html.includes(statusLine(label)), `brak linii statusu dla ${status}`);
      assert.equal(countOf(html, /Status zgłoszenia/g), 1, `linia statusu powinna być jedna (${status})`);
      assert.ok(html.indexOf(statusLine(label)) > html.indexOf('Rekrutacja testowa'), 'status ma być pod nazwą rekrutacji');
    }
  });

  test(`etapy oceny (${role.name}): nieznany status (w tym nazwy z Object.prototype) — bez linii statusu`, async () => {
    for (const status of UNKNOWN) {
      const html = await renderPage({ status, canEdit: role.canEdit });
      assert.equal(countOf(html, /Status zgłoszenia/g), 0, `niepusty status dla ${status}`);
      assert.ok(html.includes('Rozmowa'), 'strona musi się nadal wyrenderować');
    }
  });

  test(`etapy oceny (${role.name}): poza linią statusu HTML jest identyczny dla każdego statusu`, async () => {
    const baseline = withoutStatusLine(await renderPage({ status: 'in_progress', canEdit: role.canEdit }));
    assert.ok(baseline.includes('Test kompetencji') && baseline.includes('Decyzja człowieka'));
    for (const status of [...KNOWN, ...UNKNOWN]) {
      const html = withoutStatusLine(await renderPage({ status, canEdit: role.canEdit }));
      assert.equal(html, baseline, `HTML różni się poza linią statusu dla ${status}`);
    }
  });
}

test('etapy oceny: widz nie ma formularzy, edytor ma wszystkie (z tymi samymi propsami co wcześniej)', async () => {
  const viewer = await renderPage({ status: 'withdrawn', canEdit: false });
  assert.equal(countOf(viewer, /data-form=/g), 0, 'widz nie powinien widzieć formularzy');
  assert.ok(viewer.includes('Notatka') && viewer.includes('Brak decyzji'));

  const editor = await renderPage({ status: 'hired', canEdit: true });
  assert.equal(countOf(editor, /data-form="AssessmentForm"/g), 2, 'formularz oceny dla każdego etapu');
  assert.equal(countOf(editor, /data-form="CandidateStageForm"/g), 1);
  assert.equal(countOf(editor, /data-form="HumanDecisionForm"/g), 1);
  const stageForm = editor.match(/data-form="AssessmentForm" data-props="([^"]*)"/)[1]
    .replaceAll('&quot;', '"').replaceAll('&amp;', '&');
  const props = JSON.parse(stageForm);
  assert.equal(props.applicationId, ids.application);
  assert.equal(props.stageId, ids.stage1);
  assert.equal(props.assessment.notes, 'Notatka');
});
