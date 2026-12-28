// ROADMAP R7 SC-019r (issue #1063): po zerwanym połączeniu FREE mogło już zostać przyznane, więc strona nie może mówić
// „nie udało się” ani odsyłać do ręcznej weryfikacji. Prawdziwe są akcja, strona pakietów, companyAccess, accessForSave,
// przebieg aktywacji i odczyt wykazu VAT; atrapy dla klienta bazy, next/cache i globalnego fetch. Żadnych prawdziwych
// wywołań sieci. Dane syntetyczne.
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
const NIP = '5261040828', TYPED = '526-104-08-28';
const RAW = 'synthetic raw database message';
const billing = `/dashboard/${companyId}/billing`;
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
};
const registry = { result: { requestId: 'req-synthetic-0001', subject: {
  nip: NIP, name: 'FIRMA TESTOWA SP Z OO', statusVat: 'Czynny', workingAddress: 'ul. Testowa 1, 00-001 Warszawa' } } };

const CLAIM = 'sc19_claim_trial', PRECHECK = 'sc19_auto_free_precheck', AUTO = 'sc19_auto_claim_trial';
const fail = (code, message = `${RAW} ${NIP}`) => () => ({ data: null, error: { code, message } });
const ok = data => () => ({ data, error: null });
const defaults = {
  [CLAIM]: fail('42501', 'sc19_trial_requires_verified_company'),
  [PRECHECK]: ok([{ allowed: true, reason: null }]),
  [AUTO]: ok([{ outcome: 'granted' }]),
};

// `answers` podaje odpowiedź na wywołanie RPC (funkcja może rzucić), `balance` to pakiet firmy widoczny na stronie.
function setup({ answers = {}, balance = [] } = {}) {
  const calls = [], requests = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: ownerId } } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; },
        maybeSingle: async () => ({ data: rows[table], error: null }) };
      return query;
    },
    async rpc(name) {
      if (name === 'sc19_package_sizes') return { data: [{ plan: 'FREE', credits: 5 }, { plan: 'PRESELEKCJA', credits: 60 }], error: null };
      if (name === 'sc19_get_balance') return { data: balance, error: null };
      calls.push(name);
      return (answers[name] ?? defaults[name])();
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
  for (const text of [digest, ...run.logs]) for (const value of [NIP, TYPED, RAW]) assert.ok(!text.includes(value), 'NIP lub surowy błąd w adresie lub logu');
  return run;
}
const render = (run, status) => withEnvironment(run, async () => renderToStaticMarkup(await run.page({
  params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status }) })));

// Brak odpowiedzi: baza mogła przyjąć wywołanie. Tylko odmowa z kodem dowodzi, że niczego nie zapisała.
const LOST = {
  'zerwane połączenie': fail('', `TypeError: fetch failed ${RAW} ${NIP}`),
  'błąd 5xx bez kodu': fail(undefined, `<html>502 Bad Gateway ${RAW} ${NIP}</html>`),
  'utracone połączenie z bazą': fail('08006'),
  'odrzucona obietnica': () => { throw new Error(`${RAW} ${NIP}`); },
};
const REFUSED = ['42501', '42883', '55000', '57014', 'P0001', '23514', 'XX000', '40001', '40P01', 'PT409', 'PGRST202', 'PGRST301', 'PGRST303'];

for (const [label, lost] of Object.entries(LOST)) {
  test(`${label} przy pierwszym wywołaniu: nie wiemy, czy FREE działa`, async () => {
    const run = await activate(setup({ answers: { [CLAIM]: lost } }));
    assert.equal(run.url, `${billing}?status=unknown`);
    assert.deepEqual(run.calls, [CLAIM]);
    assert.deepEqual(run.requests, []);
    assert.deepEqual(run.revalidated, [billing]);
    assert.deepEqual(run.logs, []);
  });

  test(`${label} przy sprawdzeniu wstępnym: nic nie przyznano, można spróbować ponownie`, async () => {
    const run = await activate(setup({ answers: { [PRECHECK]: lost } }));
    assert.equal(run.url, `${billing}?status=retry`);
    assert.deepEqual(run.calls, [CLAIM, PRECHECK]);
    assert.deepEqual(run.requests, []);
    assert.deepEqual(run.revalidated, []);
    assert.deepEqual(run.logs, ['sc19_trial_auto unavailable PRECHECK_NO_ANSWER']);
  });

  test(`${label} przy automatycznym przyznaniu: nie wiemy, czy FREE działa`, async () => {
    const run = await activate(setup({ answers: { [AUTO]: lost } }));
    assert.equal(run.url, `${billing}?status=unknown`);
    assert.deepEqual(run.calls, [CLAIM, PRECHECK, AUTO]);
    assert.equal(run.requests.length, 1);
    assert.deepEqual(run.revalidated, [billing]);
    assert.deepEqual(run.logs, ['sc19_trial_auto granted -']);
  });
}

test('odpowiedź bez wyniku przyznania nie jest odmową', async () => {
  for (const data of [null, [], [{}]]) {
    const run = await activate(setup({ answers: { [AUTO]: ok(data) } }));
    assert.equal(run.url, `${billing}?status=unknown`, JSON.stringify(data));
    assert.deepEqual(run.calls, [CLAIM, PRECHECK, AUTO]);
  }
});

test('znane odmowy bazy zostają bez zmian przy każdym wywołaniu', async () => {
  for (const [name, status, calls] of [
    [CLAIM, 'failed', [CLAIM]], [PRECHECK, 'manual', [CLAIM, PRECHECK]], [AUTO, 'manual', [CLAIM, PRECHECK, AUTO]],
  ]) for (const code of REFUSED) {
    const run = await activate(setup({ answers: { [name]: fail(code) } }));
    assert.equal(run.url, `${billing}?status=${status}`, `${name} ${code}`);
    assert.deepEqual(run.calls, calls, `${name} ${code}`);
    assert.deepEqual(run.revalidated, []);
  }
  for (const name of [CLAIM, AUTO]) for (const [code, status] of [['23505', 'taken'], ['22023', 'invalid']]) {
    const run = await activate(setup({ answers: { [name]: fail(code) } }));
    assert.equal(run.url, `${billing}?status=${status}`, `${name} ${code}`);
  }
});

test('odmowy z treścią odpowiedzi zostają bez zmian', async () => {
  for (const [answers, status] of [
    [{ [PRECHECK]: ok([{ allowed: false, reason: 'COOLDOWN' }]) }, 'cooldown'],
    [{ [PRECHECK]: ok([{ allowed: false, reason: 'NIP_TAKEN' }]) }, 'manual'],
    [{ [PRECHECK]: ok([]) }, 'manual'],
    [{ [AUTO]: ok([{ outcome: 'refused', reason: 'NIP_TAKEN' }]) }, 'manual'],
    [{}, 'activated'],
  ]) assert.equal((await activate(setup({ answers }))).url, `${billing}?status=${status}`);
});

test('ponowna próba z tym samym NIP-em po nieznanym wyniku kończy się aktywacją', async () => {
  const answers = { [AUTO]: LOST['zerwane połączenie'] };
  const run = await activate(setup({ answers }));
  assert.equal(run.url, `${billing}?status=unknown`);
  answers[CLAIM] = ok(5); // baza przyjęła poprzednią próbę: ta sama firma i ten sam NIP
  await activate(run);
  assert.equal(run.url, `${billing}?status=activated`);
  assert.deepEqual(run.calls, [CLAIM, PRECHECK, AUTO, CLAIM]);
  assert.equal(run.requests.length, 1);
});

const UNKNOWN = 'Nie wiemy, czy pakiet FREE został aktywowany. Sprawdź to na tej stronie: jeśli widzisz nazwę pakietu i liczbę '
  + '„analiz CV do wykorzystania”, pakiet działa i nie musisz nic robić. Jeśli ich nie ma, odczekaj około 5 minut i odśwież stronę. '
  + 'Jeśli nadal ich nie będzie, podaj ten sam NIP i wybierz „Aktywuj FREE” jeszcze raz.';
test('strona pakietów mówi, że wynik jest nieznany, i używa etykiet, które naprawdę pokazuje', async () => {
  const notice = `<p role="status" class="notice">${UNKNOWN}</p>`;
  const empty = await render(setup(), 'unknown');
  assert.ok(empty.includes(notice));
  const form = empty.replace(notice, '');
  assert.match(form, /name="nip"/);
  assert.match(form, />Aktywuj FREE<\/button>/);
  assert.doesNotMatch(form, /analiz CV do wykorzystania/);
  const active = await render(setup({ balance: [{ plan: 'FREE', available: 5 }] }), 'unknown');
  assert.ok(active.includes(notice));
  assert.match(active.replace(notice, ''), /<h2>FREE<\/h2><p><strong>5<\/strong> analiz CV do wykorzystania<\/p>/);
  assert.doesNotMatch(active, /name="nip"/);
});
