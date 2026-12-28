// ROADMAP SC-008c (issue #948): po zerwanym połączeniu albo odpowiedzi 5xx zapis na shortliście może już być w bazie,
// więc bez kodu odmowy nie wolno pisać „nie udało się zapisać”. Akcje (screening/actions.ts) wykonywane naprawdę;
// prawdziwy klient Supabase z atrapą fetch: odczyty dostają poprawne dane, zmienia się tylko odpowiedź RPC.
// Atrapą jest też wczytanie kontekstu zgłoszenia (jak w SC-005u). Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as evidence from '../lib/screening-evidence.ts';
import * as screeningUi from '../lib/screening-ui.ts';
import * as shortlist from '../lib/screening-shortlist.ts';
import * as writeResult from '../lib/write-result.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const route = { companyId: uuid(1), recruitmentId: uuid(2), applicationId: uuid(3) };
const ids = { analysis: uuid(4), review: uuid(6), entry: uuid(7) };
const RAW = 'synthetic raw database message';
const SAVE_FAILED = 'Nie udało się zapisać zmiany na shortliście. Odśwież stronę i spróbuj ponownie.';
const NO_ACCESS = 'Nie masz uprawnień do zmiany shortlisty.';
const NO_CURRENT = 'Nic nie dodano: ta osoba nie ma teraz aktualnej, zatwierdzonej analizy. Odśwież stronę i sprawdź ponownie.';
const GONE = 'Dane tego kandydata nie są już dostępne. Odśwież stronę.';

const refusalStatus = { '42501': 403, PT409: 409, '55000': 400, PT404: 404, '22023': 400, '57014': 500 };
const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const commands = {
  add: {
    rpc: 'add_recruitment_shortlist_entry', reads: ['/rest/v1/screening_analysis_versions'],
    unknown: 'Nie wiemy, czy osoba została dodana do shortlisty. Odśwież stronę i sprawdź to, zanim spróbujesz ponownie.',
    message: 'Dodano do shortlisty.',
    refusals: {
      '42501': NO_ACCESS,
      PT409: 'Nic nie dodano: analiza, przegląd albo shortlista zmieniły się po otwarciu strony. Odśwież stronę i sprawdź ponownie.',
      '55000': NO_CURRENT, PT404: GONE, '22023': SAVE_FAILED, '57014': SAVE_FAILED,
    },
    act: actions => actions.addToShortlist(route, {}, formOf({ analysisId: ids.analysis, reviewId: ids.review, policyVersion: 'screening-ranking-v1' })),
  },
  remove: {
    rpc: 'remove_recruitment_shortlist_entry', reads: ['/rest/v1/recruitment_shortlist_entries'],
    unknown: 'Nie wiemy, czy osoba została usunięta z shortlisty. Odśwież stronę i sprawdź to, zanim spróbujesz ponownie.',
    message: 'Usunięto z shortlisty.',
    refusals: {
      '42501': NO_ACCESS,
      PT409: 'Nic nie usunięto: shortlista zmieniła się po otwarciu strony. Odśwież stronę i sprawdź ponownie.',
      '55000': NO_CURRENT, PT404: GONE, '22023': SAVE_FAILED, '57014': SAVE_FAILED,
    },
    act: actions => actions.removeFromShortlist(route, ids.entry, {}, new FormData()),
  },
};

// Odpowiedzi RPC, przy których nie wiadomo, czy zapis przeszedł: brak odpowiedzi, 5xx z JSON i bez JSON, błąd bez kodu lub z pustym kodem.
const unknownReplies = {
  'zerwane połączenie': async () => { throw new TypeError(RAW); },
  '503 z JSON': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '500 bez kodu': json(500, { message: RAW }),
  '400 z pustym kodem': json(400, { code: '', message: RAW, details: RAW, hint: null }),
};
const saved = async () => new Response(null, { status: 204 });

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

function formOf(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

// Odczyty (wpis i ostatnia analiza) zwracają poprawne dane; RPC zwraca odpowiedź podaną w teście.
async function scenario(command, reply) {
  const calls = [], reads = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => {
      const { pathname } = new URL(String(input));
      if (pathname.startsWith('/rest/v1/rpc/')) { calls.push(pathname.slice('/rest/v1/rpc/'.length)); return reply(); }
      reads.push(pathname);
      if (pathname === '/rest/v1/screening_analysis_versions') return json(200, { id: ids.analysis })();
      if (pathname === '/rest/v1/recruitment_shortlist_entries') return json(200, { id: ids.entry, removed_at: null })();
      throw new Error(`unexpected request ${pathname}`);
    } },
  });
  const lib = '../../../../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'screening-evidence']: evidence,
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: { companyAccess: async () => ({ client, canEdit: true }) },
    [lib + 'screening-flow']: { loadScreeningContext: async () => ({}), runScreeningCommand: async () => assert.fail('unexpected command') },
    [lib + 'screening-dispatch']: { dispatchScreeningWorker: async () => assert.fail('unexpected dispatch'), screeningAiUserEnabled: () => false },
    [lib + 'screening-ui']: screeningUi,
    [lib + 'screening-shortlist']: shortlist,
    [lib + 'write-result']: writeResult,
  });
  const result = await command.act(actions);
  assert.deepEqual(reads, command.reads, 'odczyty przed RPC muszą się udać');
  return { result, calls, revalidated };
}

for (const [name, command] of Object.entries(commands)) {
  for (const [replyName, reply] of Object.entries(unknownReplies)) {
    test(`${name}: ${replyName} to wynik nieznany, RPC wysłane raz`, async () => {
      const { result, calls, revalidated } = await scenario(command, reply);
      assert.deepEqual(result, { error: command.unknown, unknown: true });
      assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
      assert.deepEqual(calls, [command.rpc]);
      assert.deepEqual(revalidated, []);
    });
  }

  for (const [code, sentence] of Object.entries(command.refusals)) {
    test(`${name}: odmowa ${code} zachowuje dotychczasowy tekst, RPC wysłane raz`, async () => {
      const reply = json(refusalStatus[code], { code, message: RAW, details: RAW, hint: null });
      const { result, calls, revalidated } = await scenario(command, reply);
      assert.deepEqual(result, { error: sentence });
      assert.deepEqual(calls, [command.rpc]);
      assert.deepEqual(revalidated, []);
    });
  }

  test(`${name}: sukces zachowuje dotychczasowy komunikat`, async () => {
    const { result, calls, revalidated } = await scenario(command, saved);
    assert.deepEqual(result, { saved: true, message: command.message });
    assert.deepEqual(calls, [command.rpc]);
    assert.equal(revalidated.length, 1);
  });
}
