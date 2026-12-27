// SC-005ae (#896): po wygaśnięciu sesji logowanie wraca do otwartego ekranu firmy. Prawdziwe są proxy.ts z regułą tras
// Next.js, companyAccess, accessForSave, akcja logowania i wyjątki next/navigation; atrapą jest klient bazy z sesją.
// Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as authValidation from '../lib/auth-validation.ts';
import * as authUrl from '../lib/auth-url.ts';
import * as nextPath from '../lib/safe-next-path.ts';
import * as supabaseEnv from '../lib/supabase/env.ts';
import * as tenantDomains from '../lib/tenant-domains.ts';

const require = createRequire(import.meta.url);
// Środowisko Next.js ustawia to samo przed wczytaniem modułów serwera.
globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { NextRequest } = require('next/server');
const { unstable_doesMiddlewareMatch: proxyRuns } = require('next/experimental/testing/server');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const HEADER = 'x-skillcheck-return-path';
const PLATFORM = 'localhost:34896';
const DOMAIN_A = 'kariera.firma-a.pl';
const CV = `/dashboard/${A}/candidates/33333333-3333-4333-8333-333333333333/cv`;
const loginWith = path => `/login?next=${encodeURIComponent(path)}`;

Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:9', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-only-public-key', WHITE_LABEL_ENABLED: 'true' });
delete process.env.VERCEL_ENV;

function load(file, mocks) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const mod = new Module(path); mod.filename = path;
  mod.paths = Module._nodeModulePaths(fileURLToPath(new URL('../', import.meta.url)));
  const local = createRequire(path);
  mod.require = id => id in mocks ? mocks[id] : local(id);
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, path);
  return mod.exports;
}

const { proxy, config } = load('proxy.ts', {
  '@supabase/ssr': { createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null } }) },
    rpc: async (_name, { target_host }) => ({ data: target_host === DOMAIN_A ? A : null, error: null }),
  }) },
  './lib/supabase/env': supabaseEnv, './lib/auth-url': authUrl, './lib/tenant-domains': tenantDomains,
});

// Żądanie przeglądarki -> nagłówki, które widzi aplikacja (jak w Next.js: proxy tylko dla tras z `config.matcher`).
async function visit(path, { host = PLATFORM, headers = {}, method = 'GET' } = {}) {
  const url = `http://${host}${path}`;
  const sent = { host, ...headers };
  if (!proxyRuns({ config, url, headers: sent })) return { ran: false, seen: new Headers(sent) };
  const response = await proxy(new NextRequest(url, { method, headers: sent }));
  const seen = new Headers();
  for (const name of (response.headers.get('x-middleware-override-headers') ?? '').split(',').filter(Boolean))
    seen.set(name, response.headers.get(`x-middleware-request-${name}`));
  return { ran: true, status: response.status, location: response.headers.get('location'), seen };
}

const companies = { [A]: { id: A, owner_id: 'owner-a' } };
function access(seen, user = null) {
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const filters = {};
      const query = { select: () => query, eq: (key, value) => { filters[key] = value; return query; },
        maybeSingle: async () => ({ data: table === 'companies' && user?.id === 'owner-a' ? companies[filters.id] ?? null : null, error: null }) };
      return query;
    },
  };
  return load('lib/company-access.ts', { './supabase/server': { createClient: async () => client }, 'next/headers': { headers: async () => seen } });
}
const redirectOf = async run => {
  try { await run; } catch (error) {
    const digest = String(error?.digest);
    if (digest.startsWith('NEXT_REDIRECT;')) return digest.split(';').slice(2, -2).join(';');
    throw error;
  }
  return null;
};
const openWithoutSession = async (path, options, companyId = A) =>
  redirectOf(access((await visit(path, options)).seen).companyAccess(companyId));

function loginAction(error = null) {
  return load('app/auth/actions.ts', {
    'next/headers': { headers: async () => new Headers() },
    '../../lib/supabase/server': { createClient: async () => ({ auth: { signInWithPassword: async () => ({ error }) } }) },
    '../../lib/auth-validation': authValidation, '../../lib/auth-url': authUrl, '../../lib/safe-next-path': nextPath,
    '../../lib/legal': {}, '../../lib/marketing-consent': {}, '../../lib/marketing-consent-server': {},
  }).login;
}
const credentials = next => {
  const form = new FormData();
  form.set('email', 'rekruter@przyklad.pl'); form.set('password', 'syntetyczne-haslo');
  if (next !== undefined) form.set('next', next);
  return form;
};

test('a company page opened without a session comes back after login', async () => {
  for (const path of [`/dashboard/${A}`, CV, `/dashboard/${A}/candidates?page=3`, `/dashboard/${A}?positionsPage=2&recruitmentsPage=4`]) {
    const location = await openWithoutSession(path);
    assert.equal(location, loginWith(path));
    const next = new URL(location, 'http://x').searchParams.get('next');
    assert.equal(await redirectOf(loginAction()(credentials(next))), path, 'successful login returns to the screen');
    assert.equal(await redirectOf(loginAction({ code: 'x' })(credentials(next))), `/login?message=failed&next=${encodeURIComponent(path)}`, 'refused login keeps it');
  }
});

test('a one-time notice from the address is not shown again after login', async () => {
  assert.equal(await openWithoutSession(`/dashboard/${A}/marka?status=draft_saved&message=x`), loginWith(`/dashboard/${A}/marka`));
  assert.equal(await openWithoutSession(`/dashboard/${A}/positions/${B}?saved=1`), loginWith(`/dashboard/${A}/positions/${B}`));
  assert.equal(await openWithoutSession(`/dashboard/${A}/billing?status=retry&recruitmentId=${B}`), loginWith(`/dashboard/${A}/billing?recruitmentId=${B}`));
});

test('a form action without a session leads to login with the page address and does nothing else', async () => {
  const { accessForSave } = load('lib/action-access.ts', {});
  const { seen } = await visit(`${CV}?saved=1`, { method: 'POST', headers: { 'next-action': 'a'.repeat(42) } });
  let written = false;
  const action = async () => { await accessForSave(access(seen).companyAccess(A)); written = true; };
  assert.equal(await redirectOf(action()), loginWith(CV));
  assert.equal(written, false);
});

test('a forged header is overwritten on company pages and removed everywhere else', async () => {
  const forged = { [HEADER]: `/dashboard/${A}/zgody` };
  assert.equal((await visit(CV, { headers: forged })).seen.get(HEADER), CV);
  for (const path of ['/', '/login', '/dashboard', '/kalkulator', '/rozmowa', '/api/billing/offers', '/zadanie-kompetencyjne']) {
    const { ran, seen } = await visit(path, { headers: forged });
    assert.ok(ran, `proxy runs for a request that carries the header: ${path}`);
    assert.notEqual(seen.get(HEADER), forged[HEADER], path);
  }
  // Zwykłe wejścia na strony publiczne nadal omijają proxy.
  for (const path of ['/', '/kalkulator', '/rozmowa', '/api/billing/offers']) assert.equal((await visit(path)).ran, false, path);
});

test('an external, malformed or foreign address never reaches login', async () => {
  for (const value of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/..//evil.example',
    `//evil.example/dashboard/${A}`, `/dashboard/${A}/..//evil.example`, `/dashboard/${A}/../../operator/leads`, `/dashboard/${B}`,
    `/dashboard/${A}x`, '/dashboard/[companyId]/candidates', '/operator/leads', '/login', '', `/dashboard/${A}/${'x'.repeat(600)}`])
    assert.equal(await redirectOf(access(new Headers({ [HEADER]: value })).companyAccess(A)), '/login', value);
  assert.equal(await redirectOf(access(new Headers()).companyAccess(A)), '/login', 'no header');
  const noRequest = load('lib/company-access.ts', { './supabase/server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) } });
  assert.equal(await redirectOf(noRequest.companyAccess(A)), '/login', 'headers unavailable');
  assert.equal(await openWithoutSession(`/dashboard/${A}/${'x'.repeat(600)}`), '/login', 'too long');
});

test('after login the company access is checked again', async () => {
  const { seen } = await visit(CV);
  await assert.rejects(access(seen, { id: 'stranger' }).companyAccess(A), { digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
  assert.equal((await access(seen, { id: 'owner-a' }).companyAccess(A)).canEdit, true);
});

test('customer domain: own panel returns with a relative address, another company stays hidden', async () => {
  const own = await visit(CV, { host: DOMAIN_A, headers: { [HEADER]: `/dashboard/${B}` } });
  assert.equal(own.seen.get('x-skillcheck-tenant-company'), A);
  assert.equal(await redirectOf(access(own.seen).companyAccess(A)), loginWith(CV));
  assert.equal((await visit(`/dashboard/${B}`, { host: DOMAIN_A })).status, 404);
  assert.equal((await visit('/operator/leads', { host: DOMAIN_A })).status, 404);
});

test('a new account does not inherit the address of somebody else\'s company', async () => {
  const link = props => React.createElement('a', { href: props.href }, props.children);
  const { default: Login } = load('app/login/page.tsx', {
    'next/link': { default: link }, '../auth/actions': { login() {} }, '../../lib/safe-next-path': nextPath,
    '../components/submit-button': { SubmitButton: () => null }, '../components/login-password': { LoginPassword: () => null },
    '../components/marketing/site-footer': { SiteFooter: () => null },
  });
  const html = async next => renderToStaticMarkup(await Login({ searchParams: Promise.resolve({ next }) }));
  const company = await html(CV);
  assert.match(company, new RegExp(`name="next" value="${CV}"`));
  assert.match(company, /href="\/register"/);
  assert.match(await html('/kup/preselekcja'), /href="\/register\?next=%2Fkup%2Fpreselekcja"/, 'the purchase path is unchanged');
});
