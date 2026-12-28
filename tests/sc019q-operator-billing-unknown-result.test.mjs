// ROADMAP R7 SC-019q (#1061): po nieznanym wyniku zapisu w panelu pakietów operator nie czyta „operacja nie powiodła się”,
// tylko że nie wiadomo, czy zmiana się zapisała, i co sprawdzić; przydział PRESELEKCJI wolno powtórzyć tylko z tym samym
// numerem rozliczenia. Prawdziwe są klient Supabase, akcje, strona panelu i next/navigation; atrapą jest sieć, next/cache
// i style. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const companyId = '20000000-0000-4000-8000-000000000001';
const user = { id: 'operator', aud: 'authenticated', email: 'operator@przyklad.pl' };
const RAW = 'synthetic raw database message', nip = '5260250995', settlement = 'FV/1/2026';
const search = 'Firma & Spółka';
const LATER = ' Wcześniejsza próba mogła się jednak udać. ';
const FAILED = 'Operacja nie powiodła się. Odśwież stronę i spróbuj ponownie.';
const AUTH = 'Nic nie zapisano: nie udało się sprawdzić logowania. Spróbuj ponownie.';
const INVALID = 'Sprawdź dane formularza.', CONFIRM = 'Zaznacz potwierdzenie przed zapisem.';

// `shown`: miejsca, które wskazuje komunikat; test sprawdza, że strona naprawdę je pokazuje.
const actions = {
  savePolicy: { write: 'policy', saved: 'policy_saved', fields: { plan: 'FREE', credits: '5' },
    unknown: 'Nie wiemy, czy liczba analiz w pakiecie została zapisana. Odśwież stronę i sprawdź w sekcji „Liczba analiz w pakietach”, czy przy tym pakiecie jest nowa liczba. Jeśli jej nie ma, zapisz ją ponownie.',
    shown: ['<h2 id="policy">Liczba analiz w pakietach</h2>', '<strong>FREE</strong>: 5 analiz CV'] },
  approveTrial: { write: 'trial', saved: 'trial_approved', q: true, fields: { companyId, nip, proof: 'KRS 0000123456' },
    unknown: 'Nie wiemy, czy weryfikacja firmy została zapisana. Odśwież stronę i znajdź tę firmę na liście „Firmy”: po zapisie jest przy niej słowo „Zweryfikowana” i numer NIP. Jeśli ich nie ma, zatwierdź weryfikację ponownie.',
    shown: ['<h2 id="companies">Firmy</h2>', `Zweryfikowana: NIP ${nip}`] },
  setAutoFree: { write: 'auto_free', saved: 'auto_free_saved', fields: { enabled: 'true' },
    unknown: 'Nie wiemy, czy ustawienie automatycznego FREE zostało zapisane. Odśwież stronę i sprawdź w sekcji „Automatyczne FREE z wykazu VAT”, czy automat jest włączony, czy wyłączony. Jeśli stan jest inny, niż chcesz, zapisz go ponownie.',
    shown: ['<h2 id="auto-free">Automatyczne FREE z wykazu VAT</h2>', 'Automat jest <strong>włączony</strong>'] },
  releaseTrialNip: { write: 'nip_release', saved: 'nip_released', q: true, fields: { companyId, nip, reason: 'KRS sprawdzony' },
    unknown: 'Nie wiemy, czy NIP został zwolniony. Odśwież stronę i sprawdź listę „Zwolnione NIP-y”: po zapisie jest na niej ten NIP z podanym przez Ciebie powodem. Jeśli go nie ma, zwolnij NIP ponownie.',
    shown: ['<h3>Zwolnione NIP-y</h3>', '<li>NIP 1234563218', 'powód sprawdzony'] },
  publishOffer: { write: 'offer', saved: 'offer_published', fields: {},
    unknown: 'Nie wiemy, czy oferta została opublikowana. Odśwież stronę i sprawdź w sekcji „Oferta na stronie zakupu”, czy opublikowana oferta ma tę cenę, liczbę analiz i wersję regulaminu, które podaje zdanie „Publikacja wystawi”. Jeśli nie, opublikuj ją ponownie.',
    shown: ['<h2 id="offer">Oferta na stronie zakupu</h2>', 'Opublikowana: <strong>', 'Wersja regulaminu: r1', 'Publikacja wystawi: '] },
  grantPaid: { write: 'grant', saved: 'paid_granted', q: true, fields: { companyId, settlement },
    unknown: 'Nie wiemy, czy pakiet PRESELEKCJA został przydzielony. Odśwież stronę i porównaj liczbę analiz przy nazwie firmy z liczbą sprzed tej próby; listy przydziałów tu nie ma. Jeśli nie masz pewności, przydziel pakiet tej samej firmie jeszcze raz, ale tylko z TYM SAMYM numerem rozliczenia: wtedy pakiet nie zostanie dodany drugi raz. Inny numer może dodać drugi pakiet.',
    shown: ['PRESELEKCJA · 50 analiz'] },
};
const carrying = Object.keys(actions).filter(name => name !== 'publishOffer');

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
const lib = '../../../lib/';
const shared = () => ({ [`${lib}sc19-operator`]: load('lib/sc19-operator.ts'), [`${lib}auth-read-error`]: load('lib/auth-read-error.ts'),
  [`${lib}write-result`]: load('lib/write-result.ts') });

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refuse = (status, code, message = RAW) => json(status, { code, message, details: RAW, hint: null });
const offline = async () => { throw new TypeError(RAW); };

function server({ auth = json(200, user), rpc }) {
  const now = Math.floor(Date.now() / 1000), calls = [];
  const session = JSON.stringify({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user });
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => key === 'session' ? session : null, setItem() {}, removeItem() {} } },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(input);
      if (pathname.startsWith('/auth/')) return auth();
      calls.push({ name: pathname.replace('/rest/v1/rpc/', ''), args: init.body });
      return rpc(calls.at(-1).name);
    } },
  });
  return { calls, client };
}

async function submit(name, options, changes = {}) {
  const { client, calls } = server(options);
  options.patch?.(client, calls);
  const module = load('app/operator/billing/actions.ts', {
    'next/cache': { revalidatePath() {} }, [`${lib}supabase/server`]: { createClient: async () => client }, ...shared() });
  const form = new FormData();
  for (const [key, value] of Object.entries({ confirm: 'yes', ...actions[name].fields, ...(actions[name].q && { q: search }), ...changes })) form.set(key, value);
  const digest = await module[name](form).then(() => assert.fail('no redirect'), error => String(error?.digest ?? error));
  if (digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;404')) return { calls, url: 404 };
  assert.ok(digest.startsWith('NEXT_REDIRECT;'), digest);
  const url = digest.split(';').slice(2, -2).join(';');
  for (const secret of [RAW, settlement, nip, companyId]) assert.ok(!decodeURIComponent(url).includes(secret), 'nothing private in the address');
  return { calls, url };
}

const at = '2026-12-01T10:00:00Z';
const valid = Date.parse('2027-12-01T10:00:00Z');
const other = '20000000-0000-4000-8000-000000000002';
const company = { company_id: companyId, company_name: 'Firma', created_at: at, plan: 'PRESELEKCJA', available: 50, free_claimed: false, approved_nip: nip, approved_at: at };
const data = {
  platform_operator_status: true,
  sc19_operator_package_policy: [{ plan: 'FREE', credits: 5, updated_at: at }],
  sc19_operator_companies: [company, { ...company, company_id: other, approved_nip: null, approved_at: null }],
  sc19_operator_marketing_consents: [], sc19_operator_auto_free_grants: [],
  sc19_operator_auto_free_settings: [{ auto_free_enabled: true, secret_configured: true, updated_at: at }],
  sc19_operator_taken_trial_nips: [{ nip, company_id: companyId, company_name: 'Firma', approved_at: at, free_claimed: false, source: 'operator' }],
  sc19_operator_trial_nip_releases: [{ nip: '1234563218', released_company_id: other, company_name: 'Inna', reason: 'powód sprawdzony', released_at: at }],
  sc19_operator_published_offer: [{ published_offer_id: 'o1', published_amount_minor: 10000, published_credits: 50, published_terms_revision: 'r1',
    published_at: at, published_valid_until_ms: valid, expires_in_days: 300, expiring_soon: false, revision_amount_minor: 10000, revision_credits: 50,
    revision_terms_revision: 'r1', revision_valid_until_ms: valid, publishable: true, refusal: null }],
};
async function open(url) {
  const { client } = server({ rpc: name => json(200, data[name] ?? null)() });
  const names = Object.keys(actions);
  const page = load('app/operator/billing/page.tsx', {
    // Nazwa akcji trafia do atrybutu `action`, żeby test znalazł formularz.
    'server-only': {}, './actions': Object.fromEntries(names.map(name => [name, `/${name}`])), './catalog-orders': {}, '../sales/sales.module.css': {},
    '../sales/access': load('app/operator/sales/access.ts', { 'server-only': {}, [`${lib}supabase/server`]: { createClient: async () => client }, ...shared() }),
    ...shared(), [`${lib}pricing/cv-pool`]: load('lib/pricing/cv-pool.ts'),
  }).default;
  const html = renderToStaticMarkup(await page({ searchParams: Promise.resolve(Object.fromEntries(new URL(url, 'http://panel.invalid').searchParams)) }));
  const notice = /<p role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1] ?? null;
  // Znacznik nieznanego wyniku z formularza danej akcji, tak jak wyśle go przeglądarka.
  const marker = action => {
    const form = html.split(`<form action="/${action}"`)[1]?.split('</form>')[0];
    assert.ok(form, `${action} has a form`);
    const value = /name="unknown" value="([^"]*)"/.exec(form)?.[1];
    return value ? { unknown: value } : {};
  };
  return { html, notice, marker };
}

const unknownResults = {
  'no connection': { rpc: offline },
  '503 without a code': { rpc: json(503, { message: RAW }) },
  '502 with a page instead of JSON': { rpc: async () => new Response(`<html>${RAW}</html>`, { status: 502 }) },
  'lost database connection': { rpc: refuse(503, 'PGRST001') },
  'server shutdown': { rpc: refuse(500, '57P01') },
  'the call throws': { rpc: offline, patch: (client, calls) => { client.rpc = async name => { calls.push({ name }); throw new Error(RAW); }; } },
};
const refusals = [[400, 'P0001'], [400, '55000'], [500, '57014'], [422, 'PT422'], [409, '40001'], [500, '40P01'], [404, 'PGRST202']];

for (const [name, action] of Object.entries(actions)) {
  for (const [state, options] of Object.entries(unknownResults)) test(`${name}: ${state} is an unknown result, sent once`, async () => {
    const { calls, url } = await submit(name, options);
    assert.equal(calls.length, 1, 'one call, no automatic retry');
    const { html, notice } = await open(url);
    assert.equal(notice, action.unknown);
    assert.ok(!html.includes(RAW));
    if (action.q) assert.ok(html.includes('name="q" value="Firma &amp; Spółka"'), 'the search text stays');
  });

  test(`${name}: refusals keep today's text`, async () => {
    for (const [status, code] of refusals) {
      const { calls, url } = await submit(name, { rpc: refuse(status, code) });
      assert.equal((await open(url)).notice, FAILED, code);
      assert.equal(calls.length, 1);
    }
    assert.equal((await open((await submit(name, { rpc: refuse(400, '22023') })).url)).notice, INVALID);
    assert.equal((await submit(name, { rpc: refuse(403, '42501') })).url, 404);
  });

  test(`${name}: the page shows what the notice points to`, async () => {
    const { html } = await open(`/operator/billing?unknown=${action.write}`);
    for (const part of action.shown) assert.ok(html.includes(part), part);
  });
}

for (const name of carrying) test(`${name}: every failed retry still says that the earlier attempt may have succeeded`, async () => {
  const { unknown, saved } = actions[name];
  const retry = async (previous, options, changes) => {
    const { calls, url } = await submit(name, options, { ...previous.marker(name), ...changes });
    return { calls, url, ...await open(url) };
  };
  let step = await open((await submit(name, { rpc: offline })).url);
  for (const [text, options, changes, sent] of [
    [CONFIRM, { rpc: offline }, { confirm: '' }, 0],
    [INVALID, { rpc: offline }, { credits: '', enabled: '', companyId: '' }, 0],
    [AUTH, { rpc: offline, auth: offline }, {}, 0],
    [FAILED, { rpc: refuse(400, 'P0001') }, {}, 1],
  ]) {
    step = await retry(step, options, changes);
    assert.equal(step.notice, text + LATER + unknown);
    assert.equal(step.calls.length, sent);
  }
  step = await retry(step, { rpc: offline });
  assert.equal(step.notice, unknown, 'an unknown retry does not double the text');
  step = await retry(step, { rpc: json(200, 1) });
  assert.equal(new URL(step.url, 'http://panel.invalid').search, `?${new URLSearchParams({ status: saved, ...(actions[name].q && { q: search }) })}`);
  assert.deepEqual(step.marker(name), {}, 'a confirmed save ends the reminder');
});

test('grantPaid: a retry sends the same settlement number, and a conflict keeps the reminder', async () => {
  const first = await submit('grantPaid', { rpc: offline });
  const second = await submit('grantPaid', { rpc: refuse(409, '23505', 'sc19_reference_conflict') }, (await open(first.url)).marker('grantPaid'));
  assert.deepEqual(second.calls, first.calls);
  assert.equal((await open(second.url)).notice, `Ten numer rozliczenia został już użyty dla innej firmy.${LATER}${actions.grantPaid.unknown}`);
});

test('the marker belongs to one operation, survives a search and accepts only known values', async () => {
  const { html, marker } = await open('/operator/billing?unknown=grant');
  assert.equal(html.match(/name="unknown"/g).length, 3, 'two grant forms and the search form');
  assert.deepEqual(marker('grantPaid'), { unknown: 'grant' });
  assert.deepEqual(marker('savePolicy'), {});
  assert.match(html.split('<form method="get"')[1].split('</form>')[0], /name="unknown" value="grant"/);
  for (const value of ['constructor', 'x', '<b>']) {
    const page = await open(`/operator/billing?${new URLSearchParams({ status: 'invalid', unknown: value })}`);
    assert.equal(page.notice, INVALID);
    assert.ok(!page.html.includes('name="unknown"'));
    assert.equal((await submit('grantPaid', { rpc: refuse(400, 'P0001') }, { unknown: value })).url,
      `/operator/billing?${new URLSearchParams({ status: 'failed', q: search })}`);
  }
});
