// ROADMAP R8 SC-020h (issue #1046): gdy nie wiadomo, czy baza przyjęła dodanie, włączenie, wyłączenie albo odwołanie domeny,
// ekran nie mówi „Nie udało się wykonać operacji”, tylko każe najpierw sprawdzić listę domen. Odmowy i nieudany odczyt przed
// zapisem zachowują dotychczasowe teksty. Akcje i strona wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch.
// Żadnych wywołań DNS, TLS ani Vercela. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as tenant from '../lib/tenant-domains.ts';
import * as writeResult from '../lib/write-result.ts';

const companyId = 'aaaaaaaa-1111-4222-8333-444444444444', domainId = 'bbbbbbbb-1111-4222-8333-444444444444';
const ownerId = '66666666-1111-4222-8333-444444444444';
const HOST = 'kariera.firma-testowa.pl', RAW = 'synthetic raw database message', DIR = 'app/dashboard/[companyId]/domeny/';
const lib = '../../../../lib/';
const navigation = createRequire(import.meta.url)('next/navigation');
const FAILED = 'Nie udało się wykonać operacji. Spróbuj ponownie.';
const CLAIM_UNKNOWN = 'Nie wiemy, czy domena została dodana. Zanim spróbujesz ponownie, odśwież stronę i sprawdź, czy ta nazwa jest na liście „Twoje domeny” ze stanem innym niż „odwołana”.';
const CHANGE_UNKNOWN = 'Nie wiemy, czy zmiana domeny została wykonana. Zanim spróbujesz ponownie, odśwież stronę i sprawdź stan domeny na liście „Twoje domeny” oraz ostatni wpis w sekcji „Historia zmian”.';

const target = { target_company: companyId, target_domain: domainId };
const commands = {
  claimDomain: { rpc: 'tenant_domain_claim', body: { target_company: companyId, target_hostname: HOST, target_kind: 'custom' },
    saved: [{ domain_id: domainId, status: 'pending', verification_token: 'synthetic' }], ok: 'claimed', unknown: CLAIM_UNKNOWN },
  activateDomain: { rpc: 'tenant_domain_activate', body: target, saved: 'active', ok: 'activated', unknown: CHANGE_UNKNOWN },
  deactivateDomain: { rpc: 'tenant_domain_deactivate', body: target, saved: 'verified', ok: 'deactivated', unknown: CHANGE_UNKNOWN },
  revokeDomain: { rpc: 'tenant_domain_revoke', body: target, saved: 'revoked', ok: 'revoked', unknown: CHANGE_UNKNOWN },
};

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const dbError = (code, status, message = RAW) => json(status, { code, message, details: RAW, hint: null });
const unknownReplies = {
  'zerwane połączenie': async () => { throw new TypeError(RAW); },
  '503 bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  'pusty kod': dbError('', 400),
  '08006': dbError('08006', 503),
  '40003': dbError('40003', 500),
  XX000: dbError('XX000', 500),
  PGRST003: dbError('PGRST003', 504),
};
const refusals = [['42501', 403], ['P0002', 400], ['55000', 400], ['22023', 400], ['23505', 409], ['57014', 500], ['PGRST202', 404],
  ['PT409', 409], ['40001', 500], ['40P01', 500]];
const named = {
  claimDomain: [['22023', 'tenant_domain_invalid_hostname', 'invalid'], ['22023', 'tenant_domain_reserved', 'reserved'],
    ['23505', 'tenant_domain_taken', 'taken'], ['23505', 'tenant_domain_already_claimed', 'taken'],
    ['54000', 'tenant_domain_limit', 'limit'], ['55000', 'tenant_domain_subdomains_disabled', 'subdomains_disabled']],
  activateDomain: [['55000', 'tenant_domain_not_ready', 'not_ready']],
  deactivateDomain: [['55000', 'tenant_domain_not_active', 'failed']],
  revokeDomain: [['P0002', 'tenant_domain_not_found', 'failed']],
};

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
const notices = load(DIR + 'notices.ts');
const row = { id: domainId, hostname: HOST, kind: 'custom', status: 'verified', verification_token: null, pending_expires_at: null,
  last_verified_at: null, fresh: true, tls_ready_at: '2026-12-01T00:00:00Z', revoke_reason: null, created_at: '2026-12-01T00:00:00Z' };
const state = { subdomain_base: null, reverify_days: 30, domains: [row],
  events: [{ domain_id: domainId, action: 'claimed', by_owner: true, at: '2026-12-01T00:00:00Z' }] };

function setup(reply, readReply = json(200, state)) {
  const writes = [], reads = [], revalidated = [];
  const never = () => { throw new Error('DNS, TLS i weryfikator nie biorą udziału w tych akcjach'); };
  const client = createClient('https://synthetic.invalid', 'synthetic-key', { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const name = new URL(url).pathname.replace('/rest/v1/rpc/', '');
      if (name === 'tenant_domain_state') { reads.push(name); return readReply(); }
      writes.push([init.method, name, JSON.parse(init.body)]);
      return reply();
    } } });
  const companyAccess = async () => ({ client, user: { id: ownerId }, company: { id: companyId, owner_id: ownerId, name: 'Firma Testowa' } });
  const actions = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation,
    [lib + 'action-access']: load('lib/action-access.ts', { 'next/navigation': navigation }),
    [lib + 'company-access']: { companyAccess }, [lib + 'tenant-domains']: tenant, [lib + 'write-result']: writeResult,
    [lib + 'tenant-domain-verifier']: { checkDomain: never },
    [lib + 'tenant-domain-network']: { systemDnsResolver: { resolveTxt: never }, systemTlsChecker: { check: never }, verifierStoreFromEnv: never },
    './notices': notices,
  });
  const page = load(DIR + 'page.tsx', {
    'next/link': ({ children, href }) => React.createElement('a', { href }, children), 'next/navigation': navigation,
    './actions': Object.fromEntries([...Object.keys(commands), 'verifyDomain'].map(name => [name, () => {}])),
    './notices': notices, [lib + 'company-access']: { companyAccess }, [lib + 'tenant-domains']: tenant,
  }).default;
  return { actions, page, writes, reads, revalidated };
}

async function enabled(work) {
  const before = process.env.WHITE_LABEL_ENABLED;
  process.env.WHITE_LABEL_ENABLED = 'true';
  try { return await work(); }
  finally { if (before === undefined) delete process.env.WHITE_LABEL_ENABLED; else process.env.WHITE_LABEL_ENABLED = before; }
}

// Wykonuje akcję i pokazuje stronę, na którą przekierowała: wynik to status z adresu i komunikat widoczny na ekranie.
async function submit(name, reply, readReply) {
  const run = setup(reply, readReply);
  const form = new FormData();
  for (const [key, value] of Object.entries({ companyId, domainId, hostname: HOST, kind: 'custom' })) form.set(key, value);
  let thrown;
  await enabled(async () => { try { await run.actions[name](form); } catch (error) { thrown = error; } });
  const digest = String(thrown?.digest);
  assert.ok(digest.startsWith('NEXT_REDIRECT;'), `brak przekierowania: ${thrown}`);
  assert.ok(!digest.includes(RAW), 'surowy błąd w adresie');
  const url = new URL(digest.split(';').slice(2, -2).join(';'), 'https://synthetic.invalid');
  assert.equal(url.pathname, `/dashboard/${companyId}/domeny`);
  assert.deepEqual(run.revalidated, [url.pathname]);
  const status = url.searchParams.get('status');
  const html = await enabled(async () => renderToStaticMarkup(await setup(reply).page({
    params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status }) })));
  assert.ok(!html.includes(RAW), 'surowy błąd na ekranie');
  return { ...run, status, html, text: /<p role="status" class="notice">([^<]*)<\/p>/.exec(html)?.[1] };
}

for (const [name, command] of Object.entries(commands)) {
  const once = [['POST', command.rpc, command.body]];

  for (const [label, reply] of Object.entries(unknownReplies))
    test(`${name}: ${label} — ekran mówi, że wynik jest nieznany, i każe sprawdzić listę`, async () => {
      const run = await submit(name, reply);
      assert.equal(run.text, command.unknown);
      assert.ok(run.html.includes('>Twoje domeny</h2>') && run.html.includes('>Historia zmian</h2>'), 'miejsca z komunikatu są na ekranie');
      assert.deepEqual(run.writes, once, 'jeden zapis na wysłanie');
    });

  for (const [code, http] of refusals)
    test(`${name}: odmowa ${code} zachowuje dotychczasowy tekst`, async () => {
      const run = await submit(name, dbError(code, http));
      assert.equal(run.text, FAILED);
      assert.deepEqual(run.writes, once);
    });

  for (const [code, message, status] of named[name])
    test(`${name}: ${message} zachowuje dotychczasowy komunikat`, async () => {
      const run = await submit(name, dbError(code, 400, message));
      assert.equal(run.status, status);
      assert.equal(run.text, notices.domainNotices[status]);
    });

  test(`${name}: udany zapis zachowuje komunikat sukcesu`, async () => {
    const run = await submit(name, json(200, command.saved));
    assert.equal(run.status, command.ok);
    assert.deepEqual(run.writes, once);
  });
}

for (const [label, reply] of Object.entries(unknownReplies))
  test(`claimDomain: nieudany odczyt przed zapisem (${label}) to nadal „nie udało się”, bo nic nie wysłano`, async () => {
    const run = await submit('claimDomain', json(200, commands.claimDomain.saved), reply);
    assert.equal(run.text, FAILED);
    assert.deepEqual(run.reads, ['tenant_domain_state']);
    assert.deepEqual(run.writes, []);
  });
