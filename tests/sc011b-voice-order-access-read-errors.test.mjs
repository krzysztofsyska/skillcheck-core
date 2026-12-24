// ROADMAP R6 SC-011b (issue #889): gdy przy sprawdzaniu zlecenia rozmowy nie da się na chwilę odczytać dostępu,
// panel mówi to swoim komunikatem, zamiast ekranu błędu w miejscu ekranu rozmowy. Akcja, companyAccess,
// accessForSave, order-check i wyjątki next/navigation są prawdziwe; atrapą jest klient bazy z sesją. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as orderCheck from '../lib/voice/order-check.ts';

const { voiceOrderMessages } = orderCheck;
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = id(1), recruitmentId = id(2), applicationId = id(3), userId = id(4), ownerId = id(5);
const RAW = 'synthetic raw database message';
const lib = '../../../../../../../../lib/';
const action = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/interview/voice-order-actions.ts';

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

const PREVIEW = { VOICE_PLAN_PREVIEW: 'true', VERCEL_ENV: 'preview' };
const READY = { data: [{ available: 3, cost_cap_blocked: false }], error: null };

/** reads: tabela -> wynik odczytu; signedIn: false to brak sesji. */
async function run({ reads = {}, signedIn = true, rpc = READY, env = PREVIEW } = {}) {
  const rows = { companies: { id: companyId, owner_id: ownerId }, company_members: { role: 'recruiter' } };
  const calls = [], touched = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: userId } : null } }) },
    from(table) {
      touched.push(table);
      const query = { select: () => query, eq: () => query,
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name) { calls.push(name); return rpc; },
  };
  const { checkVoiceInterviewOrder } = load(action, {
    [lib + 'company-access']: load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'voice/order-check']: orderCheck,
  });
  const keys = ['VOICE_PLAN_PREVIEW', 'VERCEL_ENV'], before = keys.map(key => process.env[key]);
  const log = console.error, done = { calls, touched };
  keys.forEach(key => { if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key]; });
  console.error = () => {};
  try { done.result = await checkVoiceInterviewOrder(companyId, recruitmentId, applicationId, { status: 'idle', message: '', pool: null }, new FormData()); }
  catch (error) { done.thrown = error; }
  finally {
    console.error = log;
    keys.forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i]; });
  }
  return done;
}
const refused = state => ({ status: 'refused', message: voiceOrderMessages[state], pool: null });

for (const table of ['companies', 'company_members']) for (const code of ['57014', '', undefined]) {
  test(`chwilowy błąd odczytu ${table} (kod ${JSON.stringify(code) ?? 'brak'}): komunikat w panelu, bez funkcji bazy`, async () => {
    const done = await run({ reads: { [table]: { data: null, error: { code, message: RAW } } } });
    assert.equal(done.thrown, undefined);
    assert.deepEqual(done.result, refused('unavailable'));
    assert.deepEqual(done.calls, []);
  });
}

test('brak sesji nadal przekierowuje do logowania', async () => {
  const done = await run({ signedIn: false });
  assert.match(String(done.thrown?.digest), /^NEXT_REDIRECT;.*\/login;/);
  assert.deepEqual(done.calls, []);
});

test('brak firmy to nadal „nie znaleziono”', async () => {
  const done = await run({ reads: { companies: { data: null, error: null } } });
  assert.equal(done.thrown?.digest, 'NEXT_HTTP_ERROR_FALLBACK;404');
  assert.deepEqual(done.calls, []);
});

test('osoba tylko z odczytem czyta dotychczasową odmowę', async () => {
  const done = await run({ reads: { company_members: { data: { role: 'viewer' }, error: null } } });
  assert.deepEqual(done.result, refused('forbidden'));
  assert.deepEqual(done.calls, []);
});

test('na produkcji i bez flagi odmowa bez żadnego odczytu', async () => {
  for (const env of [{ ...PREVIEW, VERCEL_ENV: 'production' }, { VERCEL_ENV: 'preview' }]) {
    const done = await run({ env });
    assert.deepEqual(done.result, refused('forbidden'));
    assert.deepEqual([done.touched, done.calls], [[], []]);
  }
});

const pool = n => `Pozostałe rozmowy głosowe w puli firmy: ${n}.`;
for (const [state, rpc, expected] of [
  ['ready', READY, { status: 'ready', message: voiceOrderMessages.ready, pool: pool(3) }],
  ['pool_empty', { data: [{ available: 0, cost_cap_blocked: false }], error: null }, { ...refused('pool_empty'), pool: pool(0) }],
  ['cost_cap', { data: [{ available: 2, cost_cap_blocked: true }], error: null }, { ...refused('cost_cap'), pool: pool(2) }],
  ['forbidden', { data: null, error: { code: '42501', message: RAW } }, refused('forbidden')],
  ['withdrawn', { data: null, error: { code: '55000', message: RAW } }, refused('withdrawn')],
  ['unavailable', { data: null, error: { code: '57014', message: RAW } }, refused('unavailable')],
]) test(`udany odczyt dostępu, stan ${state} bez zmian`, async () => {
  const done = await run({ rpc });
  assert.deepEqual(done.result, expected);
  assert.deepEqual(done.calls, ['voice_interview_order_check']);
});
