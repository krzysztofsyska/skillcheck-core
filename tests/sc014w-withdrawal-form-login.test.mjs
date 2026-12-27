// R1 SC-014w część 1 (issue #871): po wygaśnięciu sesji zapis wycofania prowadzi do logowania, a nie do
// „nie wiemy, czy wycofanie zostało zapisane”. form.tsx, actions.ts i lib/company-access.ts działają naprawdę,
// z prawdziwym next/navigation; atrapą jest klient bazy (z sesją) i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import ts from 'typescript';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import * as withdrawal from '../lib/application-withdrawal.ts';
import * as report from '../lib/screening-report.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, create } = TestRenderer;
const navigation = createRequire(import.meta.url)('next/navigation');
const route = { companyId: randomUUID(), candidateId: randomUUID(), applicationId: randomUUID() };
const ownerId = randomUUID(), recruitmentId = randomUUID();
const { WITHDRAWAL_CONFIRMATION, withdrawalMessages } = withdrawal;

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

function setup({ signedIn = true } = {}) {
  const rpcs = [];
  const rows = {
    companies: { id: route.companyId, owner_id: ownerId },
    company_members: null,
    applications: { id: route.applicationId, recruitment_id: recruitmentId, status: 'new' },
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: signedIn ? { id: ownerId } : null }, error: null }) },
    from(table) {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: rows[table], error: null }) };
      return query;
    },
    async rpc(name, args) { rpcs.push([name, args]); return { data: { withdrawn: true }, error: null }; },
  };
  const access = load('lib/company-access.ts', { 'next/navigation': navigation, './supabase/server': { createClient: async () => client } });
  const actionAccess = load('lib/action-access.ts', { 'next/navigation': navigation });
  const actions = load(dir + 'actions.ts', {
    'next/cache': { revalidatePath() {} },
    [lib + 'action-access']: actionAccess,
    [lib + 'company-access']: access,
    [lib + 'screening-report']: report,
    [lib + 'application-withdrawal']: withdrawal,
  });
  return { actions, rpcs };
}

const loadForm = (actions, react = React) => load(dir + 'form.tsx', {
  react, 'next/navigation': navigation, './actions': actions, [lib + 'application-withdrawal']: withdrawal,
}).WithdrawalForm;

test('SC-014w: wygasła sesja wypuszcza z formularza przekierowanie do logowania, bez RPC', async () => {
  const { actions, rpcs } = setup({ signedIn: false });
  let submit;
  const Form = loadForm(actions, { ...React, useActionState(callback) { submit = callback; return [{}, () => {}, false]; } });
  renderToStaticMarkup(React.createElement(Form, { route }));
  const data = new FormData();
  data.set('confirmation', WITHDRAWAL_CONFIRMATION);
  await assert.rejects(() => submit({}, data), error => {
    assert.match(String(error?.digest), /^NEXT_REDIRECT;.*\/login;/);
    return true;
  });
  assert.deepEqual(rpcs, []);
});

test('SC-014w: utracona odpowiedź to nadal „nie wiemy”, a ponowienie wysyła ten sam request_key', async t => {
  const { actions, rpcs } = setup();
  let lose = true;
  // Akcja zapisuje naprawdę, ale pierwsza odpowiedź nie wraca do przeglądarki.
  const Form = loadForm({ async recordWithdrawal(...args) {
    const result = await actions.recordWithdrawal(...args);
    if (lose) { lose = false; throw new Error('utracona odpowiedź'); }
    return result;
  } });
  let tree;
  await act(async () => { tree = create(React.createElement(Form, { route })); });
  t.after(() => act(async () => tree.unmount()));
  const submit = () => act(async () => {
    const data = new FormData();
    data.set('confirmation', WITHDRAWAL_CONFIRMATION);
    React.startTransition(() => tree.root.findByType('form').props.action(data));
  });
  await submit();
  assert.equal(tree.root.findByProps({ role: 'alert' }).children.join(''), withdrawalMessages.unknown);
  await submit();
  assert.equal(tree.root.findByProps({ role: 'status' }).children.join(''), withdrawalMessages.saved);
  assert.deepEqual(rpcs.map(([name]) => name), Array(2).fill('withdraw_competency_test_access'));
  assert.equal(new Set(rpcs.map(([, args]) => args.request_key)).size, 1);
});
