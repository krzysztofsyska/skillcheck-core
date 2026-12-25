// SC-010e (issue #861): zatwierdzenie i anulowanie usunięcia oraz ustawienie i wycofanie harmonogramu retencji
// przy nieudanym odczycie firmy albo członkostwa mówią, że nic nie zmieniono i można spróbować ponownie,
// zamiast „tylko właściciel”. Dawny komunikat zostaje dla osoby niebędącej właścicielem i błędnego id firmy.
// Akcje i lib/company-access.ts działają naprawdę, z prawdziwym next/navigation; atrapą jest klient bazy
// (z sesją). Dane syntetyczne. SC-010f (issue #888): brak sesji i brak firmy idą dalej jako przekierowanie
// i „nie znaleziono”.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as preview from '../lib/erasure-preview.ts';
import * as polishDates from '../lib/polish-date-time.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1), ownerId = uuid(3), memberId = uuid(4), otherCompanyId = uuid(9);
const requestKey = uuid(7), ticketId = uuid(8), requestId = uuid(10), resultId = uuid(20);
const RAW = 'SYNTETYCZNY SUROWY BŁĄD';

const OWNER_ONLY = 'Ta czynność jest dostępna wyłącznie właścicielowi firmy.';
const TEMPORARY = 'Nic nie zmieniono z powodu chwilowego błędu. Spróbuj ponownie.';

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
  mod.require = id => (id.endsWith('/lib/polish-date-time') ? polishDates : Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}
const lifecycle = load('lib/erasure-lifecycle.ts', { './erasure-preview': preview });
const scheduler = load('lib/retention-scheduler.ts', { './erasure-preview': preview });
// Prawdziwe wyjątki Next.js: SC-010f (#888) sprawdza, że akcje ich nie zamieniają na odmowę.
const navigation = createRequire(import.meta.url)('next/navigation');
const TO_LOGIN = /^NEXT_REDIRECT;.*\/login;/, NOT_FOUND = /^NEXT_HTTP_ERROR_FALLBACK;404$/;

const statusRow = { request_id: requestId, status: 'cancelled', phase: 'cancelled', generation: 2,
  scope_kind: 'candidate_record', candidate_count: 1, created_at: '2026-10-01T10:00:00Z',
  cancelled_at: '2026-10-01T10:05:00Z', execution_enabled: false, blockers: [], can_cancel: false };

/** errors: tabela -> odpowiedź z błędem zamiast wiersza. */
function setup({ role = 'owner', signedIn = true, errors = {} } = {}) {
  const userId = role === 'owner' ? ownerId : memberId;
  const rows = {
    companies: [{ id: companyId, owner_id: ownerId }],
    company_members: role === 'owner' || role === 'outsider' ? [] : [{ company_id: companyId, user_id: memberId, role }],
  };
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: userId } : null } }) },
    from(table) {
      const filters = [];
      const query = {
        select: () => query,
        eq: (column, value) => { filters.push([column, value]); return query; },
        maybeSingle: async () => errors[table]
          ?? { data: rows[table].find(row => filters.every(([c, v]) => row[c] === v)) ?? null, error: null },
      };
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'get_erasure_status') return { data: statusRow, error: null };
      return { data: resultId, error: null };
    },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const mocks = {
    '../../../../lib/company-access': access,
    '../../../../lib/erasure-preview': preview,
    '../../../../lib/erasure-lifecycle': lifecycle,
    '../../../../lib/retention-scheduler': scheduler,
  };
  const erasure = load('app/dashboard/[companyId]/retention/actions.ts', mocks);
  const schedule = load('app/dashboard/[companyId]/retention/scheduler-actions.ts', mocks);
  return { erasure, schedule, calls };
}

const form = () => {
  const f = new FormData();
  f.set('confirmed', 'on');
  f.set('request_key', requestKey);
  f.set('preview_ticket_id', ticketId);
  f.set('request_id', requestId);
  f.set('generation', '1');
  f.set('execution_mode', 'suggest_only');
  f.set('policy_revision', '1');
  f.set('expected_revision', '1');
  f.set('max_batch', '10');
  return f;
};

const ACTIONS = [
  { name: 'authorizeErasure', run: (s, company) => s.erasure.authorizeErasure(company, {}, form()),
    rpcs: ['request_candidate_erasure'] },
  { name: 'cancelErasure', run: (s, company) => s.erasure.cancelErasure(company, {}, form()),
    rpcs: ['cancel_candidate_erasure', 'get_erasure_status'] },
  { name: 'configureSchedule', run: (s, company) => s.schedule.configureSchedule(company, {}, form()),
    rpcs: ['configure_retention_schedule'] },
  { name: 'revokeSchedule', run: (s, company) => s.schedule.revokeSchedule(company, {}, form()),
    rpcs: ['revoke_retention_schedule'] },
];

async function refused(action, options, expected, { company = companyId, label = '' } = {}) {
  const s = setup(options);
  const result = await action.run(s, company);
  assert.deepEqual(result, { error: expected }, label);
  assert.ok(!JSON.stringify(result).includes(RAW), label);
  assert.deepEqual(s.calls, [], label);
}

/** Wyjątek Next.js wychodzi z akcji (przekierowanie albo „nie znaleziono”), a baza nic nie zapisuje. */
async function passes(call, options, digest, label = '') {
  const s = setup(options);
  await assert.rejects(async () => call(s), error => { assert.match(String(error?.digest), digest, label); return true; }, label);
  assert.deepEqual(s.calls, [], label);
}

for (const action of ACTIONS) {
  const { name } = action;

  test(`${name}: nieudany odczyt firmy (także bez kodu) mówi o chwilowym błędzie, bez RPC`, async () => {
    for (const code of FAILURES) await refused(action, { errors: { companies: failure(code) } }, TEMPORARY, { label: `${code}` });
  });

  test(`${name}: nieudany odczyt członkostwa (także bez kodu) mówi o chwilowym błędzie, bez RPC`, async () => {
    for (const code of FAILURES) await refused(action, { errors: { company_members: failure(code) } }, TEMPORARY, { label: `${code}` });
  });

  test(`${name}: osoba niebędąca właścicielem jak dotąd`, async () => {
    for (const role of ['recruiter', 'viewer', 'outsider']) await refused(action, { role }, OWNER_ONLY, { label: role });
  });

  test(`${name}: błędny id firmy (22P02) jak dotąd`, async () => {
    await refused(action, { errors: { companies: failure('22P02') } }, OWNER_ONLY, { company: '-'.repeat(36), label: '22P02' });
  });

  test(`${name}: brak sesji prowadzi do logowania, brak firmy to „nie znaleziono”`, async () => {
    await passes(s => action.run(s, companyId), { signedIn: false }, TO_LOGIN, 'brak sesji');
    await passes(s => action.run(s, 'zly-adres'), {}, NOT_FOUND, 'błędny adres');
    await passes(s => action.run(s, otherCompanyId), {}, NOT_FOUND, 'brak firmy');
  });

  test(`${name}: udany odczyt wywołuje właściwą funkcję`, async () => {
    const s = setup();
    const result = await action.run(s, companyId);
    assert.equal(result.error, undefined);
    assert.ok(result.saved);
    assert.deepEqual(s.calls, action.rpcs);
  });
}

// Formularze zamieniają utratę połączenia na „nie otrzymano potwierdzenia”. Wyjątki Next.js z akcji nie są taką
// utratą: muszą iść dalej, bo inaczej osoba bez dostępu czyta, że ma ponowić.
const erasureForms = 'app/dashboard/[companyId]/retention/forms.tsx';
const FORMS = [
  { name: 'zasady przechowywania', file: 'app/dashboard/[companyId]/candidates/[candidateId]/retention/forms.tsx',
    component: 'PolicyForm', action: 'saveRetentionPolicy', module: './actions', props: { companyId, candidateId: uuid(2), revision: 0, rules: [] } },
  { name: 'anulowanie usunięcia', file: erasureForms, component: 'CancelErasureForm', action: 'cancelErasure', module: './actions',
    props: { companyId, request: { request_id: requestId, generation: 1, can_cancel: true } } },
  { name: 'wycofanie harmonogramu', file: 'app/dashboard/[companyId]/retention/scheduler-forms.tsx', component: 'ScheduleRevocation',
    action: 'revokeSchedule', module: './scheduler-actions', props: { companyId, schedule: { revision: 1, revoked: false } } },
];
for (const item of FORMS) test(`formularz, ${item.name}: przepuszcza wyjątki Next.js, a utratę połączenia opisuje jak dotąd`, async () => {
  let submit, thrown;
  const actions = new Proxy({}, { get: (_, key) => key === '__esModule' ? undefined : async () => { throw thrown; } });
  const lib = Object.fromEntries(['../../../../', '../../../../../../'].flatMap(up => [
    [up + 'lib/erasure-preview', preview], [up + 'lib/erasure-lifecycle', lifecycle], [up + 'lib/retention-scheduler', scheduler]]));
  const forms = load(item.file, { ...lib, [item.module]: actions, '../../../retention/forms': { ErasureAuthorization: () => null },
    react: { ...React, useActionState(callback) { submit = callback; return [{}, () => {}, false]; } },
    'next/navigation': { ...navigation, unstable_rethrow: navigation.unstable_rethrow, useRouter: () => ({ refresh() {}, replace() {} }) } });
  renderToStaticMarkup(React.createElement(forms[item.component], item.props));
  for (const raise of [() => navigation.redirect('/login'), () => navigation.notFound()]) {
    try { raise(); } catch (error) { thrown = error; }
    await assert.rejects(() => submit({}, form()), error => error === thrown);
  }
  thrown = new Error(RAW);
  const lost = await submit({}, form());
  assert.match(lost.error, /^Nie otrzymano potwierdzenia/);
  assert.ok(!lost.error.includes(RAW));
});
