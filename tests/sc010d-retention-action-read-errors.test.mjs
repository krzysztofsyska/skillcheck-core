// SC-010d (issue #844): czynności retencji przy nieudanym odczycie mówią, że nic nie zrobiono i można
// spróbować ponownie, zamiast „tylko właściciel” albo „rekord niedostępny”. Dawne komunikaty zostają dla osoby
// niebędącej właścicielem, braku kandydata i błędnego id (22P02). Akcje i lib/company-access.ts działają
// naprawdę, z prawdziwym next/navigation; atrapą jest klient bazy (z sesją). Dane syntetyczne.
// SC-010f (issue #888): brak sesji i brak firmy idą dalej jako przekierowanie i „nie znaleziono”.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as preview from '../lib/erasure-preview.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1), candidateId = uuid(2), ownerId = uuid(3), memberId = uuid(4);
const foreignCandidateId = uuid(5), missingCandidateId = uuid(6), requestKey = uuid(7), ticketId = uuid(8);
const otherCompanyId = uuid(9);
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';

const OWNER_ONLY = 'Ta czynność jest dostępna wyłącznie właścicielowi firmy.';
const UNAVAILABLE = 'Rekord jest niedostępny. Sprawdź listę żądań.';
const SAVE_TEMPORARY = 'Nic nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
const PREVIEW_TEMPORARY = 'Nie przygotowano podglądu z powodu chwilowego błędu. Spróbuj ponownie.';
const TICKET_TEMPORARY = 'Nie przygotowano żądania z powodu chwilowego błędu. Nic nie usunięto. Spróbuj ponownie.';
const SEARCH_DENIED = 'Nie udało się sprawdzić uprawnień.';

const failure = code => ({ data: null, error: { code, message: RAW, details: RAW, hint: RAW } });
// 57014: przekroczony czas zapytania; pusty kod: błąd sieci w postgrest-js; XX000 i 42501: inne błędy bazy.
const FAILURES = ['57014', '', 'XX000', '42501', undefined];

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
// Prawdziwe wyjątki Next.js: SC-010f (#888) sprawdza, że akcje ich nie zamieniają na odmowę.
const navigation = createRequire(import.meta.url)('next/navigation');
const TO_LOGIN = /^NEXT_REDIRECT;.*\/login;/, NOT_FOUND = /^NEXT_HTTP_ERROR_FALLBACK;404$/;

const previewRow = { scope_kind: 'candidate_record', candidate_count: 1, counts: { 'public.candidates': 1 },
  blockers: ['execution_not_implemented'], policy_revision: 1, resolution_revision: null, manifest_hash: 'hash',
  schema_signature: 'sig', generated_at: '2026-10-01T10:00:00Z', expires_at: '2026-10-01T10:15:00Z' };

/** errors: tabela -> odpowiedź z błędem zamiast wiersza. */
function setup({ role = 'owner', signedIn = true, errors = {} } = {}) {
  const userId = role === 'owner' ? ownerId : memberId;
  const rows = {
    companies: [{ id: companyId, owner_id: ownerId }],
    company_members: role === 'owner' ? [] : [{ company_id: companyId, user_id: memberId, role }],
    candidates: [{ id: candidateId, company_id: companyId, last_name: 'Fikcyjna' }, { id: foreignCandidateId, company_id: otherCompanyId, last_name: 'Obca' }],
  };
  const calls = [], reads = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: userId } : null } }) },
    from(table) {
      const filters = [];
      const found = () => rows[table].filter(row => filters.every(([c, v, after]) => (after ? row[c] > v : row[c] === v)));
      const query = {
        select: () => query,
        eq: (column, value) => { filters.push([column, value]); return query; },
        gt: (column, value) => { filters.push([column, value, true]); return query; },
        order: () => query,
        limit: () => query,
        maybeSingle: async () => { reads.push(table); return errors[table] ?? { data: found()[0] ?? null, error: null }; },
        then: (resolve, reject) => Promise.resolve({ data: found(), error: null }).then(resolve, reject),
      };
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'preview_candidate_erasure') return { data: previewRow, error: null };
      if (name === 'issue_candidate_erasure_preview') return { data: { ...previewRow, preview_ticket_id: ticketId }, error: null };
      return { data: uuid(20), error: null };
    },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const retention = load('app/dashboard/[companyId]/candidates/[candidateId]/retention/actions.ts', {
    '../../../../../../lib/company-access': access,
    '../../../../../../lib/erasure-preview': preview,
  });
  const ticket = load('app/dashboard/[companyId]/retention/actions.ts', {
    '../../../../lib/company-access': access,
    '../../../../lib/erasure-preview': preview,
    '../../../../lib/erasure-lifecycle': lifecycle,
  });
  return { retention, ticket, calls, reads };
}

const form = () => {
  const f = new FormData();
  f.set('revision', '0');
  f.set('request_key', requestKey);
  f.set('scope_kind', 'candidate_record');
  f.set('confirmed', 'on');
  f.set('enabled_candidate', 'on');
  f.set('trigger_candidate', 'record_created');
  f.set('duration_candidate', '30');
  f.set('hold_candidate', '7');
  return f;
};

const ACTIONS = [
  { name: 'saveRetentionPolicy', temporary: SAVE_TEMPORARY, missing: OWNER_ONLY,
    run: (s, company, candidate) => s.retention.saveRetentionPolicy(company, candidate, {}, form()),
    rpc: 'configure_candidate_retention_policy' },
  { name: 'confirmSubject', temporary: SAVE_TEMPORARY, missing: OWNER_ONLY,
    run: (s, company, candidate) => s.retention.confirmSubject(company, candidate, {}, form()),
    rpc: 'confirm_erasure_subject' },
  { name: 'previewErasure', temporary: PREVIEW_TEMPORARY, missing: OWNER_ONLY,
    run: (s, company, candidate) => s.retention.previewErasure(company, candidate, {}, form()),
    rpc: 'preview_candidate_erasure' },
  { name: 'issueErasureTicket', temporary: TICKET_TEMPORARY, missing: UNAVAILABLE,
    run: (s, company, candidate) => s.ticket.issueErasureTicket(company, candidate, {}, form()),
    rpc: 'issue_candidate_erasure_preview' },
];

async function refused(action, options, expected, { company = companyId, candidate = candidateId, label = '' } = {}) {
  const s = setup(options);
  const result = await action.run(s, company, candidate);
  assert.deepEqual(result, { error: expected }, label);
  assert.ok(!JSON.stringify(result).includes(RAW), label);
  assert.deepEqual(s.calls, [], label);
  return s;
}

/** Wyjątek Next.js wychodzi z akcji (przekierowanie albo „nie znaleziono”), a baza nic nie zapisuje. */
async function passes(call, options, digest, label = '') {
  const s = setup(options);
  await assert.rejects(async () => call(s), error => { assert.match(String(error?.digest), digest, label); return true; }, label);
  assert.deepEqual(s.calls, [], label);
}

for (const action of ACTIONS) {
  const { name } = action;

  test(`${name}: nieudany odczyt kandydata (także bez kodu) mówi o chwilowym błędzie, bez RPC`, async () => {
    for (const code of FAILURES) await refused(action, { errors: { candidates: failure(code) } }, action.temporary, { label: `${code}` });
  });

  test(`${name}: nieudany odczyt firmy albo członkostwa mówi o chwilowym błędzie, bez RPC`, async () => {
    for (const table of ['companies', 'company_members']) {
      for (const code of FAILURES) await refused(action, { errors: { [table]: failure(code) } }, action.temporary, { label: `${table} ${code}` });
    }
  });

  test(`${name}: brak kandydata i kandydat innej firmy jak dotąd`, async () => {
    await refused(action, {}, action.missing, { candidate: missingCandidateId, label: 'brak' });
    await refused(action, {}, action.missing, { candidate: foreignCandidateId, label: 'inna firma' });
  });

  test(`${name}: błędny id (22P02) jak dotąd`, async () => {
    const malformed = 'zly-adres';
    const expected = name === 'issueErasureTicket' ? OWNER_ONLY : action.missing;
    await refused(action, { errors: { candidates: failure('22P02') } }, expected, { candidate: malformed, label: 'kandydat' });
    await refused(action, { errors: { companies: failure('22P02') } }, OWNER_ONLY, { company: '-'.repeat(36), label: 'firma, 22P02' });
  });

  test(`${name}: brak sesji prowadzi do logowania, brak firmy to „nie znaleziono”`, async () => {
    await passes(s => action.run(s, companyId, candidateId), { signedIn: false }, TO_LOGIN, 'brak sesji');
    await passes(s => action.run(s, 'zly-adres', candidateId), {}, NOT_FOUND, 'błędny adres');
    await passes(s => action.run(s, otherCompanyId, candidateId), {}, NOT_FOUND, 'brak firmy');
  });

  test(`${name}: osoba niebędąca właścicielem jak dotąd, bez odczytu kandydata`, async () => {
    for (const role of ['recruiter', 'viewer']) {
      for (const errors of [{}, { candidates: failure('57014') }]) {
        const s = await refused(action, { role, errors }, OWNER_ONLY, { label: role });
        assert.ok(!s.reads.includes('candidates'), role);
      }
    }
  });

  test(`${name}: udany odczyt wywołuje właściwą funkcję`, async () => {
    const s = setup();
    const result = await action.run(s, companyId, candidateId);
    assert.equal(result.error, undefined);
    assert.ok(result.saved || result.preview || result.ticket);
    assert.deepEqual(s.calls, [action.rpc]);
  });
}

test('searchSubjectCandidates: komunikat jak dotąd dla każdej odmowy i nieudanego odczytu', async () => {
  for (const options of [{ errors: { candidates: failure('57014') } }, { errors: { companies: failure('') } }, { role: 'recruiter' }]) {
    const s = setup(options);
    assert.deepEqual(await s.retention.searchSubjectCandidates(companyId, candidateId, '', null),
      { error: SEARCH_DENIED, candidates: [], next: null });
  }
});

test('searchSubjectCandidates: brak sesji prowadzi do logowania, brak firmy to „nie znaleziono”', async () => {
  const search = company => s => s.retention.searchSubjectCandidates(company, candidateId, '', null);
  await passes(search(companyId), { signedIn: false }, TO_LOGIN, 'brak sesji');
  await passes(search('zly-adres'), {}, NOT_FOUND, 'błędny adres');
  await passes(search(otherCompanyId), {}, NOT_FOUND, 'brak firmy');
});

test('searchSubjectCandidates: udane wyszukiwanie bez zmian', async () => {
  const s = setup();
  const result = await s.retention.searchSubjectCandidates(companyId, candidateId, '', null);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.candidates.map(c => c.id), [candidateId]);
  assert.equal(result.next, null);
});
