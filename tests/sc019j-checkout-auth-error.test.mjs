// ROADMAP R7 SC-019j (#915): chwilowy błąd usługi logowania na ścieżce zakupu to SC19_PAYMENT_RETRY (503), a nie
// SC19_PAYMENT_FORBIDDEN, które ekran zakupu pokazuje jako „firma czeka na weryfikację”. Prawdziwe są klient logowania
// Supabase, oba runtime'y, obsługa HTTP, zapis zamówień i adapter Stripe; atrapami są sieć i baza. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import { createSc19PaymentHttp } from '../lib/sc19-payment-http.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const companyId = uuid(1), orderId = uuid(3), requestId = uuid(4);
const user = { id: uuid(2), aud: 'authenticated', email: 'wlasciciel@przyklad.pl', email_confirmed_at: '2026-12-01T10:00:00Z' };
const RAW = 'synthetic raw auth message';
const ORIGIN = 'https://skillcheck.pl';
const WHSEC = 'whsec_' + 'b'.repeat(32);
const config = { deployment: 'production', appOrigin: ORIGIN, databaseUrl: 'postgresql://db.invalid/postgres',
  secretKey: 'sk_test_' + 'a'.repeat(24), webhookSecret: WHSEC, mode: 'test' };

function load(file, mocks) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const mod = new Module(path); mod.filename = path;
  const local = createRequire(path);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : local(id));
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, path);
  return mod.exports;
}

const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const json = (status, body) => async () => answer(status, body);
const now = () => Math.floor(Date.now() / 1000);
const live = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600, user });

const temporary = {
  'no connection': { reply: async () => { throw new TypeError(RAW); } },
  '500': { reply: json(500, { msg: RAW }) },
  '503': { reply: json(503, { msg: RAW }) },
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
};
const refusedUser = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session, refresh refused': { session: { ...live(), expires_at: now() - 3600 }, reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'unknown error': { reply: json(418, { msg: RAW }) },
};
const confirmed = { reply: json(200, user) };

const offer = { id: 'preselection-v1', revision: 'revision-v1', plan: 'PRESELEKCJA', active: true, approved: true, amount_minor: 30000,
  currency: 'PLN', credits: 60, terms_revision: 'terms-v1', terms_text: 'Syntetyczne warunki', valid_until_ms: Date.now() + 3_600_000 };
const storedOrder = { id: orderId, company_id: companyId, buyer_id: user.id, request_id: uuid(5), offer_id: offer.id, offer_revision: offer.revision,
  terms_revision: offer.terms_revision, amount_minor: 30000, currency: 'PLN', credits: 60, provider: 'stripe', account: 'ktig-consulting', mode: 'test',
  status: 'awaiting_payment', session_id: null, checkout_url: null, payment_id: null, checkout_deadline_ms: Date.now() + 1_800_000 };

/** Logowanie jest prawdziwe; `logins` liczy jego zapytania sieciowe. */
function authClient({ session = live(), reply }, seen) {
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  return createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: (...args) => { seen.logins++; return reply(...args); } },
  }).auth;
}

/** Baza z jedną zweryfikowaną firmą; każde zapytanie trafia do `seen.sql`. */
function database(seen, orders) {
  const rows = (sql, v = []) => {
    if (sql.startsWith('insert into private.sc19_payment_orders')) {
      const columns = /\(id,[^)]*\)/.exec(sql)[0].slice(1, -1).split(',').map(c => c.trim());
      orders.set(v[0], Object.fromEntries(columns.map((column, i) => [column, v[i]])));
    }
    if (sql.startsWith('update private.sc19_payment_orders')) Object.assign(orders.get(v[0]), { status: v[1], session_id: v[2], checkout_url: v[3], payment_id: v[4] });
    if (sql.startsWith('select id from public.companies')) return [{ id: companyId }];
    if (sql.includes('from private.sc19_trial_approvals')) return [{ company_id: companyId }];
    if (sql.includes('from private.sc19_payment_offers')) return [offer];
    if (/from private\.sc19_payment_orders\s+where id=\$1/.test(sql)) return orders.has(v[0]) ? [orders.get(v[0])] : [];
    if (sql.includes('from sc19_stripe.buyer(')) return [{ company_name: 'Firma Testowa', nip: null }];
    if (sql.includes('from sc19_stripe.customers')) return seen.customer ? [{ customer_id: seen.customer }] : [];
    if (sql.startsWith('insert into sc19_stripe.customers')) seen.customer = v[2];
    return [];
  };
  return { Pool: class {
    on() { return this; }
    async connect() {
      return { release() {}, async query(sql, values) { seen.sql.push(sql); const r = rows(sql, values); return { rows: r, rowCount: r.length || 1 }; } };
    }
  } };
}

/** Atrapa Stripe: klient i jedna sesja płatności; każde wywołanie trafia do `seen.stripe`. */
function stripe(seen) {
  return async (url, init) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://api.stripe.com');
    seen.stripe.push(`${init.method} ${pathname}`);
    if (init.method === 'GET') return answer(200, { data: [], has_more: false });
    const body = new URLSearchParams(init.body);
    const metadata = {};
    for (const [key, value] of body) { const m = /^metadata\[(.+)\]$/.exec(key); if (m) metadata[m[1]] = value; }
    if (pathname === '/v1/customers') return answer(200, { id: 'cus_synthetic1', metadata });
    assert.equal(pathname, '/v1/checkout/sessions');
    return answer(200, { id: 'cs_test_synthetic1', mode: 'payment', currency: 'pln', livemode: false, metadata, amount_total: 30000,
      client_reference_id: body.get('client_reference_id'), url: 'https://checkout.stripe.com/c/pay/cs_test_synthetic1' });
  };
}

function setup(t, auth, orders = new Map()) {
  const seen = { logins: 0, sql: [], stripe: [], offerReads: 0, customer: null };
  t.mock.method(globalThis, 'fetch', stripe(seen));
  const enabled = process.env.SC19_PACKAGES_ENABLED;
  process.env.SC19_PACKAGES_ENABLED = 'true';
  t.after(() => { if (enabled === undefined) delete process.env.SC19_PACKAGES_ENABLED; else process.env.SC19_PACKAGES_ENABLED = enabled; });
  const client = { auth: authClient(auth, seen), async rpc(name, args) {
    assert.deepEqual([name, args], ['sc19_checkout_offers', { target_company: companyId }]);
    seen.offerReads++;
    return { data: [offer], error: null };
  } };
  const server = { './supabase/server.ts': { createClient: async () => client } };
  return { seen, orders,
    async catalog() { return createSc19PaymentHttp(null, await load('lib/sc19-offer-catalog-runtime.ts', server).resolveSc19OfferCatalog()); },
    async stripe() { return createSc19PaymentHttp(await load('lib/sc19-stripe-runtime.ts', { ...server, pg: database(seen, orders) }).stripeRuntime(config)); },
  };
}

const offers = http => http.offers(new Request(`${ORIGIN}/api/billing/offers?companyId=${companyId}`));
const checkout = http => http.checkout(new Request(`${ORIGIN}/api/billing/checkout`, { method: 'POST',
  headers: { origin: ORIGIN, 'content-type': 'application/json' },
  body: JSON.stringify({ companyId, offerId: offer.id, requestId, termsRevision: offer.terms_revision, packages: 1, packageCode: 'PRESELEKCJA' }) }));
const order = method => http => http.order(new Request(`${ORIGIN}/api/billing/orders/${orderId}?companyId=${companyId}`,
  { method, headers: { origin: ORIGIN } }), orderId);
const paths = {
  'catalog offers': ['catalog', offers],
  'Stripe offers': ['stripe', offers],
  'Stripe checkout': ['stripe', checkout],
  'Stripe order status': ['stripe', order('GET')],
  'Stripe order refresh': ['stripe', order('POST')],
};

async function stopped(t, auth, [runtime, call], status, error) {
  const s = setup(t, auth, new Map([[orderId, { ...storedOrder, session_id: 'cs_test_stored1' }]]));
  const response = await call(await s[runtime]());
  assert.deepEqual([response.status, await response.json()], [status, { error }], 'only a fixed code, never the raw error');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual([s.seen.sql, s.seen.stripe, s.seen.offerReads], [[], [], 0], 'no offer, no order and no Stripe call');
  assert.equal(s.orders.size, 1);
}
for (const [path, target] of Object.entries(paths)) {
  for (const [state, auth] of Object.entries(temporary))
    test(`${path}: ${state} answers RETRY`, t => stopped(t, auth, target, 503, 'SC19_PAYMENT_RETRY'));
  for (const [state, auth] of Object.entries(refusedUser))
    test(`${path}: ${state} still answers FORBIDDEN`, t => stopped(t, auth, target, 403, 'SC19_PAYMENT_FORBIDDEN'));
}
test('Stripe checkout: a user without a confirmed e-mail still answers FORBIDDEN', t =>
  stopped(t, { reply: json(200, { ...user, email_confirmed_at: null }) }, paths['Stripe checkout'], 403, 'SC19_PAYMENT_FORBIDDEN'));

for (const path of ['catalog offers', 'Stripe offers']) test(`${path}: a confirmed user sees the offer`, async t => {
  const [runtime, call] = paths[path];
  const response = await call(await setup(t, confirmed)[runtime]());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.checkoutAvailable, runtime === 'stripe');
  assert.deepEqual(body.offers.map(o => [o.id, o.amountMinor, o.credits]), [[offer.id, 30000, 60]]);
});
test('Stripe order status: a confirmed user sees the order', async t => {
  const response = await order('GET')(await setup(t, confirmed, new Map([[orderId, { ...storedOrder }]])).stripe());
  assert.equal(response.status, 200);
  const { orderId: id, status } = await response.json();
  assert.deepEqual([id, status], [orderId, 'awaiting_payment']);
});

// buyer() działa już po zapisaniu zamówienia: korzysta z tej samej odpowiedzi logowania co początek żądania, więc awaria
// logowania w trakcie zakupu nie zostawia zamówienia bez sesji płatności.
test('Stripe checkout: login is asked once per request, so a later failure cannot stop a created order', async t => {
  let asked = 0;
  const s = setup(t, { reply: () => (asked++ === 0 ? confirmed : temporary['503']).reply() });
  const response = await checkout(await s.stripe());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.checkoutUrl, 'https://checkout.stripe.com/c/pay/cs_test_synthetic1');
  assert.equal(s.seen.logins, 1);
  assert.deepEqual([...s.orders.values()].map(o => [o.id, o.status, o.session_id]), [[body.orderId, 'awaiting_payment', 'cs_test_synthetic1']]);
});

test('Stripe checkout: after a temporary failure the next request with the same data succeeds', async t => {
  let asked = 0;
  const s = setup(t, { reply: () => (asked++ === 0 ? temporary['503'] : confirmed).reply() });
  assert.equal((await checkout(await s.stripe())).status, 503);
  assert.equal(s.orders.size, 0);
  assert.equal((await checkout(await s.stripe())).status, 200, 'the failure is not remembered by the next runtime');
  assert.equal(s.orders.size, 1);
});

test('Stripe webhook never asks the login service', async t => {
  const s = setup(t, temporary['503']);
  const raw = JSON.stringify({ id: 'evt_synthetic1', type: 'customer.created', livemode: false, data: { object: { id: 'cus_synthetic1' } } });
  const at = now();
  const signature = createHmac('sha256', WHSEC).update(`${at}.${raw}`).digest('hex');
  const response = await (await s.stripe()).webhook(new Request(`${ORIGIN}/api/billing/stripe/webhook`, { method: 'POST', body: raw,
    headers: { 'stripe-signature': `t=${at},v1=${signature}` } }));
  assert.deepEqual([response.status, await response.json()], [200, { state: 'ignored' }]);
  assert.equal(s.seen.logins, 0);
});
