// ROADMAP R0 SC-005z (issue #848): gdy przy zapisie nie da się na chwilę sprawdzić dostępu, akcja zwraca
// zdanie dla rekrutera zamiast wyjątku, który zastępuje wypełniony formularz ekranem błędu.
// Akcje, lib/company-access.ts, lib/action-access.ts i next/navigation wykonywane naprawdę; atrapy tylko dla
// klienta bazy i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as cvText from '../lib/cv-text.ts';
import * as candidateFields from '../lib/candidate-fields.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as writeResult from '../lib/write-result.ts';

const company = 'aaaaaaaa-1111-4222-8333-444444444444', id = 'bbbbbbbb-1111-4222-8333-444444444444';
const STAMP = '2026-12-28T10:00:00.123456+00:00';
const TEMPORARY = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const RAW = 'synthetic raw database message';
const dashboard = 'app/dashboard/[companyId]/';
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(source(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

const ok = data => ({ data, error: null });
const rows = {
  companies: { id: company, owner_id: 'owner' },
  company_members: { role: 'recruiter' },
  candidates: { id, first_name: 'Testowy', last_name: 'Kandydat' },
  candidate_documents: { id },
  recruitments: { id, status: 'open', position_id: id },
  positions: { id, status: 'active' },
  company_profiles: { company_id: company, updated_at: STAMP },
};

// `reads` nadpisuje odczyt tabeli (funkcja może rzucić); każdy zapis i każde RPC są rejestrowane.
function setup(reads = {}, user = { id: 'user' }) {
  const writes = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const result = async () => (reads[table] ? reads[table]() : ok(rows[table]));
      const query = {
        select: () => query, eq: () => query, maybeSingle: result, single: result,
        insert: () => { writes.push(table); return query; }, update: () => { writes.push(table); return query; },
        then: (resolve, reject) => result().then(resolve, reject),
      };
      return query;
    },
    async rpc(name) { writes.push(name); return ok(true); },
  };
  const access = load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } });
  const modules = { 'action-access': load('lib/action-access.ts', {}), 'company-access': access, 'cv-text': cvText,
    'candidate-fields': candidateFields, 'position-fields': positionFields, 'requirement-flags': requirementFlags,
    'screening-closed': screeningClosed, 'write-result': writeResult };
  const actions = (file, up) => load(dashboard + file, {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    ...Object.fromEntries(Object.entries(modules).map(([name, value]) => [up + 'lib/' + name, value])),
  });
  return { actions, writes, revalidated };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const panel = run => run.actions('actions.ts', '../../../');
const candidates = run => run.actions('candidates/actions.ts', '../../../../');
const cv = run => run.actions('candidates/[candidateId]/cv/actions.ts', '../../../../../../');
const position = { title: 'Analityk', description: 'Raporty', tasks: 'Analiza', kpis: 'Terminowość', autonomy_level: '3',
  required_competencies: 'SQL', ...Object.fromEntries(positionFields.behaviorAreas.map(([key]) => [key, 'Standardowy'])) };

// [akcja, wywołanie, zapis przy sukcesie, czy sukces kończy się przekierowaniem, dodatkowe pola wyniku]
const saves = [
  ['savePosition', run => panel(run).savePosition(company, null, {}, form(position)), 'positions', true],
  ['saveProfile', run => panel(run).saveProfile(company, STAMP, {}, form({ industry: 'IT' })), 'company_profiles', false, { updatedAt: STAMP }],
  ['createRecruitment', run => panel(run).createRecruitment(company, {}, form({ name: 'Nabór', position_id: id })), 'recruitments', true],
  ['addCandidate', run => candidates(run).addCandidate(company, {}, form({ first_name: 'Testowy', last_name: 'Kandydat' })), 'candidates', true],
  ['assignCandidate', run => candidates(run).assignCandidate(company, id, {}, form({ recruitment_id: id })), 'applications', false],
  ['addCv', run => cv(run).addCv(company, id, {}, form({ source_text: 'Syntetyczne doświadczenie zawodowe.' })), 'candidate_documents', false],
  ['editCv', run => cv(run).editCv(company, id, id, 1, {}, form({ redacted_text: 'Syntetyczne doświadczenie zawodowe.' })), 'candidate_documents', false],
  ['reviewCv', run => cv(run).reviewCv(company, id, id, 1, {}, form({ confirmed: 'on' })), 'review_candidate_document', false],
];

const failed = () => ({ data: null, error: { code: '57014', message: RAW } });
const failures = [
  ['odczyt firmy', { companies: failed }],
  ['odczyt uprawnień', { company_members: failed }],
  ['zerwane połączenie', { companies: () => { throw new TypeError('fetch failed'); } }],
];

for (const [name, save, write, redirects, extra] of saves) {
  for (const [label, reads] of failures) test(`${name}: ${label} — zdanie zamiast wyjątku, nic nie zapisano`, async t => {
    const log = t.mock.method(console, 'error', () => {});
    const run = setup(reads);
    assert.deepEqual(await save(run), { error: TEMPORARY });
    assert.deepEqual(run.writes, []);
    assert.deepEqual(run.revalidated, []);
    assert.equal(log.mock.callCount(), 1, 'błąd zostaje w logu serwera');
  });
  test(`${name}: bez sesji nadal przekierowuje do logowania`, async () => {
    const run = setup({}, null);
    await assert.rejects(save(run), error => /^NEXT_REDIRECT;.*;\/login;/.test(error.digest));
    assert.deepEqual(run.writes, []);
  });
  test(`${name}: cudza lub nieistniejąca firma nadal daje „nie znaleziono”`, async () => {
    const run = setup({ companies: () => ok(null) });
    await assert.rejects(save(run), error => /^NEXT_HTTP_ERROR_FALLBACK;404$/.test(error.digest));
    assert.deepEqual(run.writes, []);
  });
  test(`${name}: odmowa przy dostępie tylko do odczytu bez zmian`, async () => {
    const run = setup({ company_members: () => ok({ role: 'viewer' }) });
    assert.deepEqual(await save(run), { error: READ_ONLY });
    assert.deepEqual(run.writes, []);
  });
  test(`${name}: udany zapis bez zmian`, async () => {
    const run = setup();
    if (redirects) await assert.rejects(save(run), error => /^NEXT_REDIRECT;.*\/dashboard\//.test(error.digest));
    else assert.deepEqual(await save(run), { saved: true, ...extra });
    assert.deepEqual(run.writes, [write]);
  });
}

// React resetuje formularz także po odmowie; lista wyboru wracała do pierwszej pozycji, choć stan pamiętał wybór.
test('formularze z listą wyboru nie resetują się po odmowie zapisu', () => {
  for (const [file, names] of [['forms.tsx', ['PositionForm', 'RecruitmentForm']], ['candidates/forms.tsx', ['AssignmentForm']]]) {
    for (const name of names) {
      const body = source(dashboard + file).split('export function ').find(part => part.startsWith(name + '('));
      assert.match(body, /<select/);
      assert.match(body, /<form action=\{action\} onReset=\{event => event\.preventDefault\(\)\}>/, name);
    }
  }
});
