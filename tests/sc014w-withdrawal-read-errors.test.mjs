// R1 SC-014w część 2 (issue #871): chwilowy błąd odczytu przy zapisie wycofania nie mówi „nie wiemy, czy
// wycofanie zostało zapisane”, bo nic nie wysłano. Akcja recordWithdrawal, form.tsx i lib/company-access.ts
// działają naprawdę; atrapą są klient bazy (sesja, wyniki odczytów, RPC) i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import * as withdrawal from '../lib/application-withdrawal.ts';
import * as report from '../lib/screening-report.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, create } = TestRenderer;
const navigation = createRequire(import.meta.url)('next/navigation');
const { WITHDRAWAL_CONFIRMATION, withdrawalMessages } = withdrawal;
const RAW = 'synthetic raw database message';
const route = { companyId: randomUUID(), candidateId: randomUUID(), applicationId: randomUUID() };
const ownerId = randomUUID(), recruitmentId = randomUUID();
const requestKey = randomUUID();
const readFailed = { error: withdrawalMessages.readFailed };

const root = fileURLToPath(new URL('../', import.meta.url));
function load(file, mocks) {
  const absolute = root + file;
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.paths = Module._nodeModulePaths(root);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}

const dir = 'app/dashboard/[companyId]/candidates/[candidateId]/withdrawal/[applicationId]/';
const lib = '../../../../../../../lib/';

// `fail`: odczyty, które się psują. 'error' to zwrócony błąd, 'throw' to wyjątek. Obiekt jest zwracany,
// więc test może go zmienić między wywołaniami (ponowienie).
function setup({ signedIn = true, readOnly = false, fail = {}, rpc = () => ({ data: { withdrawn: true }, error: null }),
  application = { id: route.applicationId, recruitment_id: recruitmentId, status: 'new' } } = {}) {
  const rpcs = [], revalidated = [];
  const rows = {
    companies: { id: route.companyId, owner_id: readOnly ? randomUUID() : ownerId },
    company_members: null,
    applications: application,
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: ownerId } : null }, error: null }) },
    from(table) {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => {
        if (fail[table] === 'throw') throw new Error(RAW);
        if (fail[table] === 'error') return { data: null, error: { message: RAW, code: '08006' } };
        return { data: rows[table], error: null };
      } };
      return query;
    },
    async rpc(name, args) { rpcs.push([name, args]); return rpc(); },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const actionAccess = load('lib/action-access.ts', { 'next/navigation': navigation });
  const actions = load(dir + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: actionAccess,
    [lib + 'company-access']: access,
    [lib + 'screening-report']: report,
    [lib + 'application-withdrawal']: withdrawal,
  });
  return { actions, rpcs, revalidated, fail };
}

function form() {
  const data = new FormData();
  data.set('confirmation', WITHDRAWAL_CONFIRMATION);
  data.set('request_key', requestKey);
  return data;
}

// Sprawdza, że nic nie poszło do bazy ani do cache, i że odpowiedź nie zawiera surowego błędu.
function refusedWithout({ rpcs, revalidated }, result, expected) {
  assert.deepEqual(result, expected);
  assert.equal(JSON.stringify(result).includes(RAW), false, 'surowy błąd nie trafia do formularza');
  assert.deepEqual(rpcs, []);
  assert.deepEqual(revalidated, []);
}

test('SC-014w: komunikat o chwilowym błędzie odczytu jest po polsku i nie mówi „nie wiemy”', () => {
  assert.equal(withdrawalMessages.readFailed, 'Nic nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.');
  assert.doesNotMatch(withdrawalMessages.readFailed, /nie wiemy/i);
});

for (const kind of ['error', 'throw']) {
  test(`SC-014w: błąd odczytu dostępu (${kind}) zwraca readFailed, bez RPC`, async () => {
    const run = setup({ fail: { companies: kind } });
    const result = await run.actions.recordWithdrawal(route, {}, form());
    refusedWithout(run, result, readFailed);
  });

  test(`SC-014w: błąd odczytu zgłoszenia (${kind}) zwraca readFailed, bez RPC`, async () => {
    const run = setup({ fail: { applications: kind } });
    const result = await run.actions.recordWithdrawal(route, {}, form());
    refusedWithout(run, result, readFailed);
  });
}

test('SC-014w: nieznany wynik samego zapisu (RPC) nadal mówi „nie wiemy”, a RPC idzie raz', async () => {
  const run = setup({ rpc: () => ({ data: null, error: { code: '08006', message: RAW } }) });
  const result = await run.actions.recordWithdrawal(route, {}, form());
  assert.deepEqual(result, { error: withdrawalMessages.unknown });
  assert.equal(run.rpcs.length, 1);
});

test('SC-014w: rola tylko do odczytu zwraca readOnly, bez RPC', async () => {
  const run = setup({ readOnly: true });
  const result = await run.actions.recordWithdrawal(route, {}, form());
  assert.deepEqual(result, { error: withdrawalMessages.readOnly });
  assert.deepEqual(run.rpcs, []);
});

test('SC-014w: brak zgłoszenia zwraca missing, bez RPC', async () => {
  const run = setup({ application: null });
  const result = await run.actions.recordWithdrawal(route, {}, form());
  assert.deepEqual(result, { error: withdrawalMessages.missing });
  assert.deepEqual(run.rpcs, []);
});

test('SC-014w: wygasła sesja prowadzi do logowania, bez RPC', async () => {
  const run = setup({ signedIn: false });
  await assert.rejects(() => run.actions.recordWithdrawal(route, {}, form()), error => {
    assert.match(String(error?.digest), /^NEXT_REDIRECT;.*\/login;/);
    return true;
  });
  assert.deepEqual(run.rpcs, []);
});

test('SC-014w: po ponowieniu z tym samym kluczem odczyt się udaje i zapis idzie raz z tym kluczem', async () => {
  const run = setup({ fail: { applications: 'error' } });
  assert.deepEqual(await run.actions.recordWithdrawal(route, {}, form()), readFailed);
  assert.deepEqual(run.rpcs, []);
  delete run.fail.applications;
  assert.deepEqual(await run.actions.recordWithdrawal(route, {}, form()),
    { saved: true, message: withdrawalMessages.saved });
  assert.equal(run.rpcs.length, 1);
  assert.equal(run.rpcs[0][1].request_key, requestKey);
});

test('SC-014w formularz: błąd odczytu zgłoszenia pokazuje readFailed, a zaznaczenie zostaje', async t => {
  const run = setup({ fail: { applications: 'throw' } });
  const WithdrawalForm = load(dir + 'form.tsx', {
    react: React, 'next/navigation': navigation, './actions': run.actions, [lib + 'application-withdrawal']: withdrawal,
  }).WithdrawalForm;
  let tree;
  await act(async () => { tree = create(React.createElement(WithdrawalForm, { route })); });
  t.after(() => act(async () => tree.unmount()));
  await act(async () => tree.root.findByType('input').props.onChange({ target: { checked: true } }));
  await act(async () => {
    React.startTransition(() => tree.root.findByType('form').props.action(form()));
  });
  assert.equal(tree.root.findByProps({ role: 'alert' }).children.join(''), withdrawalMessages.readFailed);
  assert.equal(tree.root.findByType('input').props.checked, true);
  assert.deepEqual(run.rpcs, []);
});

// Nieznany wynik zapisu (utracona odpowiedź): RPC się wykonało, ale wynik nie wrócił. Potem odczyt się psuje.
const unknownWrite = { data: null, error: { code: '08006', message: RAW } };
for (const path of ['companies', 'applications']) {
  for (const kind of ['error', 'throw']) {
    test(`SC-014w: po nieznanym wyniku zapisu, błąd odczytu (${path}, ${kind}) przy ponowieniu zwraca unknown, bez RPC`, async () => {
      const reply = { result: unknownWrite };
      const run = setup({ rpc: () => reply.result });
      const first = await run.actions.recordWithdrawal(route, {}, form());
      assert.deepEqual(first, { error: withdrawalMessages.unknown });
      assert.equal(run.rpcs.length, 1);

      run.fail[path] = kind;
      const second = await run.actions.recordWithdrawal(route, first, form());
      assert.deepEqual(second, { error: withdrawalMessages.unknown });
      assert.equal(JSON.stringify(second).includes(RAW), false, 'surowy błąd nie trafia do formularza');

      const third = await run.actions.recordWithdrawal(route, second, form());
      assert.deepEqual(third, { error: withdrawalMessages.unknown });
      assert.equal(run.rpcs.length, 1, 'ponowienie przy błędzie odczytu nie wysyła drugiego zapisu');
    });

    test(`SC-014w: błąd odczytu (${path}, ${kind}) po innym błędzie zwraca readFailed, nie unknown`, async () => {
      const run = setup({ fail: { [path]: kind } });
      const result = await run.actions.recordWithdrawal(route, { error: withdrawalMessages.readFailed }, form());
      refusedWithout(run, result, readFailed);
    });
  }
}

test('SC-014w: po nieznanym wyniku zapisu i udanym odczycie ponowienie z tym samym kluczem zwraca saved', async () => {
  const reply = { result: unknownWrite };
  const run = setup({ rpc: () => reply.result });
  const first = await run.actions.recordWithdrawal(route, {}, form());
  assert.deepEqual(first, { error: withdrawalMessages.unknown });
  run.fail.applications = 'error';
  const second = await run.actions.recordWithdrawal(route, first, form());
  assert.deepEqual(second, { error: withdrawalMessages.unknown });

  delete run.fail.applications;
  reply.result = { data: { withdrawn: true }, error: null };
  const third = await run.actions.recordWithdrawal(route, second, form());
  assert.deepEqual(third, { saved: true, message: withdrawalMessages.saved });
  assert.equal(run.rpcs.length, 2);
  assert.equal(run.rpcs[1][1].request_key, requestKey);
  assert.equal(run.rpcs[0][1].request_key, requestKey);
});

test('SC-014w formularz: po nieznanym wyniku zapisu i błędzie odczytu przy ponowieniu widać „Nie wiemy…”', async t => {
  const reply = { result: unknownWrite };
  const run = setup({ rpc: () => reply.result });
  const WithdrawalForm = load(dir + 'form.tsx', {
    react: React, 'next/navigation': navigation, './actions': run.actions, [lib + 'application-withdrawal']: withdrawal,
  }).WithdrawalForm;
  let tree;
  await act(async () => { tree = create(React.createElement(WithdrawalForm, { route })); });
  t.after(() => act(async () => tree.unmount()));
  await act(async () => tree.root.findByType('input').props.onChange({ target: { checked: true } }));
  const submit = async () => act(async () => {
    React.startTransition(() => tree.root.findByType('form').props.action(form()));
  });
  await submit();
  assert.equal(tree.root.findByProps({ role: 'alert' }).children.join(''), withdrawalMessages.unknown);

  run.fail.applications = 'throw';
  await submit();
  assert.equal(tree.root.findByProps({ role: 'alert' }).children.join(''), withdrawalMessages.unknown);
  assert.equal(run.rpcs.length, 1);
});
