// ROADMAP R2 SC-015t (issue #949): gdy zapis notatki nie dostał odpowiedzi bazy (zerwane połączenie, 503, odpowiedź
// spoza bazy), autozapis mówi, że nie wiadomo, czy notatka została zapisana, a nie „Nie zapisano”. Odpowiedź bazy
// (kod SQLSTATE, 57014) i konflikt wersji zostają bez zmian. Akcja, klient Supabase i next/navigation są prawdziwe;
// atrapą jest sieć (fetch), dostęp i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as interviewDecision from '../lib/interview-decision.ts';
import * as writeResult from '../lib/write-result.ts';

const ids = {
  company: 'aaaaaaaa-1111-4222-8333-444444444444',
  recruitment: 'bbbbbbbb-1111-4222-8333-444444444444',
  application: 'cccccccc-1111-4222-8333-444444444444',
  stage: 'dddddddd-1111-4222-8333-444444444444',
  note: 'eeeeeeee-1111-4222-8333-444444444444',
};
const STAMP = '2026-12-24T10:00:00.000Z', NEXT_STAMP = '2026-12-24T11:00:00.000Z';
const RAW = 'synthetic raw database message';
const UNKNOWN = 'Nie wiemy, czy notatka została zapisana. Skopiuj ją, odśwież stronę i sprawdź.';
const CONFLICT = 'Nie zapisano notatki; odśwież i sprawdź konflikt.';
const NOTE = 'Syntetyczna notatka.';

const file = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/interview-actions.ts', lib = '../../../../../lib/';

function load(mocks, path = file) {
  const absolute = fileURLToPath(new URL('../' + path, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}
const realAccess = load({ 'next/navigation': createRequire(import.meta.url)('next/navigation') }, 'lib/action-access.ts');

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const nonJson = status => new Response(RAW, { status, headers: { 'content-type': 'text/plain' } });
const dropped = async () => { throw new TypeError(RAW); };

// Odczyty zawsze się udają; zmienia się tylko odpowiedź na zapis. `existing` = istnieje wiersz notatki z pasującą wersją.
async function autosave({ existing, reply }) {
  const writes = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init = {}) => {
      const url = new URL(String(input)), table = url.pathname.replace('/rest/v1/', '');
      if ((init.method ?? 'GET') === 'GET') {
        if (table === 'candidate_assessments') return json(200, existing ? [{ id: ids.note, updated_at: STAMP, status: 'in_progress' }] : []);
        return json(200, [{ id: ids[table === 'recruitments' ? 'recruitment' : table === 'applications' ? 'application' : 'stage'] }]);
      }
      writes.push({ method: init.method, table, updatedAt: url.searchParams.get('updated_at') });
      return reply();
    } },
  });
  const result = await load({
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: { ...realAccess, accessForSave: load => load },
    [lib + 'company-access']: { companyAccess: async () => ({ client, canEdit: true }) },
    [lib + 'interview-decision']: interviewDecision,
    [lib + 'write-result']: writeResult,
    [lib + 'step4-database']: { step4Client: value => value },
  }).autosaveInterviewNote(ids.company, ids.recruitment, ids.application, ids.stage, NOTE, existing ? STAMP : null);
  return { result, writes, revalidated };
}

const unknownReplies = {
  'fetch throws': dropped,
  '503 JSON without a database code': () => json(503, { message: RAW }),
  '503 non-JSON gateway page': () => nonJson(503),
};
const todayReplies = {
  '42501 (brak uprawnień)': () => json(403, { code: '42501', message: RAW, details: null, hint: null }),
  '23505 (konflikt unikalności)': () => json(409, { code: '23505', message: RAW, details: null, hint: null }),
  '23514 (wartość odrzucona przez ograniczenie)': () => json(400, { code: '23514', message: RAW, details: null, hint: null }),
  '57014 (anulowane, wycofane)': () => json(500, { code: '57014', message: RAW, details: null, hint: null }),
  'pusty wynik (konflikt wersji)': () => json(200, []),
};

for (const existing of [false, true]) {
  const mode = existing ? 'update' : 'insert';
  for (const [name, reply] of Object.entries(unknownReplies)) test(`${mode}, ${name}: wynik nieznany, jeden zapis`, async () => {
    const { result, writes, revalidated } = await autosave({ existing, reply });
    assert.deepEqual(result, { error: UNKNOWN });
    assert.equal(writes.length, 1, 'exactly one write request, no retry');
    assert.deepEqual(revalidated, []);
    if (existing) assert.equal(writes[0].updatedAt, 'eq.' + STAMP);
  });
  for (const [name, reply] of Object.entries(todayReplies)) test(`${mode}, ${name}: bez zmian, jeden zapis`, async () => {
    const { result, writes, revalidated } = await autosave({ existing, reply });
    assert.deepEqual(result, { error: CONFLICT });
    assert.equal(writes.length, 1, 'exactly one write request, no retry');
    assert.deepEqual(revalidated, []);
    if (existing) assert.equal(writes[0].updatedAt, 'eq.' + STAMP);
  });
  test(`${mode}, udane: zapis i odświeżenie`, async () => {
    const { result, writes, revalidated } = await autosave({ existing, reply: () => json(existing ? 200 : 201, existing ? [{ updated_at: NEXT_STAMP }] : { updated_at: NEXT_STAMP }) });
    assert.deepEqual(result, { saved: true, updatedAt: NEXT_STAMP });
    assert.equal(writes.length, 1, 'exactly one write request');
    assert.equal(revalidated.length, 1);
    if (existing) assert.equal(writes[0].updatedAt, 'eq.' + STAMP);
  });
}
