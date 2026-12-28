// ROADMAP R7 SC-019p (issue #1047): po nieznanym wyniku zapisu w procesie sprzedaży operator nie czyta „nie udało się
// zapisać” ani „ktoś zmienił to zgłoszenie”, a każda kolejna nieudana próba przypomina o wcześniejszej aż do udanego zapisu.
// Teksty pierwszej próby bez zmian. Akcja i formularz wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch.
// Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as pipeline from '../lib/sales-pipeline.ts';
import * as writeResult from '../lib/write-result.ts';

const DIR = 'app/operator/sales/';
const navigation = createRequire(import.meta.url)('next/navigation');
const lead = 'aaaaaaaa-1111-4222-8333-444444444444', company = 'bbbbbbbb-1111-4222-8333-444444444444';
const RAW = 'synthetic raw database message';
const values = { lead_id: lead, version: '3', stage: 'offer', note: ' Syntetyczne ustalenia ', next_contact: '2026-12-30', company_id: company };
const WRITE = { target_lead: lead, expected_version: 3, new_stage: 'offer', new_note: 'Syntetyczne ustalenia', next_contact: '2026-12-30', linked_company: company };

const FAILURE = 'Nie udało się zapisać. Sprawdź dane i uprawnienia, a następnie spróbuj ponownie.';
const UNKNOWN = 'Nie wiemy, czy zmiany zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, otwórz to zgłoszenie w nowej karcie i sprawdź, czy najnowszy wpis w sekcji „Historia zmian” ma Twoje ustalenia.';
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${UNKNOWN}`;
const RETRY = later('Ta ponowna próba nic nie zapisała. Sprawdź dane i uprawnienia.');
const CONFLICT = 'Ktoś zmienił to zgłoszenie. Skopiuj swoją notatkę i odśwież stronę przed kolejnym zapisem.';
const CONFLICT_AFTER = 'Ta próba nic nie zapisała: zgłoszenie ma już nowszą wersję, być może z Twojej wcześniejszej próby. Skopiuj swoją notatkę, odśwież stronę i porównaj ją z najnowszym wpisem w sekcji „Historia zmian”.';
const COMPANY = 'Przed oznaczeniem wygranej wybierz firmę klienta.', NO_COMPANY = 'Wybrana firma już nie istnieje. Wyszukaj ją ponownie.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });

const fresh = [{ message: '', done: false }, { message: FAILURE, done: false }, { message: 'Zmiany zapisane.', done: true }];
const remembered = [UNKNOWN, RETRY, CONFLICT_AFTER].map(message => ({ message, done: false, unknown: true }));

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, absolute);
  return mod.exports;
}
function formOf(changes = {}) {
  const data = new FormData();
  for (const [name, value] of Object.entries({ ...values, ...changes })) data.set(name, value);
  return data;
}
const signedIn = async () => ({ data: { user: { id: company } }, error: null });

async function run({ state = fresh[0], reply = json(200, 'ok'), getUser = signedIn, connect, form = formOf() } = {}) {
  const sent = [], revalidated = [];
  const db = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      sent.push([new URL(String(input)).pathname, JSON.parse(init.body)]);
      return reply();
    } },
  });
  const { savePipeline } = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    '../../../lib/supabase/server': { createClient: connect ?? (async () => ({ auth: { getUser }, rpc: db.rpc.bind(db) })) },
    '../../../lib/sales-pipeline': pipeline,
    '../../../lib/write-result': writeResult,
  });
  return { result: await savePipeline(state, form), sent, revalidated };
}
const write = [['/rest/v1/rpc/save_sales_pipeline', WRITE]];
// Dokładny tekst, więc bez surowego komunikatu bazy.
function expect({ result, sent, revalidated }, message, writes, unknown) {
  assert.deepEqual(result, { message, done: false, ...(unknown && { unknown: true }) });
  assert.deepEqual(sent, writes);
  assert.deepEqual(revalidated, []);
}

for (const [label, reply] of Object.entries({
  'zerwane połączenie': throws,
  '503 bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  'pusty kod': rejected('', 400),
  '08006': rejected('08006', 503),
  '40003': rejected('40003', 500),
  XX000: rejected('XX000', 500),
  PGRST003: rejected('PGRST003', 504),
  '200 bez odpowiedzi funkcji': json(200, null),
  '200 z nieznaną odpowiedzią': json(200, 'nieznane'),
})) test(`${label}: wynik nieznany z radą, co sprawdzić, zapis wysłany raz`, async () => {
  for (const state of [...fresh, ...remembered]) expect(await run({ state, reply }), UNKNOWN, write, true);
});

const refusals = [['42501', 403], ['23514', 400], ['22P02', 400], ['55P03', 500], ['P0001', 400], ['57014', 500], ['42P01', 404],
  ['PGRST202', 404], ['PT409', 409], ['40001', 500], ['40P01', 500]];
for (const [label, options, today, after, writes = write] of [
  ...refusals.map(([code, status]) => [`odmowa ${code}`, { reply: rejected(code, status) }, FAILURE, RETRY]),
  ...['sales_lead_forbidden', 'invalid', 'not_found'].map(answer => [`odpowiedź ${answer}`, { reply: json(200, answer) }, FAILURE, RETRY]),
  ['conflict', { reply: json(200, 'conflict') }, CONFLICT, CONFLICT_AFTER],
  ['closed', { reply: json(200, 'closed') }, 'To zgłoszenie jest już zakończone. Odśwież stronę.',
    'Ta próba nic nie zapisała: zgłoszenie jest już zakończone, być może po Twojej wcześniejszej próbie. Odśwież stronę i sprawdź najnowszy wpis w sekcji „Historia zmian”.'],
  ['company_required', { reply: json(200, 'company_required') }, COMPANY, later(COMPANY)],
  ['company_not_found', { reply: json(200, 'company_not_found') }, NO_COMPANY, later(NO_COMPANY)],
  // Wyjścia przed zapisem.
  ['błędne dane', { form: formOf({ stage: 'lost' }) }, FAILURE, RETRY, []],
  ['brak sesji', { getUser: async () => ({ data: { user: null }, error: null }) }, FAILURE, RETRY, []],
  ['błąd usługi logowania', { getUser: async () => ({ data: { user: null }, error: { message: RAW } }) }, FAILURE, RETRY, []],
  ['wyjątek usługi logowania', { getUser: throws }, FAILURE, RETRY, []],
  ['wyjątek przy tworzeniu klienta', { connect: throws }, FAILURE, RETRY, []],
]) {
  test(`${label}, pierwsza próba: dotychczasowy tekst`, async () => {
    for (const state of fresh) expect(await run({ ...options, state }), today, writes);
  });
  test(`${label} po wyniku nieznanym nie kasuje pamięci i nie obwinia innej osoby`, async () => {
    for (const state of remembered) expect(await run({ ...options, state }), after, writes, true);
  });
}

test('sukces, także po wyniku nieznanym: jeden zapis i czysty stan', async () => {
  for (const state of [...fresh, ...remembered]) assert.deepEqual(await run({ state }), {
    result: { message: 'Zmiany zapisane.', done: true }, sent: write,
    revalidated: ['/operator/sales', '/operator/sales/' + lead, '/operator/leads'],
  });
});

// Prawdziwy formularz z podstawionym stanem; `submit` to funkcja, którą formularz podaje Reactowi.
function mount(savePipeline, state = fresh[0]) {
  let submit;
  const { PipelineForm } = load(DIR + 'pipeline-form.tsx', {
    react: { ...React, useState: value => [value, () => {}], useActionState: reducer => { submit = reducer; return [state, () => {}, false]; } },
    'next/navigation': navigation,
    './actions': { savePipeline },
    '../../../lib/sales-pipeline': pipeline,
    './sales.module.css': { __esModule: true, default: {} },
  });
  const html = renderToStaticMarkup(React.createElement(PipelineForm, { companies: [], lead: { id: lead, version: 3, stage: 'offer', note: '', next_contact_on: null, company_id: null } }));
  return { submit, html };
}

test('formularz pamięta wynik nieznany przez kolejne nieudane próby aż do udanego zapisu', async () => {
  const steps = [{ reply: throws }, { getUser: throws }, { reply: json(200, 'conflict') }, { reply: rejected('57014', 500) }, {}, { reply: json(200, 'conflict') }];
  let step = 0, state = fresh[0];
  const { submit } = mount(async (previous, form) => (await run({ ...steps[step++], state: previous, form })).result);
  const seen = [];
  for (let n = 0; n < steps.length; n++) seen.push((state = await submit(state, formOf())).message);
  assert.deepEqual(seen, [UNKNOWN, RETRY, CONFLICT_AFTER, RETRY, 'Zmiany zapisane.', CONFLICT]);
});

test('formularz: brak odpowiedzi serwera to wynik nieznany, bez ponawiania i bez ekranu błędu', async () => {
  let calls = 0;
  const { submit } = mount(async () => { calls++; throw new TypeError(RAW); });
  assert.deepEqual(await submit(fresh[0], formOf()), { message: UNKNOWN, done: false, unknown: true });
  assert.equal(calls, 1);
});

test('formularz przepuszcza przekierowanie i „nie znaleziono”', async () => {
  for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
    await assert.rejects(mount(async () => go()).submit(fresh[0], formOf()), error => digest.test(error.digest));
});

test('komunikat jest na ekranie, a strona ma sekcję, którą każe sprawdzić', () => {
  assert.ok(mount(async () => {}, remembered[0]).html.includes(UNKNOWN));
  const page = readFileSync(new URL('../' + DIR + '[id]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /<h2>Historia zmian<\/h2>/);
  // Klucz zależy od zgłoszenia, jego wersji i wyszukiwania: nieudana próba nie kasuje pamięci ani wpisanych danych.
  assert.match(page, /<PipelineForm key=\{`\$\{lead\.id\}:\$\{lead\.version\}:\$\{search\}`\}/);
});
