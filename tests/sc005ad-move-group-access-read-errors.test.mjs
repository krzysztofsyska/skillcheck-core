// ROADMAP R0 SC-005ad (issue #869): gdy przy zmianie grupy preselekcji nie da się na chwilę sprawdzić dostępu,
// akcja zwraca zdanie dla rekrutera zamiast wyjątku, który zastępuje wypełniony formularz ekranem błędu.
// Akcja (bulk/actions.ts), lib/company-access.ts, lib/action-access.ts i next/navigation wykonywane naprawdę;
// atrapy tylko dla klienta bazy, next/cache i kolejki paczek. Dane syntetyczne, to NIE dowód RLS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as bulk from '../lib/cv-bulk.ts';
import * as bulkActions from '../lib/cv-bulk-actions.ts';
import * as writeResult from '../lib/write-result.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1), recruitmentId = uuid(2), applicationId = uuid(3), USER = uuid(4);
const STAMP = '2026-10-01T10:00:00.000000+00:00';
const RAW = 'synthetic raw database message';
const NOT_MOVED = 'Nic nie przeniesiono z powodu chwilowego błędu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

const ok = data => ({ data, error: null });
const rows = {
  companies: { id: companyId, owner_id: 'owner' },
  company_members: { role: 'recruiter' },
  applications: { id: applicationId, company_id: companyId, recruitment_id: recruitmentId },
};

// `reads` nadpisuje odczyt tabeli (funkcja może rzucić); odczyty, RPC i revalidatePath są rejestrowane.
function setup(reads = {}, user = { id: USER }) {
  const calls = { reads: [], rpc: [], revalidated: [] };
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      assert.ok(Object.hasOwn(rows, table), table);
      const query = {
        select: () => query, eq: () => query,
        maybeSingle: async () => { calls.reads.push(table); return reads[table] ? reads[table]() : ok(rows[table]); },
      };
      return query;
    },
    async rpc(name) { calls.rpc.push(name); return ok(STAMP); },
  };
  const lib = '../../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/actions.ts', {
    'next/cache': { revalidatePath: (...args) => calls.revalidated.push(args) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    [lib + 'cv-bulk']: bulk,
    [lib + 'cv-bulk-actions']: bulkActions,
    [lib + 'cv-bulk-server']: { pumpWithSession: async () => {} },
    [lib + 'screening-dispatch']: { screeningAiUserEnabled: () => true },
    [lib + 'write-result']: writeResult,
  });
  const form = new FormData();
  form.set('group', 'review');
  form.set('note', 'syntetyczne uzasadnienie');
  const move = () => actions.movePreselectionGroup(companyId, recruitmentId, applicationId, STAMP, {}, form);
  return { move, calls };
}

function untouched(calls) {
  assert.deepEqual(calls.rpc, []);
  assert.deepEqual(calls.revalidated, []);
  assert.ok(!calls.reads.includes('applications'), 'target is not read without access');
}

const failed = () => ({ data: null, error: { code: '57014', message: RAW } });
const thrown = () => { throw new TypeError(RAW); };

for (const [label, reads] of [
  ['failed company read', { companies: failed }],
  ['failed membership read', { company_members: failed }],
  ['dropped connection on the company read', { companies: thrown }],
  ['dropped connection on the membership read', { company_members: thrown }],
]) test(`move: ${label} returns the sentence instead of throwing`, async t => {
  const log = t.mock.method(console, 'error', () => {});
  const run = setup(reads);
  // Dokładny wynik: bez surowego komunikatu bazy.
  assert.deepEqual(await run.move(), { error: NOT_MOVED });
  untouched(run.calls);
  assert.equal(log.mock.callCount(), 1, 'the error stays in the server log');
});

test('move: without a session the login redirect is passed on', async () => {
  const run = setup({}, null);
  await assert.rejects(run.move(), error => /^NEXT_REDIRECT;.*;\/login;/.test(error.digest));
  untouched(run.calls);
});

test('move: a foreign or missing company still gives notFound', async () => {
  const run = setup({ companies: () => ok(null) });
  await assert.rejects(run.move(), error => /^NEXT_HTTP_ERROR_FALLBACK;404$/.test(error.digest));
  untouched(run.calls);
});

test('move: a read-only role is still refused', async () => {
  const run = setup({ company_members: () => ok({ role: 'viewer' }) });
  assert.deepEqual(await run.move(), { error: READ_ONLY });
  untouched(run.calls);
});

test('move: working access reads still save the group', async () => {
  const run = setup();
  assert.deepEqual(await run.move(), { saved: true });
  assert.deepEqual(run.calls.rpc, ['move_preselection_group']);
  assert.equal(run.calls.revalidated.length, 1);
});
