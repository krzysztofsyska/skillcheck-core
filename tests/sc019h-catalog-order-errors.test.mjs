// ROADMAP R7 SC-019h (issue #882): chwilowy błąd przy zamówieniu z katalogu albo jego anulowaniu nie może udawać zmiany
// oferty ani zastępować strony ekranem błędu, a nieznany wynik zapisu nie może twierdzić, że nic nie zapisano. Prawdziwe są
// akcje, lista zamówień, companyAccess, accessForSave i wyjątki next/navigation; atrapy dla klienta bazy i next/cache.
// Żadnych prawdziwych wywołań sieci. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';

const companyId = 'aaaaaaaa-1111-4222-8333-444444444444';
const recruitmentId = 'bbbbbbbb-1111-4222-8333-444444444444';
const orderId = 'cccccccc-1111-4222-8333-444444444444';
const requestId = 'dddddddd-1111-4222-8333-444444444444';
const ownerId = '66666666-1111-4222-8333-444444444444';
const memberId = '55555555-1111-4222-8333-444444444444';
const RAW = 'synthetic raw database message';
const checkout = `/dashboard/${companyId}/billing/checkout`;
const at = status => `${checkout}?recruitmentId=${recruitmentId}&catalogStatus=${status}`;
const cancelledAt = status => `${checkout}?catalogStatus=${status}&recruitmentId=${recruitmentId}`;
const failedRead = { data: null, error: { code: '57014', message: RAW } };
const navigation = createRequire(import.meta.url)('next/navigation');
const quote = { versionId: companyId, kind: 'package', code: 'PRESELEKCJA', packageCode: 'PRESELEKCJA', quantity: 1, grossMinor: 30000,
  cvCredits: 60, serviceCode: null, serviceUnits: 0, termsRevision: 'v1', termsText: 'Syntetyczne warunki' };
const order = { id: orderId, company_id: companyId, code: 'PRESELEKCJA', package_code: 'PRESELEKCJA', quantity: 1, gross_minor: 30000,
  cv_credits: 60, service_units: 0, terms_text: 'Syntetyczne warunki', status: 'pending', accepted_at: '2026-12-24T10:00:00Z' };

// Każdy błąd, który może zgłosić sc19_create_catalog_order i funkcje, które woła, z wynikiem dla właściciela.
const raised = {
  '22023 commerce_stale_quote': 'changed',
  '22023 commerce_unavailable': 'changed',
  '22023 commerce_package_required': 'changed',
  '22023 commerce_incompatible': 'changed',
  // Zgodę, numer żądania, rodzaj i ilość sprawdza wcześniej akcja, więc zostaje brak opublikowanego katalogu.
  '22023 commerce_invalid': 'changed',
  '55000 commerce_disabled': 'changed',
  '23505 commerce_pending_order': 'pending',
  '23505 commerce_request_conflict': 'pending',
  '42501 commerce_forbidden': 'refused',
  '42501 commerce_verification_required': 'refused',
  '22023 sc19_company_missing': 'failed',
  '25001 commerce_read_committed_required': 'failed',
};
const databaseError = key => ({ code: key.slice(0, 5), message: key.slice(6), details: RAW });
const unknownErrors = [
  { code: '57014', message: RAW }, { code: '40001', message: RAW }, { code: '08006', message: RAW },
  { code: 'PGRST003', message: RAW }, { code: 'XX000', message: RAW }, { code: '', message: 'TypeError: fetch failed' },
  { message: '<html>504 Gateway Timeout</html>' },
];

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

const rows = { companies: { id: companyId, owner_id: ownerId, name: 'Firma Testowa' }, company_members: { role: 'recruiter' } };

// `reads` nadpisuje wynik odczytu tabeli; `write` to błąd zapisu (null = sukces) albo funkcja wykonująca zapis.
function setup({ reads = {}, user = { id: ownerId }, write = null } = {}) {
  const calls = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name, args) {
      calls.push({ name, args });
      return typeof write === 'function' ? write(name, args) : { data: null, error: write };
    },
  };
  const next = { 'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation };
  const lib = '../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/billing/checkout/catalog-actions.ts', {
    ...next, [lib + 'company-access']: load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } }),
    [lib + 'action-access']: load('lib/action-access.ts', next), [lib + 'sc19-catalog-orders']: load('lib/sc19-catalog-orders.ts'),
  });
  return { ...actions, calls, revalidated };
}

const LOGS = ['log', 'info', 'warn', 'error', 'debug'];
async function submit(run, action, fields = {}, flags = {}) {
  const env = { SC19_PACKAGES_ENABLED: 'true', SC19_CATALOG_ORDERS_ENABLED: 'true', ...flags };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const original = Object.fromEntries(LOGS.map(name => [name, console[name]]));
  const form = new FormData(), logs = [];
  const base = action === 'placeCatalogOrder' ? { requestId, quote: JSON.stringify(quote), accepted: 'yes' } : { orderId };
  for (const [key, value] of Object.entries({ companyId, recruitmentId, ...base, ...fields })) form.set(key, value);
  Object.assign(process.env, env);
  for (const name of LOGS) console[name] = (...args) => { logs.push(format(...args)); };
  run.url = undefined; run.thrown = undefined;
  try { await run[action](form); } catch (error) { run.thrown = error; }
  finally {
    Object.assign(console, original);
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const digest = String(run.thrown?.digest);
  if (digest.startsWith('NEXT_REDIRECT;')) run.url = digest.split(';').slice(2, -2).join(';');
  for (const text of [digest, ...logs]) assert.ok(!text.includes(RAW), 'surowy błąd bazy w adresie lub logu');
  return run;
}
const place = (run, fields, flags) => submit(run, 'placeCatalogOrder', fields, flags);
const cancel = (run, fields, flags) => submit(run, 'cancelCatalogOrder', fields, flags);
const untouched = run => { assert.deepEqual(run.calls, []); assert.deepEqual(run.revalidated, []); };

async function render(status, failing) {
  const lib = '../../../../../lib/';
  const component = load('app/dashboard/[companyId]/billing/checkout/catalog-orders.tsx', {
    [lib + 'sc19-catalog-orders']: load('lib/sc19-catalog-orders.ts'), [lib + 'pricing/cv-pool']: load('lib/pricing/cv-pool.ts'),
    './catalog-actions': { placeCatalogOrder() {}, cancelCatalogOrder() {} },
  }).default;
  const data = { sc19_catalog_order_options: [quote], sc19_catalog_orders: [order], sc19_catalog_entitlements: [] };
  const client = { rpc: async name => (name === failing ? failedRead : { data: data[name], error: null }) };
  return renderToStaticMarkup(await component({ client, companyId, isOwner: true, recruitmentId, status }));
}

test('lista błędów w tym teście zgadza się z najnowszymi definicjami funkcji w migracjach', () => {
  const directory = new URL('../supabase/migrations/', import.meta.url);
  const sql = readdirSync(directory).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n');
  const found = new Set();
  for (const name of ['public.sc19_create_catalog_order', 'sc19_commerce.authorize', 'sc19_commerce.quote', 'private.sc19_lock_company']) {
    const body = [...sql.matchAll(new RegExp(`create (?:or replace )?function ${name.replace('.', '\\.')}\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, 'g'))].at(-1)?.[1];
    assert.ok(body, name);
    for (const [, message, code] of body.matchAll(/raise exception '([^']+)' using errcode\s*=\s*'(\w{5})'/g)) found.add(`${code} ${message}`);
  }
  assert.deepEqual([...found].sort(), Object.keys(raised).sort());
});

for (const [key, status] of Object.entries(raised))
  test(`zamówienie: ${key} daje ${status}`, async () => {
    const run = await place(setup({ write: databaseError(key) }));
    assert.equal(run.url, at(status));
    assert.equal(run.calls.length, 1);
  });

for (const table of ['companies', 'company_members'])
  test(`chwilowy błąd odczytu ${table} wraca do kasy, niczego nie zamawia i nie anuluje`, async () => {
    const run = setup({ reads: { [table]: failedRead } });
    assert.equal((await place(run)).url, at('retry'));
    assert.equal((await cancel(run)).url, cancelledAt('retry'));
    untouched(run);
  });

test('nieznany wynik zapisu zamówienia i anulowania każe sprawdzić listę', async () => {
  for (const error of unknownErrors) {
    assert.equal((await place(setup({ write: error }))).url, at('unknown'), JSON.stringify(error));
    assert.equal((await cancel(setup({ write: error }))).url, cancelledAt('unknown'), JSON.stringify(error));
  }
  const thrown = () => { throw new Error(RAW); };
  assert.equal((await place(setup({ write: thrown }))).url, at('unknown'));
  assert.equal((await cancel(setup({ write: thrown }))).url, cancelledAt('unknown'));
});

test('zerwane połączenie w prawdziwym kliencie Supabase to nieznany wynik, bez ponawiania zapisu', async () => {
  for (const [action, url] of [['placeCatalogOrder', at('unknown')], ['cancelCatalogOrder', cancelledAt('unknown')]]) {
    let requests = 0;
    const supabase = createClient('http://synthetic.invalid', 'synthetic-key', { auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async () => { requests++; throw new TypeError('fetch failed'); } } });
    const run = await submit(setup({ write: (name, args) => supabase.rpc(name, args) }), action);
    assert.equal(run.url, url);
    assert.equal(requests, 1);
  }
});

test('odmowa anulowania przez bazę zostaje przy dotychczasowym komunikacie', async () => {
  for (const key of ['22023 commerce_order_unavailable', '42501 commerce_forbidden', '22023 sc19_company_missing', '25001 commerce_read_committed_required'])
    assert.equal((await cancel(setup({ write: databaseError(key) }))).url, cancelledAt('failed'), key);
});

test('strona mówi po polsku, co się stało, i nadal pokazuje listę zamówień', async () => {
  const texts = {
    retry: 'Nic nie zamówiono ani nie anulowano z powodu chwilowego błędu. Spróbuj ponownie.',
    refused: 'Zamówienie nie zostało złożone. Może je złożyć tylko właściciel firmy po jej weryfikacji. W razie pytań skontaktuj się z obsługą SkillCheck.',
    unknown: 'Nie wiemy, czy zmiana została zapisana. Odśwież stronę i sprawdź listę zamówień poniżej, zanim spróbujesz ponownie.',
  };
  for (const [status, text] of Object.entries(texts)) {
    const html = await render(status);
    assert.ok(html.includes(`<p role="status">${text}</p>`), status);
    assert.match(html, /Ostatnie zamówienia/);
    assert.match(html, /Anuluj nieopłacone zamówienie/);
  }
});

test('komunikat o wyniku zostaje, gdy listy zamówień nie da się wczytać', async () => {
  const html = await render('unknown', 'sc19_catalog_orders');
  assert.match(html, /Nie wiemy, czy zmiana została zapisana/);
  assert.match(html, /Nie można teraz odczytać zamówień katalogowych/);
  assert.ok(!html.includes(RAW));
  assert.doesNotMatch(await render(undefined, 'sc19_catalog_orders'), /Nie wiemy/);
});

test('właściciel zamawia i anuluje; numer żądania i oferta trafiają do bazy bez zmian', async () => {
  const run = await place(setup());
  assert.equal(run.url, at('created'));
  assert.equal((await cancel(run)).url, cancelledAt('cancelled'));
  assert.deepEqual(run.calls, [
    { name: 'sc19_create_catalog_order', args: { target_company: companyId, request_key: requestId, expected_quote: quote, accepted: true } },
    { name: 'sc19_cancel_catalog_order', args: { target_company: companyId, target_order: orderId } },
  ]);
  assert.deepEqual(run.revalidated, [checkout, checkout]);
});

test('ponowna próba po nieznanym wyniku używa tego samego numeru żądania z formularza', async () => {
  let attempt = 0;
  const run = setup({ write: () => { if (attempt++ === 0) throw new Error(RAW); return { data: orderId, error: null }; } });
  assert.equal((await place(run)).url, at('unknown'));
  assert.equal((await place(run)).url, at('created'));
  assert.deepEqual(run.calls.map(call => call.args.request_key), [requestId, requestId]);
});

test('brak sesji, brak firmy, osoba niebędąca właścicielem, flagi i błędny formularz bez zmian', async () => {
  for (const action of ['placeCatalogOrder', 'cancelCatalogOrder']) {
    const anonymous = await submit(setup({ user: null }), action);
    assert.equal(anonymous.url, '/login');
    untouched(anonymous);
    const missing = await submit(setup({ reads: { companies: { data: null, error: null } } }), action);
    assert.equal(missing.thrown?.digest, 'NEXT_HTTP_ERROR_FALLBACK;404');
    untouched(missing);
    assert.equal((await submit(setup(), action, { companyId: 'x' })).url, '/dashboard');
  }
  const member = setup({ user: { id: memberId } });
  assert.equal((await place(member)).url, at('failed'));
  assert.equal((await cancel(member)).url, '/dashboard');
  assert.deepEqual(member.calls, []);
  for (const flags of [{ SC19_PACKAGES_ENABLED: 'false' }, { SC19_CATALOG_ORDERS_ENABLED: 'false' }]) {
    const run = await place(setup(), {}, flags);
    assert.equal(run.url, at('failed'));
    assert.deepEqual(run.calls, []);
  }
  for (const fields of [{ quote: '{' }, { requestId: 'x' }, { accepted: '' }]) {
    const run = await place(setup(), fields);
    assert.equal(run.url, at('failed'));
    assert.deepEqual(run.calls, []);
  }
});
