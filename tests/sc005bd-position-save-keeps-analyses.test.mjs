// ROADMAP R0 SC-005bd (issue #1109): zapis stanowiska bez zmian nic nie zapisuje, a zmiana, która unieważni analizy CV, wymaga
// potwierdzenia. Akcja i formularz wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Unieważnienie w bazie:
// tests/sc005bd-position-save-keeps-analyses-database.test.mjs. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import * as React from 'react';
import TestRenderer from 'react-test-renderer';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as writeResult from '../lib/write-result.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const company = 'aaaaaaaa-1111-4222-8333-444444444444', position = 'bbbbbbbb-1111-4222-8333-444444444444';
const OLD = '2026-12-28T10:00:00.123456+00:00', NEW = '2026-12-28T10:05:00.654321+00:00';
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/';
const navigation = createRequire(import.meta.url)('next/navigation');

const row = { title: 'Analityk', description: 'Raporty\nDane', tasks: ['Analiza', 'Raport'], kpis: ['Terminowość'], autonomy_level: 3, required_competencies: ['SQL'],
  required_behaviors: positionFields.behaviorAreas.map(([, label]) => `${label}: Standardowy`) };
const same = { title: 'Analityk', description: 'Raporty\nDane', tasks: 'Analiza\nRaport', kpis: 'Terminowość', autonomy_level: '3', required_competencies: 'SQL',
  ...Object.fromEntries(positionFields.behaviorAreas.map(([key]) => [key, 'Standardowy'])) };
const edited = { ...same, title: 'Analityk danych' };

const UNKNOWN = writeResult.unknownPositionEdit;
const afterLost = { error: UNKNOWN, unknown: true };
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${UNKNOWN}`;
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const UNCHANGED = 'Nic się nie zmieniło, więc niczego nie zapisaliśmy. Analizy CV zostają bez zmian.';
const ASK = 'Przeczytaj ostrzeżenie nad przyciskiem „Zapisz zmiany” i potwierdź zmianę.';
const STALE = 'analizy CV do tego stanowiska, gotowe i te w toku, staną się nieaktualne. Ranking i wyniki wrócą dopiero po nowych analizach CV i ich ocenie. Każda nowa analiza zużyje kolejną analizę z puli Twojej firmy.';
const WARNING = `Po tej zmianie ${STALE}`;
const UNCHECKED = `Nie udało się sprawdzić, czy to stanowisko ma analizy CV. Jeśli je ma, po tej zmianie ${STALE}`;
const savedUrl = `/dashboard/${company}/positions/${position}?saved=1&v=${encodeURIComponent(NEW)}`;

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const broken = json(500, { code: '57014', message: RAW, details: RAW, hint: null });
const at = (data, updated_at = OLD) => json(200, [{ ...data, updated_at }]);
const form = values => { const data = new FormData(); for (const [k, v] of Object.entries(values)) data.set(k, v); return data; };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}
const realAccess = load('lib/action-access.ts', { 'next/navigation': navigation });

// stored: odczyt stanowiska, analyses: odczyt aktualnych analiz CV, write: odpowiedź na zapis.
function server({ stored = at(row), analyses = json(200, [{ id: position }]), write = json(200, { id: position, updated_at: NEW }) } = {}) {
  const requests = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target)), method = init?.method ?? 'GET', table = url.pathname.replace('/rest/v1/', '');
      requests.push({ call: `${method} ${table}`, url });
      if (table === 'screening_analysis_versions') return analyses();
      assert.equal(table, 'positions');
      return method === 'GET' ? stored() : write();
    } },
  });
  const { savePosition } = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath() {} }, 'next/navigation': navigation,
    '../../../lib/action-access': realAccess, '../../../lib/company-access': { companyAccess: async () => ({ client, canEdit: true }) },
    '../../../lib/position-fields': positionFields, '../../../lib/requirement-flags': requirementFlags, '../../../lib/write-result': writeResult,
  });
  return { savePosition, requests, writes: () => requests.filter(r => !r.call.startsWith('GET')).length };
}
async function run(values, { state = {}, opened = { id: position, updatedAt: OLD }, ...options } = {}) {
  const api = server(options);
  let result;
  try { result = await api.savePosition(company, opened, state, form(values)); }
  catch (error) { assert.match(String(error.digest), /^NEXT_REDIRECT;/, error); result = { redirect: error.digest.split(';').slice(2, -2).join(';') }; }
  return { result, calls: api.requests.map(r => r.call), requests: api.requests, writes: api.writes() };
}

for (const [name, values, stored] of [
  ['te same dane', same],
  ['spacje, puste wiersze i końce wierszy z przeglądarki', { ...same, title: ' Analityk ', description: 'Raporty\r\nDane\r\n', tasks: ' Analiza\r\n\r\nRaport \r\n' }],
  ['pusty opis', { ...same, description: ' ' }, { ...row, description: null }],
  ['zaznaczone potwierdzenie, ale tekst przywrócony', { ...same, confirm: 'yes' }],
]) test(`bez zmian (${name}): żadnego zapisu, a ekran to mówi`, async () => {
  const options = stored && { stored: at(stored) };
  const { result, calls } = await run(values, options);
  assert.deepEqual(result, { notice: UNCHANGED });
  assert.deepEqual(calls, ['GET positions']);
  assert.deepEqual((await run(values, { ...options, state: afterLost })).result, { error: later(UNCHANGED), unknown: true });
});

const changes = { title: 'Inny', description: '', tasks: 'Raport\nAnaliza', kpis: 'Jakość', autonomy_level: '4', required_competencies: '', responsibility: 'Wysoki' };
for (const [key, value] of Object.entries(changes)) test(`zmiana (${key}) bez potwierdzenia: odmowa z ostrzeżeniem, z potwierdzeniem zapis`, async () => {
  const values = { ...same, [key]: value };
  const refused = await run(values);
  assert.deepEqual(refused.result, { error: `Zmiany nie zostały zapisane. ${ASK}`, confirm: WARNING });
  assert.equal(refused.writes, 0);
  const saved = await run({ ...values, confirm: 'yes' }, { analyses: () => assert.fail('niepotrzebny odczyt') });
  assert.deepEqual(saved.result, { redirect: savedUrl });
  assert.equal(saved.writes, 1);
});

test('odczyt analiz: tylko aktualne analizy tego stanowiska i tej firmy; inna wartość pola to nie potwierdzenie', async () => {
  const { requests, writes } = await run({ ...edited, confirm: 'no' });
  assert.equal(writes, 0);
  assert.deepEqual(Object.fromEntries(requests[1].url.searchParams), { select: 'id', company_id: `eq.${company}`, position_id: `eq.${position}`,
    stale_at: 'is.null', execution_status: 'in.(pending,processing,completed)', limit: '1' });
});

test('brak aktualnych analiz: zmiana zapisuje się bez pytania', async () => {
  assert.deepEqual((await run(edited, { analyses: json(200, []) })).result, { redirect: savedUrl });
});

test('nieudany odczyt analiz: pytanie zamiast zapisu, tekst nie twierdzi, że analizy są', async () => {
  const { result, writes } = await run(edited, { analyses: broken });
  assert.deepEqual(result, { error: `Zmiany nie zostały zapisane. ${ASK}`, confirm: UNCHECKED });
  assert.equal(writes, 0);
});

test('nieudany odczyt stanowiska: nic nie zapisano, także z potwierdzeniem', async () => {
  for (const [state, expected] of [[{}, { error: 'Nie udało się zapisać stanowiska. Twoje odpowiedzi pozostały w formularzu.' }], [afterLost, { error: later(RETRY), unknown: true }]]) {
    const { result, writes } = await run({ ...edited, confirm: 'yes' }, { stored: broken, state });
    assert.deepEqual(result, expected);
    assert.equal(writes, 0);
  }
});

test('ponowienie po zgubionej odpowiedzi: zapisane dane to „zapisane” bez drugiego zapisu, a niezapisane czekają na potwierdzenie', async () => {
  const landed = await run(edited, { state: afterLost, stored: at({ ...row, title: edited.title }, NEW) });
  assert.deepEqual(landed.result, { redirect: savedUrl });
  assert.equal(landed.writes, 0);
  assert.deepEqual((await run(edited, { state: afterLost })).result, { error: later(`${RETRY} ${ASK}`), unknown: true, confirm: WARNING });
});

test('zmiana z innego okna: konflikt przed pytaniem o potwierdzenie i bez zapisu', async () => {
  for (const values of [edited, { ...edited, confirm: 'yes' }]) {
    const { result, writes } = await run(values, { stored: at({ ...row, kpis: ['Z innego okna'] }, NEW) });
    assert.match(result.error, /^To stanowisko zmieniło się po otwarciu tej strony\. Zmiany nie zostały zapisane\./);
    assert.equal(result.confirm, undefined);
    assert.equal(writes, 0);
  }
});

test('nowe stanowisko: sam zapis, bez odczytów i bez ostrzeżenia', async () => {
  const { result, calls } = await run(same, { opened: null, write: json(201, { id: position, updated_at: NEW }) });
  assert.deepEqual(result, { redirect: `/dashboard/${company}/positions/${position}?saved=1` });
  assert.deepEqual(calls, ['POST positions']);
});

// ---- formularz
const { act } = TestRenderer;
async function mount(t, savePosition, edit = true) {
  const none = () => assert.fail('inna akcja');
  const { PositionForm } = load(DIR + 'forms.tsx', {
    react: React, 'next/navigation': navigation, './actions': { savePosition, saveProfile: none, createRecruitment: none },
    '../../components/submit-button': { SubmitButton: ({ children }) => React.createElement('button', { type: 'submit' }, children) },
    '../../../lib/position-fields': positionFields, '../../../lib/write-result': writeResult,
  });
  let view;
  await act(async () => { view = TestRenderer.create(React.createElement(PositionForm, { companyId: company,
    position: edit ? { id: position, company_id: company, status: 'active', created_at: OLD, ...row, updated_at: OLD } : undefined })); });
  t.after(() => act(() => view.unmount()));
  const field = name => view.root.find(node => typeof node.type === 'string' && node.props.name === name);
  const values = () => Object.fromEntries(Object.keys(same).map(name => [name, field(name).props.value]));
  const box = () => view.root.findAll(node => node.type === 'input' && node.props.name === 'confirm');
  return {
    values, box, text: () => JSON.stringify(view.toJSON()),
    type: (name, value) => act(async () => field(name).props.onChange({ target: { value } })),
    submit: (confirmed = false) => act(async () => { React.startTransition(() => view.root.findByType('form').props.action(form({ ...values(), ...(confirmed && { confirm: box()[0].props.value }) }))); }),
  };
}

test('formularz: ostrzeżenie dopiero przy zmianie, tekst zostaje, a potwierdzenie przetrwa zerwane połączenie', async t => {
  const api = server({ write: async () => { throw new TypeError(RAW); } });
  const view = await mount(t, api.savePosition);
  await view.submit();
  assert.ok(view.text().includes(UNCHANGED));
  assert.equal(view.box().length, 0);

  await view.type('title', 'Mój tytuł');
  await view.submit();
  assert.ok(view.text().includes(WARNING));
  assert.ok(!view.text().includes(UNCHANGED));
  assert.equal(view.values().title, 'Mój tytuł');
  assert.equal(view.box()[0].props.required, true);
  assert.equal(api.writes(), 0);

  await view.submit(true);
  assert.equal(api.writes(), 1);
  assert.ok(view.text().includes(UNKNOWN));
  assert.ok(view.text().includes(WARNING));
  assert.equal(view.box().length, 1);
  assert.equal(view.values().title, 'Mój tytuł');
  await view.submit(true);
  assert.equal(api.writes(), 2);
});

test('formularz: po przywróceniu tekstu ostrzeżenie znika', async t => {
  const view = await mount(t, server().savePosition);
  await view.type('title', 'Mój tytuł');
  await view.submit();
  assert.equal(view.box().length, 1);
  await view.type('title', row.title);
  await view.submit(true);
  assert.ok(view.text().includes(UNCHANGED));
  assert.equal(view.box().length, 0);
});

test('formularz: wyjątek przy ponowieniu nie gubi ostrzeżenia ani potwierdzenia', async t => {
  const replies = [async () => ({ error: 'Odmowa', confirm: WARNING }), async () => { throw new TypeError(RAW); }];
  const view = await mount(t, (...args) => replies.shift()(...args));
  await view.submit();
  await view.submit(true);
  assert.ok(view.text().includes(UNKNOWN));
  assert.equal(view.box().length, 1);
});

test('formularz nowego stanowiska nie pokazuje ostrzeżenia', async t => {
  const view = await mount(t, async () => ({ error: 'Odmowa' }), false);
  await view.submit();
  assert.equal(view.box().length, 0);
  assert.ok(!view.text().includes('nieaktualne'));
});
