// SC-010h (issue #925): chwilowy błąd usługi logowania przy czynnościach retencji i usuwania mówi o chwilowym
// błędzie, a nie „tylko właściciel”. Prawdziwe są klient logowania Supabase (jego błędy powstają z odpowiedzi HTTP),
// lib/company-access.ts, trzy pliki akcji i next/navigation; atrapą jest sieć, odczyt tabel i RPC. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as preview from '../lib/erasure-preview.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1), candidateId = uuid(2), ownerId = uuid(3), memberId = uuid(4);
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';

const OWNER_ONLY = 'Ta czynność jest dostępna wyłącznie właścicielowi firmy.';
const SAVE_TEMPORARY = 'Nic nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
const PREVIEW_TEMPORARY = 'Nie przygotowano podglądu z powodu chwilowego błędu. Spróbuj ponownie.';
const TICKET_TEMPORARY = 'Nie przygotowano żądania z powodu chwilowego błędu. Nic nie usunięto. Spróbuj ponownie.';
const CHANGE_TEMPORARY = 'Nic nie zmieniono z powodu chwilowego błędu. Spróbuj ponownie.';

const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, mocks) {
  const absolute = root + file;
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}
const lifecycle = load('lib/erasure-lifecycle.ts', { './erasure-preview': preview });
const scheduler = load('lib/retention-scheduler.ts', { './erasure-preview': preview });
const navigation = createRequire(import.meta.url)('next/navigation');
const TO_LOGIN = /^NEXT_REDIRECT;.*\/login;/;

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const user = id => ({ id, aud: 'authenticated', email: 'synthetic@przyklad.pl' });
const temporary = {
  'brak połączenia': async () => { throw new TypeError(RAW); },
  '503': json(503, { msg: RAW }),
  '429': json(429, { error_code: 'over_request_rate_limit', msg: RAW }),
};

/** reply: odpowiedź usługi logowania na auth.getUser(); session: false = nikt nie jest zalogowany. */
function setup({ session = true, userId = ownerId, reply = json(200, user(userId)) } = {}) {
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  const stored = new Map(session ? [['session', JSON.stringify({ access_token: 'synthetic-access',
    refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at, user: user(userId) })]] : []);
  const { auth } = createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); },
        removeItem: key => { stored.delete(key); } } },
    global: { fetch: reply },
  });
  const rows = { companies: { id: companyId, owner_id: ownerId }, company_members: { role: 'recruiter' }, candidates: { id: candidateId } };
  const calls = [], reads = [];
  const client = {
    auth,
    from(table) {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => { reads.push(table); return { data: rows[table], error: null }; },
      };
      return query;
    },
    async rpc(name) { calls.push(name); return { data: null, error: null }; },
  };
  const access = load('lib/company-access.ts', {
    'next/navigation': navigation, 'next/headers': { headers: async () => new Headers() },
    './supabase/server': { createClient: async () => client },
  });
  const mocks = {
    '../../../../lib/company-access': access,
    '../../../../lib/erasure-preview': preview,
    '../../../../lib/erasure-lifecycle': lifecycle,
    '../../../../lib/retention-scheduler': scheduler,
  };
  const retention = load('app/dashboard/[companyId]/candidates/[candidateId]/retention/actions.ts', {
    '../../../../../../lib/company-access': access,
    '../../../../../../lib/erasure-preview': preview,
  });
  const erasure = load('app/dashboard/[companyId]/retention/actions.ts', mocks);
  const schedule = load('app/dashboard/[companyId]/retention/scheduler-actions.ts', mocks);
  return { retention, erasure, schedule, calls, reads };
}

const ACTIONS = [
  ['saveRetentionPolicy', SAVE_TEMPORARY, (s, c) => s.retention.saveRetentionPolicy(c, candidateId, {}, new FormData())],
  ['confirmSubject', SAVE_TEMPORARY, (s, c) => s.retention.confirmSubject(c, candidateId, {}, new FormData())],
  ['previewErasure', PREVIEW_TEMPORARY, (s, c) => s.retention.previewErasure(c, candidateId, {}, new FormData())],
  ['issueErasureTicket', TICKET_TEMPORARY, (s, c) => s.erasure.issueErasureTicket(c, candidateId, {}, new FormData())],
  ['authorizeErasure', CHANGE_TEMPORARY, (s, c) => s.erasure.authorizeErasure(c, {}, new FormData())],
  ['cancelErasure', CHANGE_TEMPORARY, (s, c) => s.erasure.cancelErasure(c, {}, new FormData())],
  ['configureSchedule', CHANGE_TEMPORARY, (s, c) => s.schedule.configureSchedule(c, {}, new FormData())],
  ['revokeSchedule', CHANGE_TEMPORARY, (s, c) => s.schedule.revokeSchedule(c, {}, new FormData())],
];

function untouched(s, label) {
  assert.deepEqual(s.reads, [], label);
  assert.deepEqual(s.calls, [], label);
}

for (const [name, message, run] of ACTIONS) {
  for (const [state, reply] of Object.entries(temporary)) {
    test(`${name}: ${state} to chwilowy błąd, bez odczytu i zapisu`, async () => {
      const s = setup({ reply });
      const result = await run(s, companyId);
      assert.deepEqual(result, { error: message });
      untouched(s);
    });
  }

  // Błędny id firmy nie jest chwilowym błędem: zostaje odmowa.
  test(`${name}: chwilowy błąd logowania przy błędnym id firmy to nadal odmowa`, async () => {
    for (const company of ['zly-adres', '-'.repeat(36)]) {
      const s = setup({ reply: temporary['503'] });
      assert.deepEqual(await run(s, company), { error: OWNER_ONLY }, company);
      untouched(s, company);
    }
  });

  test(`${name}: brak sesji i unieważniona sesja prowadzą do logowania`, async () => {
    for (const options of [{ session: false }, { reply: json(403, { error_code: 'session_not_found', msg: RAW }) }]) {
      const s = setup(options);
      await assert.rejects(run(s, companyId), error => { assert.match(String(error?.digest), TO_LOGIN); return true; });
      untouched(s);
    }
  });

  test(`${name}: osoba niebędąca właścicielem dostaje odmowę`, async () => {
    const s = setup({ userId: memberId });
    assert.deepEqual(await run(s, companyId), { error: OWNER_ONLY });
    assert.ok(!s.reads.includes('candidates'));
    assert.deepEqual(s.calls, []);
  });
}
