// ROADMAP R7 SC-019m (issue #930): gdy przy potwierdzaniu wpłaty nie ma odpowiedzi z bazy, operator czyta, że wynik jest
// nieznany, a nie „Nie zapisano wpłaty”. Prawdziwe są klient Supabase, akcja, lista zamówień i next/navigation; atrapą
// jest sieć, dostęp operatora i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const orderId = 'cccccccc-1111-4222-8333-444444444444';
const RAW = 'synthetic raw database message';
const FAILED = 'Nie zapisano wpłaty. Sprawdź kwotę, numer rozliczenia i aktualny status zamówienia.';
const PAID = 'Wpłata zapisana, jednostki przyznane dokładnie raz.';
const UNKNOWN = 'Nie wiemy, czy wpłata została zapisana. Zanim spróbujesz ponownie, odśwież stronę i sprawdź to zamówienie na liście poniżej. '
  + 'Jeśli nadal oczekuje na wpłatę, potwierdź ją z tym samym numerem rozliczenia — jednostki nie zostaną przyznane drugi raz. '
  + 'Jeśli zniknęło z listy, jest już opłacone albo anulowane — nie potwierdzaj go ponownie.';
const order = { id: orderId, company_id: 'aaaaaaaa-1111-4222-8333-444444444444', code: 'PRESELEKCJA', package_code: 'PRESELEKCJA', quantity: 1,
  gross_minor: 30000, cv_credits: 60, service_units: 0, terms_text: 'Syntetyczne warunki', status: 'pending', accepted_at: '2026-12-24T10:00:00Z' };

function load(file, mocks = {}) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const mod = new Module(path); mod.filename = path;
  const local = createRequire(path);
  mod.require = id => Object.hasOwn(mocks, id) ? mocks[id] : local(id);
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, path);
  return mod.exports;
}
const catalog = { '../../../lib/sc19-catalog-orders': load('lib/sc19-catalog-orders.ts') };
const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const saved = async () => new Response(null, { status: 204 });
const dropped = async () => { throw new TypeError(RAW); };

function network(reply) {
  const calls = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      calls.push({ name: new URL(input).pathname.replace('/rest/v1/rpc/', ''), args: JSON.parse(init.body) });
      return reply();
    } },
  });
  return { calls, client };
}

async function settle(reply, fields = {}) {
  const { calls, client } = network(reply);
  const { settleCatalogOrder } = load('app/operator/billing/catalog-order-actions.ts', {
    ...catalog, 'next/cache': { revalidatePath() {} }, '../sales/access': { salesOperator: async () => client },
    '../../../lib/action-access': load('lib/action-access.ts'),
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ orderId, settlement: 'FV/12/2026', amountMinor: '30000', confirm: 'yes', ...fields })) form.set(key, value);
  const thrown = await settleCatalogOrder(form).then(() => assert.fail('no redirect'), error => error);
  assert.ok(String(thrown?.digest).startsWith('NEXT_REDIRECT;'), String(thrown));
  assert.ok(!thrown.digest.includes(RAW), 'the raw error is not in the address');
  return { calls, url: thrown.digest.split(';').slice(2, -2).join(';') };
}
const at = status => `/operator/billing?catalogStatus=${status}`;

async function render(status, reply = json(200, [order])) {
  const component = load('app/operator/billing/catalog-orders.tsx', {
    ...catalog, '../../../lib/pricing/cv-pool': load('lib/pricing/cv-pool.ts'), './catalog-order-actions': { settleCatalogOrder() {} },
  }).default;
  const html = renderToStaticMarkup(await component({ client: network(reply).client, status }));
  assert.ok(!html.includes(RAW), 'the raw error is not on the page');
  return html;
}

const noAnswer = {
  'dropped connection': dropped,
  '503 without a database code': json(503, { message: RAW }),
  '504 HTML page from the gateway': async () => new Response(`<html>${RAW}</html>`, { status: 504 }),
};
for (const [name, reply] of Object.entries(noAnswer)) test(`${name}: the result is unknown and the write is sent once`, async () => {
  const { calls, url } = await settle(reply);
  assert.equal(url, at('unknown'));
  assert.equal(calls.length, 1);
});

// Każda odmowa, którą może zgłosić sc19_settle_catalog_order i funkcje, które woła.
const refusals = [
  '22023 commerce_invalid', '22023 commerce_order_unavailable', '22023 commerce_amount_mismatch', '23505 commerce_settlement_conflict',
  '42501 sc19_operator_forbidden', '22023 sc19_company_missing',
];
test('the refusals listed here match the newest function definitions in the migrations', () => {
  const directory = new URL('../supabase/migrations/', import.meta.url);
  const sql = readdirSync(directory).filter(name => name.endsWith('.sql')).sort().map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n');
  const found = new Set();
  for (const name of ['public.sc19_settle_catalog_order', 'private.sc19_require_operator', 'private.sc19_lock_company']) {
    const body = [...sql.matchAll(new RegExp(`create (?:or replace )?function ${name.replace('.', '\\.')}\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, 'g'))].at(-1)?.[1];
    assert.ok(body, name);
    for (const [, message, code] of body.matchAll(/raise exception '([^']+)' using errcode\s*=\s*'(\w{5})'/g)) found.add(`${code} ${message}`);
  }
  assert.deepEqual([...found].sort(), [...refusals].sort());
});
for (const refusal of refusals) test(`database refusal ${refusal}: nothing was saved, as before`, async () => {
  const code = refusal.slice(0, 5);
  const { url } = await settle(json({ 23505: 409, 42501: 403 }[code] ?? 400, { code, message: refusal.slice(6), details: RAW, hint: null }));
  assert.equal(url, at('failed'));
});

for (const fields of [{ orderId: 'x' }, { settlement: 'short' }, { amountMinor: '1.5' }, { confirm: '' }])
  test(`invalid input ${JSON.stringify(fields)}: nothing is sent, as before`, async () => {
    const { calls, url } = await settle(saved, fields);
    assert.equal(url, at('invalid'));
    assert.deepEqual(calls, []);
  });

test('success: the payment is saved as before', async () => {
  const { calls, url } = await settle(saved);
  assert.equal(url, at('paid'));
  assert.deepEqual(calls, [{ name: 'sc19_settle_catalog_order',
    args: { target_order: orderId, settlement_reference: 'FV/12/2026', confirmed_gross: 30000, confirmed_currency: 'PLN' } }]);
});

for (const [status, text] of Object.entries({ unknown: UNKNOWN, failed: FAILED, invalid: FAILED, paid: PAID }))
  test(`the panel message for ${status}, also when the order list cannot be read`, async () => {
    const html = await render(status);
    assert.ok(html.includes(`<p role="status">${text}</p>`), html);
    assert.match(html, /oczekuje na wpłatę/);
    for (const reply of [dropped, json(200, { not: 'a list' })]) {
      const unread = await render(status, reply);
      assert.ok(unread.includes(`<p role="status">${text}</p>`), unread);
      assert.match(unread, /Nie można odczytać zamówień katalogowych/);
    }
  });
