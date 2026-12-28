// ROADMAP R0 SC-005bf (issue #1114): „Zapisz notatkę” w macierzy dowodów kasowało wpisaną, niezapisaną korektę.
// Prawdziwe matrix.tsx i akcja reviewEvidenceRow (screening/actions.ts) z prawdziwym klientem Supabase; atrapy: sesja,
// next/cache, style i baza (jeden wiersz w pamięci, zapis według reguł review_screening_evidence_row). Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import ts from 'typescript';
import * as evidence from '../lib/screening-evidence.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as shortlist from '../lib/screening-shortlist.ts';
import * as flow from '../lib/screening-flow.ts';
import * as writeResult from '../lib/write-result.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { create, act } = TestRenderer;
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: uuid(1), recruitmentId: uuid(2), applicationId: uuid(3) };
const [analysisId, criterionId, candidate, documentId, position, me, other] = [4, 5, 8, 9, 10, 20, 21].map(uuid);
const CV = 'Tworzę raporty. Znam SQL.';
const NOTE_ONLY = 'Zapisano tylko notatkę.';
const UNSAVED = ' Korekta wpisana w formularzu nie jest jeszcze zapisana.';
const DECISION = 'Zapisano decyzję człowieka.';
const CONFLICT = 'Wiersz zmieniono. Odśwież stronę.';

const fresh = { id: criterionId, criterion_kind: 'skill', criterion_id: 'sql', criterion_text_snapshot: 'SQL', verdict: 'partial',
  explanation: null, evidence: [{ start: 0, end: 15, quote: 'Tworzę raporty.' }], missing_info: 'Brak skali', suggested_question: 'Jakie raporty?',
  human_status: 'unreviewed', human_verdict: null, human_missing_info: null, human_suggested_question: null, human_evidence: null,
  human_note: null, updated_at: null, updated_by: null };
const edited = { ...fresh, human_status: 'edited', human_verdict: 'supported', human_missing_info: 'Moja informacja', human_suggested_question: 'Moje pytanie',
  human_evidence: [{ start: 0, end: 15, quote: 'Tworzę raporty.' }], human_note: 'Stara notatka', updated_at: '2026-10-01T09:00:00Z', updated_by: me };
const correction = { verdict: 'supported', missingInfo: 'Wpisany brak', question: 'Wpisane pytanie', quote: ['Tworzę raporty.', 'Znam SQL.', '', '', ''] };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

const screening = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/';
const lib = '../../../../../../../../lib/';

// Ekran jednego wiersza. `between(save)` to zapisy, które wchodzą po zapisie rekrutera, a przed odświeżeniem ekranu.
async function open(t, start = fresh) {
  let row = start, clock = 0, between, afterResult = false;
  const writes = [];
  const save = (actor, next) => {
    row = { ...row, human_status: next.next_status, human_note: next.next_note, human_verdict: next.next_verdict, human_missing_info: next.next_missing_info,
      human_suggested_question: next.next_question, human_evidence: next.next_evidence,
      updated_by: actor, updated_at: `2026-10-01T10:00:${String(++clock).padStart(2, '0')}Z` };
  };
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const reads = {
    companies: { id: route.companyId, owner_id: 'owner' }, company_members: { role: 'recruiter' },
    applications: { id: route.applicationId, company_id: route.companyId, candidate_id: candidate, recruitment_id: route.recruitmentId },
    recruitments: { id: route.recruitmentId, company_id: route.companyId, position_id: position },
    positions: { id: position, company_id: route.companyId },
    candidate_documents: { id: documentId, company_id: route.companyId, candidate_id: candidate },
    screening_analysis_versions: { id: analysisId, company_id: route.companyId, candidate_document_id: documentId,
      execution_status: 'completed', input_cv_text_snapshot: CV },
  };
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const name = new URL(String(input)).pathname.slice('/rest/v1/'.length);
      if (name === 'screening_criterion_results') return reply(row);
      if (Object.hasOwn(reads, name)) return reply(reads[name]);
      assert.equal(name, 'rpc/review_screening_evidence_row');
      const next = JSON.parse(init.body);
      if (next.expected_updated_at !== row.updated_at) return reply({ code: 'PT409', message: 'Review changed' }, 409);
      writes.push(next);
      save(me, next);
      between?.(save, row);
      return reply(criterionId);
    } },
  });
  client.auth.getUser = async () => ({ data: { user: { id: me } }, error: null });
  let refresh;
  const actions = load(screening + 'actions.ts', {
    'next/cache': { revalidatePath: () => refresh() },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    [lib + 'screening-evidence']: evidence, [lib + 'screening-flow']: flow,
    [lib + 'screening-dispatch']: { dispatchScreeningWorker: async () => assert.fail('unexpected dispatch'), screeningAiUserEnabled: () => false },
    [lib + 'screening-ui']: screeningUi, [lib + 'screening-shortlist']: shortlist, [lib + 'write-result']: writeResult,
  });
  const { EvidenceMatrix } = load(screening + 'matrix.tsx', { './actions': actions, './screening.module.css': { default: {} } });
  const element = () => React.createElement(EvidenceMatrix, { criteria: [row], route, analysisId, documentId, documentVersion: 1, editable: true, currentUserId: me });
  let tree;
  const update = () => React.startTransition(() => tree.update(element()));
  refresh = () => { if (!afterResult) update(); };
  await act(async () => { tree = create(element()); });
  t.after(() => act(async () => tree.unmount()));
  const fields = name => tree.root.findAll(node => typeof node.type === 'string' && node.props.name === name);
  const text = role => tree.root.findAll(node => node.type === 'p' && node.props.role === role).map(node => [node.props.children].flat().filter(Boolean).join(''));
  return {
    writes, row: () => row,
    between: change => { between = change; },
    refreshAfterResult: () => { afterResult = true; },
    refresh: () => act(async () => update()),
    type: async values => {
      for (const [name, value] of Object.entries(values)) for (const [i, one] of [value].flat().entries()) {
        await act(async () => fields(name)[i].props.onChange({ target: { value: one } }));
      }
    },
    values: () => ({ verdict: fields('verdict')[0].props.value, missingInfo: fields('missingInfo')[0].props.value,
      question: fields('question')[0].props.value, quote: fields('quote').map(field => field.props.value) }),
    note: () => fields('note')[0].props.value,
    lock: () => fields('updatedAt')[0].props.value,
    async submit(intent) {
      const form = new FormData();
      for (const name of ['updatedAt', 'verdict', 'missingInfo', 'question', 'quote', 'note']) for (const field of fields(name)) form.append(name, field.props.value);
      form.set('intent', intent);
      await act(async () => { React.startTransition(() => tree.root.findByType('form').props.action(form)); });
      return { alert: text('alert'), status: text('status') };
    },
  };
}
const said = status => ({ alert: [], status: [status] });
const refused = alert => ({ alert: [alert], status: [] });

for (const [name, start] of [['niesprawdzony', fresh], ['zaakceptowany', { ...fresh, human_status: 'accepted', updated_at: '2026-10-01T09:00:00Z', updated_by: other }], ['skorygowany', edited]]) {
  test(`wiersz ${name}: po zapisie notatki korekta zostaje, a „Edytuj” zapisuje ją bez fałszywego konfliktu`, async t => {
    const page = await open(t, start);
    await page.type({ ...correction, note: 'Moja notatka' });
    assert.deepEqual(await page.submit('note'), said(NOTE_ONLY + UNSAVED));
    assert.deepEqual(page.values(), correction, 'wpisana korekta bez zmian');
    assert.equal(page.note(), 'Moja notatka');
    assert.equal(page.lock(), page.row().updated_at);
    // Zapis samej notatki nie rusza decyzji w wierszu, także wcześniej skorygowanym.
    for (const key of ['human_status', 'human_verdict', 'human_missing_info', 'human_suggested_question', 'human_evidence']) assert.deepEqual(page.row()[key], start[key], key);

    assert.deepEqual(await page.submit('edited'), said(DECISION));
    assert.equal(page.writes.length, 2);
    assert.deepEqual([page.row().human_status, page.row().human_verdict, page.row().human_missing_info, page.row().human_suggested_question,
      page.row().human_evidence.map(item => item.quote), page.row().human_note],
    ['edited', 'supported', 'Wpisany brak', 'Wpisane pytanie', ['Tworzę raporty.', 'Znam SQL.'], 'Moja notatka']);
  });
}

test('druga notatka po pierwszej też przechodzi, a korekta nadal zostaje', async t => {
  const page = await open(t);
  await page.type({ ...correction, note: 'Pierwsza' });
  await page.submit('note');
  await page.type({ note: '  Druga\r\nlinia  ' });
  assert.deepEqual(await page.submit('note'), said(NOTE_ONLY + UNSAVED));
  assert.equal(page.row().human_note, 'Druga\r\nlinia');
  assert.equal(page.lock(), page.row().updated_at);
  assert.deepEqual(page.values(), correction);
  await page.type({ note: '' });
  assert.deepEqual(await page.submit('note'), said(NOTE_ONLY + UNSAVED), 'wyczyszczona notatka to też zapis notatki');
  assert.deepEqual(await page.submit('edited'), said(DECISION));
});

test('wiersz dostarczony dopiero po wyniku akcji też odświeża blokadę i nie kasuje korekty', async t => {
  const page = await open(t);
  page.refreshAfterResult();
  await page.type({ ...correction, note: 'Moja notatka' });
  await page.submit('note');
  assert.equal(page.lock(), '', 'na ekranie jest jeszcze stary wiersz');
  await page.refresh();
  assert.equal(page.lock(), page.row().updated_at);
  assert.deepEqual(page.values(), correction);
});

const mine = { next_status: 'unreviewed', next_note: 'Moja notatka', next_verdict: null, next_missing_info: null, next_question: null, next_evidence: null };
const theirs = {
  'korekta innej osoby z tą samą notatką': [other, { ...mine, next_status: 'edited', next_verdict: 'missing', next_missing_info: 'Cudza', next_question: 'Cudze', next_evidence: [] }],
  'akceptacja przez inną osobę z tą samą notatką': [other, { ...mine, next_status: 'accepted' }],
  'notatka innej osoby': [other, { ...mine, next_note: 'Cudza notatka' }],
  'inna decyzja tej samej osoby w drugim oknie': [me, { ...mine, next_status: 'rejected' }],
};
for (const [name, change] of Object.entries(theirs)) {
  for (const late of [false, true]) {
    test(`${name} tuż po zapisie notatki, wiersz ${late ? 'po wyniku' : 'razem z wynikiem'}: „Edytuj” dostaje odmowę i niczego nie nadpisuje`, async t => {
      const page = await open(t);
      if (late) page.refreshAfterResult();
      page.between(save => save(...change));
      await page.type({ ...correction, note: 'Moja notatka' });
      assert.deepEqual(await page.submit('note'), said(NOTE_ONLY + UNSAVED));
      if (late) await page.refresh();
      const newer = page.row();
      assert.deepEqual(await page.submit('edited'), refused(CONFLICT));
      assert.equal(page.row(), newer);
      assert.equal(page.writes.length, 1);
      assert.deepEqual(page.values(), correction, 'po odmowie korekta zostaje do skopiowania');
    });
  }
}

test('zmiana innej osoby pokazana później, już po odświeżeniu blokady, też kończy się odmową', async t => {
  const page = await open(t);
  await page.type({ ...correction, note: 'Moja notatka' });
  let save;
  page.between(run => { save = run; });
  await page.submit('note');
  save(...theirs['akceptacja przez inną osobę z tą samą notatką']);
  await page.refresh();
  assert.deepEqual(await page.submit('edited'), refused(CONFLICT));
  assert.equal(page.row().human_status, 'accepted');
});

test('komunikat o niezapisanej korekcie jest tylko wtedy, gdy ona istnieje', async t => {
  for (const start of [fresh, edited]) {
    const page = await open(t, start);
    await page.type({ note: 'Sama notatka' });
    assert.deepEqual(await page.submit('note'), said(NOTE_ONLY));
  }
  for (const field of [{ verdict: 'contradicted' }, { missingInfo: 'x' }, { question: 'x' }, { quote: 'Znam SQL.' }]) {
    const page = await open(t);
    await page.type(field);
    assert.deepEqual(await page.submit('note'), said(NOTE_ONLY + UNSAVED), JSON.stringify(field));
  }
});

test('„Akceptuj”, „Odrzuć” i „Edytuj”: dotychczasowy komunikat, a formularz wraca do zapisanego wiersza', async t => {
  const fromAi = { verdict: 'partial', missingInfo: 'Brak skali', question: 'Jakie raporty?', quote: ['Tworzę raporty.', '', '', '', ''] };
  for (const [intent, expected] of [['accepted', fromAi], ['rejected', fromAi], ['edited', { ...correction, missingInfo: 'Wpisany brak' }]]) {
    const page = await open(t);
    await page.type({ ...correction, missingInfo: '  Wpisany brak ', note: ' Moja notatka ' });
    assert.deepEqual(await page.submit(intent), said(DECISION), intent);
    assert.equal(page.row().human_status, intent);
    assert.deepEqual(page.values(), expected, intent);
    assert.equal(page.note(), 'Moja notatka');
    assert.equal(page.lock(), page.row().updated_at);
  }
});
