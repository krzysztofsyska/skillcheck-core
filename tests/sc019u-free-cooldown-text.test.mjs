// ROADMAP R7 SC-019u (issue #1075): 5-minutową przerwę uruchamia każde rozpoczęte sprawdzenie, także takie, którego wynik
// jest nieznany albo które nie dotarło do wykazu VAT. Komunikat nie może więc mówić, że wykaz nie potwierdził NIP-u.
// Prawdziwe są akcja, strona pakietów, companyAccess, accessForSave, przebieg aktywacji i odczyt wykazu; atrapy dla klienta
// bazy, next/cache i globalnego fetch. Samą przerwę w bazie sprawdza sc19-auto-trial-database.test.mjs. Dane syntetyczne.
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
const NIP = '5261040828', OTHER_NIP = '1234563218';
const billing = `/dashboard/${companyId}/billing`;
const navigation = createRequire(import.meta.url)('next/navigation');
const lib = '../../../../lib/';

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

const lost = { data: null, error: { code: '', message: `TypeError: fetch failed ${NIP}` } };
const active = { nip: NIP, name: 'FIRMA TESTOWA SP Z OO', statusVat: 'Czynny', workingAddress: 'ul. Testowa 1, 00-001 Warszawa' };

// Baza jak w migracji 20261103090000: dozwolone sprawdzenie wstępne zapisuje rezerwację firmy (bez względu na NIP),
// a następne dostaje COOLDOWN. `precheckLost` gubi odpowiedź po zapisie, `autoClaim` to odpowiedź na przyznanie.
function setup({ precheckLost = false, autoClaim, subject = active, secret = 'synthetic-only-'.repeat(4) } = {}) {
  const run = { requests: [], logs: [] };
  let reserved = false;
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: ownerId } } }) },
    from() {
      const query = { select: () => query, eq: () => query,
        maybeSingle: async () => ({ data: { id: companyId, owner_id: ownerId, name: 'Firma Testowa' }, error: null }) };
      return query;
    },
    async rpc(name) {
      if (name === 'sc19_package_sizes') return { data: [{ plan: 'FREE', credits: 5 }, { plan: 'PRESELEKCJA', credits: 60 }], error: null };
      if (name === 'sc19_get_balance') return { data: [], error: null };
      if (name === 'sc19_claim_trial') return { data: null, error: { code: '42501', message: 'sc19_trial_requires_verified_company' } };
      if (name === 'sc19_auto_record_failure') return { data: null, error: null };
      if (name === 'sc19_auto_claim_trial') return autoClaim;
      assert.equal(name, 'sc19_auto_free_precheck');
      if (reserved) return { data: [{ allowed: false, reason: 'COOLDOWN' }], error: null };
      reserved = true;
      return precheckLost ? lost : { data: [{ allowed: true, reason: null }], error: null };
    },
  };
  const next = { 'next/cache': { revalidatePath() {} }, 'next/navigation': navigation };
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

  async function withEnvironment(work) {
    const env = { SC19_PACKAGES_ENABLED: 'true', SC19_CATALOG_ENABLED: 'false', SC19_TRIAL_AUTO_SECRET: secret };
    const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    const names = ['log', 'info', 'warn', 'error', 'debug'];
    const original = Object.fromEntries(names.map(name => [name, console[name]])), fetchBefore = globalThis.fetch;
    Object.assign(process.env, env);
    for (const name of names) console[name] = (...args) => { run.logs.push(format(...args)); };
    globalThis.fetch = async url => {
      run.requests.push(String(url));
      return { status: 200, ok: true, json: async () => ({ result: { requestId: 'req-synthetic-0001', subject } }) };
    };
    try { return await work(); }
    finally {
      globalThis.fetch = fetchBefore;
      Object.assign(console, original);
      for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  // Status z adresu przekierowania. NIP nie może trafić do adresu ani do logu.
  run.activate = async (nip = NIP) => {
    const form = new FormData();
    form.set('companyId', companyId);
    form.set('nip', nip);
    const digest = await withEnvironment(() => action(form).then(() => assert.fail('brak przekierowania'), error => String(error?.digest ?? error)));
    for (const text of [digest, ...run.logs]) for (const value of [NIP, OTHER_NIP]) assert.ok(!text.includes(value), 'NIP w adresie lub logu');
    const [path, status] = digest.split(';').slice(2, -2).join(';').split('?status=');
    assert.equal(path, billing);
    return status;
  };
  run.notice = async status => {
    const html = await withEnvironment(async () => renderToStaticMarkup(await page({
      params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status }) })));
    assert.match(html, /name="nip"/);
    return /<p role="status" class="notice">([^<]*)<\/p>/.exec(html)?.[1];
  };
  return run;
}

const COOLDOWN = 'W ciągu ostatnich kilku minut rozpoczęliśmy już automatyczne sprawdzanie Twojej firmy, dlatego teraz nie zaczynamy kolejnego. '
  + 'Odczekaj około 5 minut, podaj NIP i spróbuj ponownie. Wykaz podatników VAT Ministerstwa Finansów ma dzienny limit zapytań, '
  + 'który dzielimy ze wszystkimi firmami, dlatego nie pytamy o tę samą firmę kilka razy pod rząd.';

// Pierwsza próba, jej status i liczba zapytań do wykazu VAT. Druga próba zawsze trafia na przerwę.
const cases = {
  'zgubiona odpowiedź sprawdzenia wstępnego, wykaz nie był pytany': [{ precheckLost: true }, 'retry', 0],
  'brak klucza na serwerze, wykaz nie był pytany': [{ secret: '' }, 'manual', 0],
  'zgubiona odpowiedź przyznania, wykaz potwierdził firmę': [{ autoClaim: lost }, 'unknown', 1],
  'cofnięte przyznanie, wykaz potwierdził firmę': [{ autoClaim: { data: null, error: { code: '40001', message: 'synthetic' } } }, 'manual', 1],
  'prawdziwa odmowa: wykaz nie zna firmy': [{ subject: null }, 'manual', 1],
};
for (const [label, [options, first, requests]] of Object.entries(cases)) {
  test(`ponowna próba w czasie przerwy: ${label}`, async () => {
    const run = setup(options);
    assert.equal(await run.activate(), first);
    assert.equal(await run.activate(), 'cooldown');
    assert.equal(run.requests.length, requests, 'ponowna próba nie pyta wykazu');
    assert.equal(await run.notice('cooldown'), COOLDOWN);
  });
}

test('po nieznanym wyniku przerwa obejmuje też inny NIP, więc tekst nie mówi o „tym NIP-ie”', async () => {
  const run = setup({ precheckLost: true });
  assert.equal(await run.activate(OTHER_NIP), 'retry');
  assert.equal(await run.activate(NIP), 'cooldown');
  assert.deepEqual(run.requests, []);
  assert.doesNotMatch(await run.notice('cooldown'), /ten NIP|potwierdzić/);
});

test('panel operatora nie twierdzi przy przerwie, że wykaz VAT był pytany', async () => {
  const at = '2026-12-01T10:00:00Z';
  const rows = { sc19_operator_package_policy: [], sc19_operator_companies: [], sc19_operator_auto_free_grants: [
    { company_id: companyId, company_name: 'Firma Testowa', nip: NIP, checked_at: at, outcome: 'refused', error_code: 'COOLDOWN' }] };
  const client = { rpc: async name => ({ data: rows[name] ?? null, error: null }) };
  const up = '../../../lib/';
  const page = load('app/operator/billing/page.tsx', {
    'server-only': {}, './actions': {}, './catalog-orders': {}, '../sales/sales.module.css': {}, '../sales/access': { salesOperator: async () => client },
    [up + 'sc19-operator']: load('lib/sc19-operator.ts', { './write-result': load('lib/write-result.ts') }),
    [up + 'pricing/cv-pool']: load('lib/pricing/cv-pool.ts'),
  }).default;
  const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve({}) }));
  assert.ok(html.includes('powód: poprzednie sprawdzenie rozpoczęto przed chwilą — firma czeka kilka minut</p>'), html);
});
