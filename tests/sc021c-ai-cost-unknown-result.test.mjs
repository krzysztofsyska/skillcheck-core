// ROADMAP R9 SC-021c (#1053): po zapisie w panelu kosztów AI z nieznanym wynikiem ekran mówi, że wyniku nie znamy, a ponowienie
// wysyła ten sam klucz żądania, więc baza nie policzy kosztu drugi raz. Prawdziwe są klient Supabase, akcje, strona
// i next/navigation; atrapą jest sieć (z rejestrem kluczy jak w bazie), next/cache i style. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const companyId = '20000000-0000-4000-8000-000000000001';
const lineId = '40000000-0000-4000-8000-000000000001';
const requestKey = '30000000-0000-4000-8000-000000000001';
const user = { id: 'operator', aud: 'authenticated', email: 'operator@przyklad.pl' };
const RAW = 'synthetic raw database message';
const filters = { from: '2026-10', to: '2026-11', view: 'model', margin: 'package' };
const back = new URLSearchParams(filters).toString();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

const response = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const lost = () => { throw new TypeError(RAW); };
const refusal = (code, status = 400) => () => response(status, { code, message: RAW });
const unknown = { 'no connection': lost, '502 without a code': () => new Response(RAW, { status: 502 }), 'XX000': refusal('XX000', 500) };
const refusals = { 22023: 'invalid', PT409: 'conflict', PT404: 'company', 55000: 'failed', 40001: 'failed', 57014: 'failed', PGRST202: 'failed' };

const forms = {
  fx: { action: 'addFxRate', saved: 'fx_saved', list: /„Kursy walut”/, rpc: 'sc021_operator_add_fx_rate',
    fields: { base: 'USD', rate: '4,0512', validFrom: '2026-11-02', note: 'NBP tabela A' } },
  cost: { action: 'addOtherCost', saved: 'cost_saved', list: /„Inne koszty zmienne”/, rpc: 'sc021_operator_add_other_cost',
    fields: { month: '2026-11', companyId, category: 'sms', amount: '3,50' } },
  [lineId]: { action: 'addOtherCost', saved: 'cost_saved', list: /„Inne koszty zmienne”/, rpc: 'sc021_operator_add_other_cost',
    fields: { month: '2026-11', companyId, category: 'sms', amount: '4,50', supersedes: lineId } },
};

const reads = {
  platform_operator_status: true,
  sc021_operator_margin: [], sc021_operator_ai_costs: [],
  sc19_operator_companies: [{ company_id: companyId, company_name: 'Firma Testowa' }],
  sc021_operator_other_costs: [{ id: lineId, period_month: '2026-11-01', company_id: companyId, company_name: 'Firma Testowa',
    package_code: null, category: 'sms', amount_minor: 350, note: null, supersedes: null, superseded: false }],
};

const lib = '../../../lib/';
const dashboard = load('lib/ai-cost-dashboard.ts');
const authError = load('lib/auth-read-error.ts');

// `write` odpowiada na zapis; `auth` na sprawdzenie logowania. Każdy zapis trafia do `calls`.
function server({ write, auth = () => response(200, user) }) {
  const session = { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600, user };
  const calls = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: () => JSON.stringify(session), setItem() {}, removeItem() {} } },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(input);
      if (pathname.startsWith('/auth/')) return auth();
      const name = pathname.replace('/rest/v1/rpc/', '');
      if (!name.startsWith('sc021_operator_add_')) return response(200, reads[name] ?? []);
      const args = JSON.parse(init.body); calls.push({ name, args });
      return write(args);
    } },
  });
  return { calls, module: { createClient: async () => client } };
}

async function submit(name, options, fields = {}) {
  const { calls, module } = server(options);
  const actions = load('app/operator/ai-costs/actions.ts', {
    'next/cache': { revalidatePath() {} }, [`${lib}supabase/server`]: module, [`${lib}ai-cost-dashboard`]: dashboard, [`${lib}auth-read-error`]: authError,
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ confirm: 'yes', requestKey, back, ...forms[name].fields, ...fields })) form.set(key, value);
  const thrown = await actions[forms[name].action](form).then(() => assert.fail('no redirect'), error => error);
  assert.ok(String(thrown?.digest).startsWith('NEXT_REDIRECT;'), String(thrown));
  assert.ok(!thrown.digest.includes('synthetic'), 'the raw error is not in the address');
  const url = thrown.digest.split(';').slice(2, -2).join(';');
  return { calls, params: Object.fromEntries(new URL(url, 'http://app.invalid').searchParams) };
}

async function render(params) {
  const { module } = server({});
  const page = load('app/operator/ai-costs/page.tsx', {
    'server-only': {}, './actions': {}, './ai-costs.module.css': {}, '../sales/sales.module.css': {},
    './voice-cost-cap': { VoiceCostCapSection: () => null }, [`${lib}voice/cost-cap-operator`]: load('lib/voice/cost-cap-operator.ts'),
    '../sales/access': load('app/operator/sales/access.ts', { 'server-only': {}, [`${lib}supabase/server`]: module, [`${lib}auth-read-error`]: authError }),
    [`${lib}ai-cost-dashboard`]: dashboard,
  }).default;
  const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve(params) }));
  const inputs = part => Object.fromEntries([...part.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map(m => [m[1], m[2].replaceAll('&amp;', '&')]));
  const all = [...html.matchAll(/<form[\s\S]*?<\/form>/g)].map(m => m[0]);
  const posts = all.filter(f => f.includes('name="requestKey"')).map(inputs);
  assert.equal(posts.length, 3, 'rate, correction and new cost');
  return { html, notice: /<p role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1] ?? '',
    forms: { fx: posts[0], [lineId]: posts[1], cost: posts[2] }, gets: all.filter(f => f.includes('method="get"')).map(inputs) };
}

for (const [name, form] of Object.entries(forms)) {
  const label = name === lineId ? 'correction' : name;
  for (const [state, write] of Object.entries(unknown)) test(`${label}: ${state} is an unknown result, one write, and the retry keeps the key`, async () => {
    const { calls, params } = await submit(name, { write });
    assert.equal(calls.length, 1);
    assert.deepEqual(params, { ...filters, status: 'unknown', pending: name, retry: requestKey });
    const page = await render(params);
    assert.match(page.notice, /^Nie wiemy, czy wpis został zapisany\./);
    assert.match(page.notice, form.list);
    assert.doesNotMatch(page.notice, /nie powiódł|Nic nie/);
    assert.ok(!page.html.includes(RAW));
    for (const [other, fields] of Object.entries(page.forms)) {
      assert.equal(fields.requestKey === requestKey, other === name, 'only this form keeps the key');
      assert.equal(fields.earlier, other === name ? 'yes' : undefined);
      assert.match(fields.requestKey, uuid);
    }
  });

  for (const [code, status] of Object.entries(refusals)) test(`${label}: ${code} is a refusal with today's text`, async () => {
    const { params } = await submit(name, { write: refusal(code) });
    assert.deepEqual(params, { ...filters, status });
    assert.equal((await render(params)).notice, dashboard.AI_COST_NOTICES[status]);
  });

  test(`${label}: a repeated entry after a lost answer is stored once`, async () => {
    const stored = new Map();
    const save = args => { if (!stored.has(args.request_key)) stored.set(args.request_key, args); return response(200, 'id'); };
    const first = await submit(name, { write: args => { save(args); return lost(); } });
    const page = await render(first.params);
    const second = await submit(name, { write: save }, page.forms[name]);
    assert.equal(stored.size, 1);
    assert.deepEqual(second.params, { ...filters, status: form.saved }, 'a confirmed save forgets the earlier attempt');
  });

  test(`${label}: later failures still say that the earlier attempt may have succeeded`, async () => {
    const earlier = { earlier: 'yes' };
    const attempts = {
      invalid: [{ write: lost }, { ...earlier, [name === 'fx' ? 'rate' : 'amount']: 'x' }],
      confirm: [{ write: lost }, { ...earlier, confirm: '' }],
      auth_retry: [{ write: lost, auth: () => response(503, { msg: RAW }) }, earlier],
      failed: [{ write: refusal('55000') }, earlier],
    };
    for (const [status, [options, fields]] of Object.entries(attempts)) {
      const { params } = await submit(name, options, fields);
      assert.deepEqual(params, { ...filters, status, pending: name, retry: requestKey });
      const { notice } = await render(params);
      assert.ok(notice.startsWith(`${dashboard.AI_COST_NOTICES[status]} Wcześniejsza próba mogła się jednak udać.`), notice);
    }
  });

  test(`${label}: a conflict after an unknown result reminds, but the next entry gets a new key`, async () => {
    const { params } = await submit(name, { write: refusal('PT409') }, { earlier: 'yes' });
    assert.deepEqual(params, { ...filters, status: 'conflict', pending: name });
    const page = await render(params);
    assert.match(page.notice, /Wcześniejsza próba mogła się jednak udać\./);
    assert.notEqual(page.forms[name].requestKey, requestKey);
    assert.equal(page.forms[name].earlier, 'yes');
  });
}

test('changing the period, the company filter or the company search keeps the pending entry', async () => {
  const kept = { status: 'unknown', pending: 'cost', retry: requestKey };
  const { gets } = await render({ ...filters, ...kept });
  assert.equal(gets.length, 3);
  for (const fields of gets) for (const [key, value] of Object.entries(kept)) assert.equal(fields[key], value);
  const plain = await render(filters);
  for (const fields of plain.gets) for (const key of Object.keys(kept)) assert.equal(fields[key], undefined);
});

test('a malformed pending form or key from the address is ignored', async () => {
  const page = await render({ ...filters, status: 'failed', pending: '"><b>', retry: 'x' });
  assert.equal(page.notice, dashboard.AI_COST_NOTICES.failed);
  const badKey = await render({ ...filters, status: 'unknown', pending: 'cost', retry: 'x' });
  assert.match(badKey.forms.cost.requestKey, uuid);
  const { params } = await submit('cost', { write: lost }, { requestKey: 'x', earlier: 'yes' });
  assert.equal(params.retry, undefined);
});
