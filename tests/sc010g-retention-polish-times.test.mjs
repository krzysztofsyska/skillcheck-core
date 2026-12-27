// SC-010g (issue #895): godziny na ekranach retencji i usuwania danych są po polsku, w czasie polskim, zamiast
// surowego zapisu z bazy. Atrybuty dateTime, kursory stron i sprawdzanie ważności dalej używają surowej wartości.
// Strony, formularze i parsery działają naprawdę; atrapami są klient bazy, akcje i nawigacja. Dane fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const company = 'app/dashboard/[companyId]/';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUMMER = { raw: '2026-07-01T10:05:06.123456+00:00', text: '1 lipca 2026 12:05 (czasu polskiego)' };
const WINTER = { raw: '2026-12-24T22:30:00+00:00', text: '24 grudnia 2026 23:30 (czasu polskiego)' };
const UNREADABLE = 'nie udało się odczytać daty';

// Moduły z lib/ i lokalne komponenty ładują się naprawdę, chyba że test poda atrapę.
function load(file, mocks = {}) {
  const absolute = join(root, file);
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    for (const extension of ['.ts', '.tsx']) {
      const path = join(dirname(absolute), name + extension);
      if (name.startsWith('.') && existsSync(path)) return load(path.slice(root.length), mocks);
    }
    return req(name);
  };
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, absolute);
  return mod.exports;
}
const { polishDateTime } = load('lib/polish-date-time.ts');
const html = element => renderToStaticMarkup(element)
  .replace(/<!-- -->|<script>[\s\S]*?<\/script>/g, '').replace(/ o (?=\d\d:\d\d)|,(?= \d\d:\d\d)/g, '');

// `states`: kolejne stany useActionState; `now`: czas, który formularz zna po uruchomieniu zegara.
function fakeReact(states, now) {
  let action = 0;
  return { ...React, useActionState: () => [states[action++] ?? {}, () => {}, false],
    useState: initial => (initial === 0 ? [now, () => {}] : React.useState(initial)) };
}
const navigation = { notFound() { throw new Error('404'); }, useRouter: () => ({ refresh() {}, replace() {} }) };
const actions = new Proxy({}, { get: () => () => {} });
const link = { __esModule: true, default: props => React.createElement('a', { href: props.href }, props.children) };

const ticket = { preview_ticket_id: uuid(8), scope_kind: 'candidate_record', candidate_count: 1, counts: {}, blockers: [],
  policy_revision: 1, resolution_revision: null, manifest_hash: 'hash', schema_signature: 'sig', generated_at: SUMMER.raw };
function authorization(expires_at, now) {
  const forms = load(company + 'retention/forms.tsx', {
    react: fakeReact([{ ticket: { ...ticket, expires_at } }], now), 'next/navigation': navigation, './actions': actions });
  return html(React.createElement(forms.ErasureAuthorization, { companyId: uuid(1), candidateId: uuid(2) }));
}
function preview(expires_at, now) {
  const forms = load(company + 'candidates/[candidateId]/retention/forms.tsx', {
    react: fakeReact([{ preview: { ...ticket, expires_at } }], now), 'next/navigation': navigation, './actions': actions,
    '../../../retention/forms': { ErasureAuthorization: () => null } });
  return html(React.createElement(forms.PreviewForm, { companyId: uuid(1), candidateId: uuid(2) }));
}

const schedule = { revision: 1, delegation_id: uuid(4), policy_revision: 2, execution_mode: 'suggest_only', max_batch: 25,
  revoked: false, owner_current: true, authorization_enabled: false, production_ready: false, blockers: [], last_tick_at: null,
  oldest_pending_at: null, suggestions: 0, authorized: 0, holds: 0, blocked: 0, expired_leases: 0, lag_seconds: null };
const access = data => ({ companyAccess: async () => ({ company: { owner_id: uuid(1) }, user: { id: uuid(1) },
  client: { rpc: async name => ({ data: data[name] ?? null, error: null }) } }) });
async function panel(changes = {}, suggestions = []) {
  const component = load(company + 'retention/scheduler-panel.tsx', {
    'next/link': link, 'next/navigation': navigation,
    '../../../../lib/company-access': access({ get_retention_schedule: { ...schedule, ...changes }, get_retention_suggestions: suggestions }),
    './scheduler-forms': { ScheduleConfiguration: () => null, ScheduleRevocation: () => null } }).default;
  return html(await component({ companyId: uuid(1) }));
}
async function requests(rows) {
  const page = load(company + 'retention/page.tsx', {
    'next/link': link, 'next/navigation': navigation, './forms': { CancelErasureForm: () => null }, './scheduler-panel': { __esModule: true, default: () => null },
    '../../../../lib/company-access': access({ list_candidate_erasure_requests: rows }) }).default;
  return html(await page({ params: Promise.resolve({ companyId: uuid(1) }), searchParams: Promise.resolve({}) }));
}
const suggestion = (n, due_at) => ({ id: uuid(100 + n), anchor_candidate_id: uuid(5), status: 'suggested', due_at, blockers: [],
  created_at: SUMMER.raw, request_id: null });
const request = (n, cancelled_at) => ({ request_id: uuid(200 + n), status: cancelled_at ? 'cancelled' : 'authorized', generation: 1,
  scope_kind: 'candidate_record', candidate_count: 1, created_at: SUMMER.raw, cancelled_at, execution_enabled: false,
  phase: cancelled_at ? 'cancelled' : 'local_frozen', blockers: [], can_cancel: !cancelled_at });

test('wspólny format: nieczytelna wartość daje zdanie zamiast „Invalid Date”', () => {
  for (const value of ['', 'infinity', 'zła data']) assert.equal(polishDateTime(value), UNREADABLE);
});

for (const [name, render] of [['podgląd zakresu', preview], ['potwierdzenie usunięcia', authorization]]) {
  test(`${name}: ważność w czasie polskim latem i zimą, sprawdzana na surowej wartości`, () => {
    for (const { raw, text } of [SUMMER, WINTER]) {
      const valid = render(raw, Date.parse(raw) - 1);
      assert.ok(valid.includes(`Ważny do: ${text}.`), valid);
      assert.ok(!valid.includes(raw));
      assert.doesNotMatch(valid, /Podgląd wygasł/);
      assert.match(render(raw, Date.parse(raw)), /Podgląd wygasł/);
    }
  });
  test(`${name}: nieczytelna ważność nie psuje ekranu`, () => {
    assert.ok(render('zła data', 1).includes(`Ważny do: ${UNREADABLE}.`));
  });
}

test('monitor: godziny w czasie polskim, dateTime z surową wartością', async () => {
  const page = await panel({ oldest_pending_at: SUMMER.raw, last_tick_at: WINTER.raw });
  for (const { raw, text } of [SUMMER, WINTER]) assert.ok(page.includes(`<time dateTime="${raw}">${text}</time>`), page);
});

test('monitor i propozycje: brak wartości mówi to samo co dotąd', async () => {
  const page = await panel({}, [suggestion(1, null)]);
  for (const text of ['Brak oczekującego wykonania', 'Brak zarejestrowanego przebiegu', 'Termin retencji: nieustalony.'])
    assert.ok(page.includes(text), text);
});

test('propozycje: termin w czasie polskim, kursor następnej strony z surową wartością', async () => {
  const page = await panel({}, Array.from({ length: 25 }, (_, n) => suggestion(n, WINTER.raw)));
  assert.equal(page.split(`Termin retencji: ${WINTER.text}.`).length - 1, 25);
  assert.ok(page.includes(`suggestion_before=${encodeURIComponent(SUMMER.raw)}&amp;`));
});

test('żądania usunięcia: utworzenie i anulowanie w czasie polskim, kursor z surową wartością', async () => {
  const page = await requests(Array.from({ length: 25 }, (_, n) => request(n, n ? null : WINTER.raw)));
  assert.ok(page.includes(`Utworzono: ${SUMMER.text}. Anulowano: ${WINTER.text}.`), page);
  assert.ok(page.includes(`Utworzono: ${SUMMER.text}.</p>`));
  assert.ok(page.includes(`?before=${encodeURIComponent(SUMMER.raw)}&amp;id=`));
  assert.ok(!page.replace(/href="[^"]*"/g, '').includes(SUMMER.raw));
});
