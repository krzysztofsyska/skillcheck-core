// ROADMAP R8 SC-020c (issue #883): chwilowy błąd odczytu dostępu przy zarządzaniu domenami nie może rzucać wyjątku,
// bo ekran błędu zastępuje stronę i właściciel nie wie, czy domena się zmieniła. Prawdziwe są pięć akcji, companyAccess,
// accessForSave, lib/tenant-domains, strona domen i wyjątki next/navigation; atrapy dla klienta bazy, next/cache,
// weryfikatora DNS/TLS i globalnego fetch. Żadnych prawdziwych wywołań sieci. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as tenant from '../lib/tenant-domains.ts';

const companyId = 'aaaaaaaa-1111-4222-8333-444444444444';
const domainId = 'bbbbbbbb-1111-4222-8333-444444444444';
const ownerId = '66666666-1111-4222-8333-444444444444';
const memberId = '55555555-1111-4222-8333-444444444444';
const HOST = 'kariera.firma-testowa.pl';
const RAW = 'synthetic raw database message';
const NOTICE = 'Z powodu chwilowego błędu nic nie zmieniono — spróbuj ponownie.';
const SUCCESS = { claimDomain: 'claimed', verifyDomain: 'ready', activateDomain: 'activated', deactivateDomain: 'deactivated', revokeDomain: 'revoked' };
const domeny = `/dashboard/${companyId}/domeny`;
const failed = { data: null, error: { code: '57014', message: RAW } };
const navigation = createRequire(import.meta.url)('next/navigation');
const ACTIONS = Object.keys(SUCCESS);
const ENABLED = { WHITE_LABEL_ENABLED: 'true' };
const DISABLED = { WHITE_LABEL_ENABLED: 'false' };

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
const state = { subdomain_base: null, reverify_days: 30, events: [],
  domains: [{ id: domainId, hostname: HOST, kind: 'custom', status: 'verified', verification_token: null, pending_expires_at: null,
    last_verified_at: null, fresh: true, tls_ready_at: '2026-12-01T00:00:00Z', revoke_reason: null, created_at: '2026-12-01T00:00:00Z' }] };

// `reads` nadpisuje wynik odczytu tabeli; `rpcError` to błąd funkcji bazy (poza stanem domen).
function setup({ reads = {}, user = { id: ownerId }, rpcError = null } = {}) {
  const calls = [], checks = [], network = [], requests = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'tenant_domain_state') return { data: state, error: null };
      return { data: null, error: rpcError };
    },
  };
  const next = { 'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation };
  const lib = '../../../../lib/';
  const access = load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } });
  const networkStubs = {
    systemDnsResolver: { resolveTxt: async name => { network.push(['dns', name]); return []; } },
    systemTlsChecker: { check: async host => { network.push(['tls', host]); return true; } },
    verifierStoreFromEnv: () => ({ synthetic: true }),
  };
  const actions = load('app/dashboard/[companyId]/domeny/actions.ts', {
    ...next,
    [lib + 'company-access']: access,
    [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'tenant-domains']: tenant,
    [lib + 'write-result']: load('lib/write-result.ts'),
    [lib + 'tenant-domain-verifier']: {
      checkDomain: async (deps, cid, id) => { checks.push([cid, id]); return { result: 'checked', tls: true, status: 'verified' }; },
    },
    [lib + 'tenant-domain-network']: networkStubs,
  });
  const page = load('app/dashboard/[companyId]/domeny/page.tsx', {
    'next/link': ({ children, href }) => React.createElement('a', { href }, children),
    'next/navigation': navigation,
    './actions': { claimDomain() {}, verifyDomain() {}, activateDomain() {}, deactivateDomain() {}, revokeDomain() {} },
    './notices': load('app/dashboard/[companyId]/domeny/notices.ts'),
    [lib + 'company-access']: access,
    [lib + 'tenant-domains']: tenant,
  }).default;
  return { actions, page, calls, checks, network, requests, revalidated };
}

const LOGS = ['log', 'info', 'warn', 'error', 'debug'];
async function withEnvironment(run, work, env = ENABLED) {
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const original = Object.fromEntries(LOGS.map(name => [name, console[name]])), fetchBefore = globalThis.fetch;
  Object.assign(process.env, env);
  run.logs = [];
  for (const name of LOGS) console[name] = (...args) => { run.logs.push(format(...args)); };
  globalThis.fetch = async url => { run.requests.push(String(url)); throw new Error('synthetic network stub'); };
  try { return await work(); }
  finally {
    globalThis.fetch = fetchBefore;
    Object.assign(console, original);
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

// Wynik akcji: adres przekierowania albo inny wyjątek. Surowy błąd bazy nie może trafić do adresu ani do logu.
async function act(name, options = {}) {
  const run = setup(options);
  const form = new FormData();
  form.set('companyId', companyId);
  form.set('domainId', domainId);
  form.set('hostname', HOST);
  form.set('kind', 'custom');
  run.url = undefined; run.thrown = undefined;
  await withEnvironment(run, async () => {
    try { await run.actions[name](form); } catch (error) { run.thrown = error; }
  }, options.env);
  const digest = String(run.thrown?.digest);
  if (digest.startsWith('NEXT_REDIRECT;')) run.url = digest.split(';').slice(2, -2).join(';');
  for (const text of [digest, run.url ?? '', ...run.logs]) assert.ok(!text.includes(RAW), 'surowy błąd w adresie lub logu');
  return run;
}
const untouched = run => {
  assert.deepEqual(run.calls, []);
  assert.deepEqual(run.checks, []);
  assert.deepEqual(run.network, []);
  assert.deepEqual(run.requests, []);
};

for (const name of ACTIONS) {
  for (const table of ['companies', 'company_members'])
    test(`${name}: chwilowy błąd odczytu ${table} wraca na stronę domen z komunikatem i niczego nie zmienia`, async () => {
      const run = await act(name, { reads: { [table]: failed } });
      assert.equal(run.url, `${domeny}?status=access_retry`);
      assert.ok(run.logs.every(line => !line.includes(RAW)));
      untouched(run);
    });

  test(`${name}: brak sesji nadal przekierowuje do logowania`, async () => {
    const run = await act(name, { user: null });
    assert.equal(run.url, '/login');
    untouched(run);
  });

  test(`${name}: brak firmy to nadal „nie znaleziono”`, async () => {
    const run = await act(name, { reads: { companies: { data: null, error: null } } });
    assert.equal(run.thrown?.digest, 'NEXT_HTTP_ERROR_FALLBACK;404');
    untouched(run);
  });

  test(`${name}: wyłączone domeny nadal dają „nie znaleziono”`, async () => {
    const run = await act(name, { env: DISABLED });
    assert.equal(run.thrown?.digest, 'NEXT_HTTP_ERROR_FALLBACK;404');
    untouched(run);
  });

  test(`${name}: członek firmy, który nie jest właścicielem, dostaje dotychczasową odmowę`, async () => {
    const run = await act(name, { user: { id: memberId } });
    assert.equal(run.url, `${domeny}?status=failed`);
    assert.deepEqual(run.calls, []);
    assert.deepEqual(run.checks, []);
    assert.deepEqual(run.network, []);
    assert.deepEqual(run.requests, []);
  });

  test(`${name}: właściciel dostaje dotychczasowy komunikat sukcesu`, async () => {
    const run = await act(name);
    assert.equal(run.url, `${domeny}?status=${SUCCESS[name]}`);
    if (name === 'claimDomain') assert.deepEqual(run.calls, ['tenant_domain_state', 'tenant_domain_claim']);
    else if (name === 'verifyDomain') {
      assert.deepEqual(run.calls, ['tenant_domain_state']);
      assert.deepEqual(run.checks, [[companyId, domainId]]);
    } else assert.deepEqual(run.calls, [`tenant_domain_${name.replace('Domain', '').toLowerCase()}`]);
  });
}

test('pozostałe błędy funkcji bazy nadal mają dotychczasowe komunikaty', async () => {
  const notReady = await act('activateDomain', { rpcError: { message: 'tenant_domain_not_ready' } });
  assert.equal(notReady.url, `${domeny}?status=not_ready`);
  const taken = await act('claimDomain', { rpcError: { message: 'tenant_domain_taken' } });
  assert.equal(taken.url, `${domeny}?status=taken`);
});

test('strona domen pokazuje komunikat o chwilowym błędzie jako wyraźny komunikat, nie jako sukces', async () => {
  const run = setup();
  const html = await withEnvironment(run, async () => renderToStaticMarkup(await run.page({
    params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status: 'access_retry' }) })));
  assert.ok(html.includes(`<p role="status" class="notice">${NOTICE}</p>`));
  assert.doesNotMatch(html, /Domena dodana|Domena włączona|Domena wyłączona|Domena odwołana|Domena sprawdzona/);
  assert.ok(!html.includes(RAW));
});
