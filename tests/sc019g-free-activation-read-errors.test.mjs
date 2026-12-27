// ROADMAP R7 SC-019g (issue #875): chwilowy błąd odczytu firmy przy aktywacji FREE nie może rzucać wyjątku, bo ekran
// błędu zastępuje stronę i właściciel nie wie, czy pakiet się włączył. Prawdziwe są akcja, strona pakietów, companyAccess,
// accessForSave, przebieg aktywacji, odczyt wykazu VAT i wyjątki next/navigation; atrapy dla klienta bazy, next/cache
// i globalnego fetch. Żadnych prawdziwych wywołań sieci. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as flow from '../lib/sc19-trial-auto-flow.ts';

const companyId = 'aaaaaaaa-1111-4222-8333-444444444444';
const ownerId = '66666666-1111-4222-8333-444444444444';
const memberId = '55555555-1111-4222-8333-444444444444';
const NIP = '5261040828', TYPED = '526-104-08-28';
const RAW = 'synthetic raw database message';
const NOTICE = 'Pakiet FREE nie został aktywowany z powodu chwilowego błędu. Podaj NIP i spróbuj ponownie.';
const billing = `/dashboard/${companyId}/billing`;
const failed = { data: null, error: { code: '57014', message: RAW } };
const navigation = createRequire(import.meta.url)('next/navigation');

function load(file, mocks = {}) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}

const rows = {
  companies: { id: companyId, owner_id: ownerId, name: 'Firma Testowa' },
  company_members: { role: 'recruiter' },
};
const registry = { result: { requestId: 'req-synthetic-0001', subject: {
  nip: NIP, name: 'FIRMA TESTOWA SP Z OO', statusVat: 'Czynny', workingAddress: 'ul. Testowa 1, 00-001 Warszawa' } } };

// `reads` nadpisuje wynik odczytu tabeli i może się zmieniać między wywołaniami; `claim` to błąd sc19_claim_trial.
function setup({ reads = {}, user = { id: ownerId }, claim = null } = {}) {
  const calls = [], requests = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name) {
      if (name === 'sc19_package_sizes') return { data: [{ plan: 'FREE', credits: 5 }, { plan: 'PRESELEKCJA', credits: 60 }], error: null };
      if (name === 'sc19_get_balance') return { data: [], error: null };
      calls.push(name);
      if (name === 'sc19_claim_trial') return { data: null, error: claim };
      if (name === 'sc19_auto_free_precheck') return { data: [{ allowed: true, reason: null }], error: null };
      return { data: [{ outcome: 'granted' }], error: null };
    },
  };
  const next = { 'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation };
  const lib = '../../../../lib/';
  const access = load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } });
  const action = load('app/dashboard/[companyId]/billing/actions.ts', {
    ...next, [lib + 'company-access']: access, [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'sc19-trial-auto-server']: { activateFreeWithWhitelist: flow.activateFreeWithWhitelist, trialStore: flow.trialStore },
  }).activateSc19Free;
  const page = load('app/dashboard/[companyId]/billing/page.tsx', {
    'next/link': ({ children, href }) => React.createElement('a', { href }, children),
    [lib + 'company-access']: access, './actions': { activateSc19Free() {} },
    [lib + 'sc19-package-sizes']: load('lib/sc19-package-sizes.ts'),
    [lib + 'sc19-company-catalog']: load('lib/sc19-company-catalog.ts'),
    [lib + 'pricing/cv-pool']: load('lib/pricing/cv-pool.ts'),
  }).default;
  return { action, page, calls, requests, revalidated };
}

const LOGS = ['log', 'info', 'warn', 'error', 'debug'];
async function withEnvironment(run, work) {
  const env = { SC19_PACKAGES_ENABLED: 'true', SC19_CATALOG_ENABLED: 'false', SC19_TRIAL_AUTO_SECRET: 'synthetic-only-'.repeat(4) };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const original = Object.fromEntries(LOGS.map(name => [name, console[name]])), fetchBefore = globalThis.fetch;
  Object.assign(process.env, env);
  run.logs = [];
  for (const name of LOGS) console[name] = (...args) => { run.logs.push(format(...args)); };
  globalThis.fetch = async url => { run.requests.push(String(url)); return { status: 200, ok: true, json: async () => registry }; };
  try { return await work(); }
  finally {
    globalThis.fetch = fetchBefore;
    Object.assign(console, original);
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

// Wynik akcji: adres przekierowania albo inny wyjątek. NIP nie może trafić do adresu ani do żadnego logu.
async function activate(run, nip = TYPED) {
  const form = new FormData();
  form.set('companyId', companyId);
  form.set('nip', nip);
  run.url = undefined; run.thrown = undefined;
  await withEnvironment(run, async () => {
    try { await run.action(form); } catch (error) { run.thrown = error; }
  });
  const digest = String(run.thrown?.digest);
  if (digest.startsWith('NEXT_REDIRECT;')) run.url = digest.split(';').slice(2, -2).join(';');
  for (const text of [digest, ...run.logs]) for (const value of [NIP, TYPED]) assert.ok(!text.includes(value), 'NIP w adresie lub logu');
  return run;
}
const render = (run, status) => withEnvironment(run, async () => renderToStaticMarkup(await run.page({
  params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status }) })));
const untouched = run => { assert.deepEqual(run.calls, []); assert.deepEqual(run.requests, []); assert.deepEqual(run.revalidated, []); };

for (const table of ['companies', 'company_members'])
  test(`chwilowy błąd odczytu ${table} wraca na stronę pakietów i niczego nie aktywuje`, async () => {
    const run = await activate(setup({ reads: { [table]: failed } }));
    assert.equal(run.url, `${billing}?status=retry`);
    untouched(run);
  });

test('strona pakietów mówi po polsku, że nic nie aktywowano, i nadal pokazuje formularz', async () => {
  const html = await render(setup(), 'retry');
  assert.ok(html.includes(`<p role="status" class="notice">${NOTICE}</p>`));
  assert.match(html, /name="nip"/);
  // Przekierowanie czyści pole, więc strona nie może obiecywać, że wpisany NIP został.
  assert.doesNotMatch(html, /pozostaje w formularzu|Skontaktuj się z obsługą/);
  assert.ok(!html.includes(NIP) && !html.includes(RAW));
});

test('ponowna próba po błędzie odczytu aktywuje FREE raz', async () => {
  const reads = { companies: failed };
  const run = await activate(setup({ reads }));
  assert.equal(run.url, `${billing}?status=retry`);
  untouched(run);
  delete reads.companies;
  await activate(run);
  assert.equal(run.url, `${billing}?status=activated`);
  assert.deepEqual(run.calls, ['sc19_claim_trial']);
});

test('brak sesji nadal przekierowuje do logowania', async () => {
  const run = await activate(setup({ user: null }));
  assert.equal(run.url, '/login');
  untouched(run);
});

test('brak firmy to nadal „nie znaleziono”', async () => {
  const run = await activate(setup({ reads: { companies: { data: null, error: null } } }));
  assert.equal(run.thrown?.digest, 'NEXT_HTTP_ERROR_FALLBACK;404');
  untouched(run);
});

test('członek firmy, który nie jest właścicielem, dostaje dotychczasową odmowę', async () => {
  const run = await activate(setup({ user: { id: memberId } }));
  assert.equal(run.url, `${billing}?status=forbidden`);
  untouched(run);
});

test('właściciel aktywuje FREE po potwierdzeniu w (podstawionym) wykazie VAT', async () => {
  const run = await activate(setup({ claim: { code: '42501', message: 'sc19_trial_requires_verified_company' } }));
  assert.equal(run.url, `${billing}?status=activated`);
  assert.deepEqual(run.calls, ['sc19_claim_trial', 'sc19_auto_free_precheck', 'sc19_auto_claim_trial']);
  assert.equal(run.requests.length, 1);
  assert.deepEqual(run.revalidated, [billing]);
  assert.deepEqual(run.logs, ['sc19_trial_auto granted -']);
});

test('pozostałe wyniki aktywacji bez zmian', async () => {
  for (const [claim, status] of [[{ code: '23505' }, 'taken'], [{ code: '22023' }, 'invalid'], [{ code: 'XX000', message: RAW }, 'failed']]) {
    const run = await activate(setup({ claim }));
    assert.equal(run.url, `${billing}?status=${status}`);
    assert.deepEqual(run.calls, ['sc19_claim_trial']);
  }
  const long = await activate(setup(), '1'.repeat(21));
  assert.equal(long.url, `${billing}?status=invalid`);
  untouched(long);
});
