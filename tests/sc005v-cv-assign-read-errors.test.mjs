// ROADMAP R0 SC-005v (issue #835): chwilowy błąd odczytu przy zapisie CV, zatwierdzeniu dokumentu
// i przypisaniu kandydata nie może brzmieć jak brak wiersza. Akcje wykonywane naprawdę; atrapy tylko dla
// bazy, sesji, next/cache i next/navigation. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as cvText from '../lib/cv-text.ts';
import * as candidateFields from '../lib/candidate-fields.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as writeResult from '../lib/write-result.ts';

const ids = {
  company: 'aaaaaaaa-1111-4222-8333-444444444444',
  candidate: 'bbbbbbbb-1111-4222-8333-444444444444',
  document: 'cccccccc-1111-4222-8333-444444444444',
  recruitment: 'dddddddd-1111-4222-8333-444444444444',
  position: 'eeeeeeee-1111-4222-8333-444444444444',
};

const ADD_TEMPORARY = 'Nie zapisano CV z powodu chwilowego błędu. Spróbuj ponownie.';
const REVIEW_TEMPORARY = 'Nie zatwierdzono dokumentu z powodu chwilowego błędu. Spróbuj ponownie.';
const ASSIGN_TEMPORARY = 'Nie przypisano kandydata z powodu chwilowego błędu. Spróbuj ponownie.';
const ASSIGN_MISSING = 'Wybierz kandydata i rekrutację swojej firmy.';
const RAW = 'synthetic raw database message';

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

const rows = {
  candidates: { id: ids.candidate, first_name: 'Testowy', last_name: 'Kandydat' },
  candidate_documents: { id: ids.document },
  recruitments: { id: ids.recruitment, status: 'open', position_id: ids.position },
  positions: { status: 'active' },
};

// `reads` nadpisuje wynik odczytu wybranej tabeli; wszystkie zapisy (insert i RPC) są rejestrowane.
function setup(reads) {
  const writes = [], revalidated = [];
  const client = {
    from(table) {
      const result = reads[table] ?? { data: rows[table], error: null };
      const query = {
        select() { return query; }, eq() { return query; }, maybeSingle: async () => result,
        insert: async () => { writes.push(table); return { error: null }; },
      };
      return query;
    },
    async rpc(name) { writes.push(name); return { data: true, error: null }; },
  };
  const access = { companyAccess: async () => ({ client, canEdit: true }) };
  const next = {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    'next/navigation': { redirect: () => assert.fail('unexpected redirect') },
  };
  return { access, next, writes, revalidated };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function cvActions(run) {
  const lib = '../../../../../../lib/';
  return load('app/dashboard/[companyId]/candidates/[candidateId]/cv/actions.ts', {
    ...run.next, [lib + 'action-access']: load('lib/action-access.ts', {}), [lib + 'company-access']: run.access, [lib + 'cv-text']: cvText, [lib + 'write-result']: writeResult,
  });
}

async function add(reads = {}) {
  const run = setup(reads);
  run.result = await cvActions(run).addCv(ids.company, ids.candidate, {},
    form({ source_text: 'Syntetyczne doświadczenie zawodowe.' }));
  return run;
}

async function review(reads = {}) {
  const run = setup(reads);
  run.result = await cvActions(run).reviewCv(ids.company, ids.candidate, ids.document, 1, {},
    form({ confirmed: 'on' }));
  return run;
}

async function assign(reads = {}) {
  const run = setup(reads), lib = '../../../../lib/';
  const actions = load('app/dashboard/[companyId]/candidates/actions.ts', {
    ...run.next, [lib + 'action-access']: load('lib/action-access.ts', {}), [lib + 'company-access']: run.access, [lib + 'candidate-fields']: candidateFields,
    [lib + 'screening-closed']: screeningClosed, [lib + 'write-result']: writeResult,
  });
  run.result = await actions.assignCandidate(ids.company, ids.candidate, {},
    form({ recruitment_id: ids.recruitment }));
  return run;
}

function refused({ result, writes, revalidated }, sentence) {
  assert.deepEqual(result, { error: sentence });
  assert.deepEqual(writes, []);
  assert.deepEqual(revalidated, []);
}

const reads = [
  { name: 'kandydat przy zapisie CV', table: 'candidates', run: add,
    temporary: ADD_TEMPORARY, missing: 'Nie znaleziono kandydata w tej firmie.' },
  { name: 'dokument przy zatwierdzeniu', table: 'candidate_documents', run: review,
    temporary: REVIEW_TEMPORARY, missing: 'Nie znaleziono dokumentu.' },
  { name: 'kandydat przy przypisaniu', table: 'candidates', run: assign,
    temporary: ASSIGN_TEMPORARY, missing: ASSIGN_MISSING },
  { name: 'rekrutacja przy przypisaniu', table: 'recruitments', run: assign,
    temporary: ASSIGN_TEMPORARY, missing: ASSIGN_MISSING },
];

for (const read of reads) {
  for (const code of ['57014', 'PGRST003', '', undefined]) for (const withData of [false, true]) {
    test(`${read.name}: chwilowy błąd ${JSON.stringify(code) ?? 'bez kodu'}${withData ? ' z danymi' : ''}`, async () => {
      const error = code === undefined ? { message: RAW } : { code, message: RAW };
      refused(await read.run({ [read.table]: { data: withData ? rows[read.table] : null, error } }), read.temporary);
    });
  }
  test(`${read.name}: niepoprawny identyfikator 22P02 bez zmian`, async () => {
    refused(await read.run({ [read.table]: { data: null, error: { code: '22P02', message: RAW } } }), read.missing);
  });
  test(`${read.name}: brak wiersza bez błędu bez zmian`, async () => {
    refused(await read.run({ [read.table]: { data: null, error: null } }), read.missing);
  });
}

for (const [name, run, writes, paths] of [
  ['zapis CV', add, ['candidate_documents'], 1],
  ['zatwierdzenie dokumentu', review, ['review_candidate_document'], 1],
  ['przypisanie kandydata', assign, ['applications'], 2],
]) {
  test(`udane: ${name}`, async () => {
    const done = await run();
    assert.deepEqual(done.result, { saved: true });
    assert.deepEqual(done.writes, writes);
    assert.equal(done.revalidated.length, paths);
  });
}
