// ROADMAP R0 SC-005az (issue #1088): zmiana nazwy, wstrzymanie, zamknięcie i wznowienie rekrutacji. Akcje i formularze
// wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Role, inna firma, równoczesne zmiany i to, co naprawdę się
// zatrzymuje, na prawdziwej bazie: tests/sc005az-recruitment-edit-database.test.mjs. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import TestRenderer from 'react-test-renderer';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as applicationWithdrawal from '../lib/application-withdrawal.ts';
import * as recruitmentStatus from '../lib/recruitment-status.ts';
import * as shortlistTestStates from '../lib/shortlist-test-states.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as writeResult from '../lib/write-result.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const company = 'aaaaaaaa-1111-4222-8333-444444444444', recruitment = 'bbbbbbbb-1111-4222-8333-444444444444';
const OLD = '2026-12-28T10:00:00.123456+00:00', NEW = '2026-12-28T10:05:00.654321+00:00';
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', LIB = '../../../../../lib/';
const navigation = createRequire(import.meta.url)('next/navigation');

const UNKNOWN_NAME = 'Nie wiemy, czy nowa nazwa rekrutacji została zapisana. Nazwa pozostała w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tej rekrutacji, jaką ma nazwę.';
const UNKNOWN_STATUS = 'Nie wiemy, czy status rekrutacji został zmieniony. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tej rekrutacji, jaki jest „Status rekrutacji”.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const NAME_FAILED = 'Nazwa nie została zmieniona.', STATUS_FAILED = 'Status nie został zmieniony.';
const NAME_INVALID = 'Podaj nazwę rekrutacji (do 200 znaków).', BAD_TARGET = 'Tej zmiany statusu nie można wykonać. Odśwież stronę.';
const gone = tail => `Ta rekrutacja nie jest już dostępna. ${tail}`;
const busy = tail => `Nie można teraz zmienić tej rekrutacji: trwa usuwanie danych jednego z jej kandydatów albo ktoś właśnie zmienia jego dane. ${tail} Spróbuj ponownie za chwilę. Jeśli to się powtarza, właściciel firmy może sprawdzić żądania usunięcia danych.`;

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });
const throws = async () => { throw new TypeError(RAW); };
const zeroRows = json(200, []), oneRow = json(200, [{ id: recruitment }]);
const row = (name, status, updated_at) => json(200, [{ name, status, updated_at }]);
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

async function run(call, { write = oneRow, read = () => assert.fail('niepotrzebny odczyt'), canEdit = true, access } = {}) {
  const requests = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (target, init) => {
      const url = new URL(String(target)), method = init?.method ?? 'GET';
      requests.push({ method, url, body: init?.body ? JSON.parse(init.body) : null });
      assert.equal(url.pathname, '/rest/v1/recruitments');
      return method === 'GET' ? read() : write();
    } },
  });
  const actions = load(DIR + 'recruitment-actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [LIB + 'action-access']: realAccess, [LIB + 'company-access']: { companyAccess: access ?? (async () => ({ client, canEdit })) },
    [LIB + 'recruitment-status']: recruitmentStatus, [LIB + 'write-result']: writeResult,
  });
  const result = await call(actions);
  return { result, requests, revalidated, writes: requests.filter(r => r.method !== 'GET').length };
}
const rename = ({ state = {}, name = ' Nowa nazwa ', before = 'Stara', ...options } = {}) =>
  run(a => a.renameRecruitment(company, recruitment, before, state, form({ name })), options);
const change = ({ state = {}, from = 'open', to = 'paused', ...options } = {}) =>
  run(a => a.changeRecruitmentStatus(company, recruitment, { status: from, updated_at: OLD }, state, form({ status: to })), options);
const paths = [[`/dashboard/${company}`], [`/dashboard/${company}/recruitments/${recruitment}`, 'layout']];
const params = url => Object.fromEntries(url.searchParams);

test('nazwa: zapis samej nazwy, filtr firmy, rekrutacji i poprzedniej nazwy (updated_at się przy nazwie nie zmienia)', async () => {
  const { result, requests, revalidated } = await rename();
  assert.deepEqual(result, { saved: true, name: 'Nowa nazwa' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'PATCH');
  assert.deepEqual(requests[0].body, { name: 'Nowa nazwa' });
  assert.deepEqual(params(requests[0].url), { company_id: `eq.${company}`, id: `eq.${recruitment}`, name: 'eq.Stara', select: 'id' });
  assert.deepEqual(revalidated, paths);
});

test('status: dozwolone zmiany, filtr wersji; wznowienie czyści closed_at, a opened_at nigdy się nie zmienia', async () => {
  const allowed = { draft: ['paused', 'closed'], open: ['paused', 'closed'], paused: ['open', 'closed'], closed: ['open'] };
  for (const from of ['draft', 'open', 'paused', 'closed', 'toString']) for (const to of ['draft', 'open', 'paused', 'closed', '', 'toString']) {
    const { result, requests, revalidated } = await change({ from, to });
    if (!Object.hasOwn(allowed, from) || !allowed[from].includes(to)) {
      assert.deepEqual([result, requests.length], [{ error: BAD_TARGET }, 0], `${from} → ${to}`);
      continue;
    }
    assert.deepEqual(result, { saved: true }, `${from} → ${to}`);
    assert.deepEqual(requests.map(r => r.body), [to === 'open' ? { status: to, closed_at: null } : { status: to }]);
    assert.deepEqual(params(requests[0].url), { company_id: `eq.${company}`, id: `eq.${recruitment}`, status: `eq.${from}`, updated_at: `eq.${OLD}`, select: 'id' });
    assert.deepEqual(revalidated, paths);
  }
});

test('odczyt po zapisie bez wiersza filtruje firmę i rekrutację', async () => {
  for (const { requests } of [await rename({ write: zeroRows, read: row('Inna', 'open', OLD) }), await change({ write: zeroRows, read: row('Stara', 'closed', NEW) })])
    assert.deepEqual(params(requests[1].url), { select: 'name,status,updated_at', company_id: `eq.${company}`, id: `eq.${recruitment}` });
});

for (const [kind, call, UNKNOWN, FAILED] of [['nazwa', rename, UNKNOWN_NAME, NAME_FAILED], ['status', change, UNKNOWN_STATUS, STATUS_FAILED]]) {
  const afterLost = { error: UNKNOWN, unknown: true };
  const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${UNKNOWN}`;
  for (const [name, write] of Object.entries({
    'zerwane połączenie': throws, '503 z JSON bez kodu': json(503, { message: RAW }), '400 z pustym kodem': rejected('', 400),
    '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503, headers: { 'content-type': 'text/html' } }),
    '08006': rejected('08006', 503), '40003': rejected('40003', 500), '204 bez treści': async () => new Response(null, { status: 204 }),
  })) test(`${kind}, ${name}: wynik nieznany, zapis wysłany raz`, async () => {
    for (const state of [{}, afterLost]) {
      const { result, writes, revalidated } = await call({ write, state });
      assert.deepEqual(result, afterLost);
      assert.equal(writes, 1);
      assert.deepEqual(revalidated, []);
    }
  });

  const accessFailed = kind === 'nazwa' ? 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.' : 'Nie zmieniono statusu z powodu chwilowego błędu. Spróbuj ponownie.';
  const unchecked = tail => `Nie udało się sprawdzić ${kind === 'nazwa' ? 'obecnej nazwy' : 'obecnego statusu'} rekrutacji. ${tail}`;
  const changed = tail => (kind === 'nazwa'
    ? `Nazwa tej rekrutacji zmieniła się po otwarciu tej strony na „Z innego okna”. ${tail} Odśwież stronę i wprowadź poprawkę jeszcze raz.`
    : `Ta rekrutacja zmieniła się po otwarciu tej strony (status teraz: Zamknięta). ${tail} Odśwież stronę i zdecyduj jeszcze raz.`);
  // [nazwa, opcje, tekst pierwszej próby, tekst po nieznanym wyniku, liczba zapisów]
  for (const [name, options, first, after, sent] of [
    ...[['42501', 403], ['23514', 400], ['57014', 500], ['40001', 500], ['40P01', 500]]
      .map(([code, status]) => [`odmowa ${code}`, { write: rejected(code, status) }, FAILED, later(RETRY), 1]),
    ...[['PT409', 409], ['PT404', 404]].map(([code, status]) => [`strażnik usuwania ${code}`, { write: rejected(code, status) }, busy(FAILED), later(busy(RETRY)), 1]),
    ['rekrutacja niedostępna', { write: zeroRows, read: zeroRows }, gone(FAILED), gone(RETRY), 1],
    ['zmiana z innego okna', { write: zeroRows, read: row('Z innego okna', 'closed', NEW) }, changed(FAILED), later(changed(RETRY)), 1],
    ['prawo edycji odebrane w trakcie', { write: zeroRows, read: row('Stara', 'open', OLD) }, READ_ONLY, READ_ONLY, 1],
    ['błąd odczytu po zapisie bez wiersza', { write: zeroRows, read: rejected('57014', 500) }, unchecked(FAILED), later(unchecked(RETRY)), 1],
    ...(kind === 'nazwa' ? ['  ', 'x'.repeat(201)].map(value => ['błędna nazwa', { name: value }, NAME_INVALID, later(NAME_INVALID), 0]) : [['zły status', { to: 'draft' }, BAD_TARGET, later(BAD_TARGET), 0]]),
    ['tylko odczyt', { canEdit: false }, READ_ONLY, READ_ONLY, 0],
    ['błąd sprawdzenia dostępu', { access: async () => { throw new Error(RAW); } }, accessFailed, UNKNOWN, 0],
  ]) test(`${kind}, ${name}: prawdziwy powód, także po nieznanym wyniku`, async t => {
    t.mock.method(console, 'error', () => {});
    for (const [state, expected] of [[{}, { error: first }], [afterLost, { error: after, unknown: true }]]) {
      const { result, writes, revalidated } = await call({ ...options, state });
      assert.deepEqual(result, expected);
      assert.equal(writes, sent);
      assert.deepEqual(revalidated, []);
    }
  });

  test(`${kind}: ponowienie po zgubionej odpowiedzi widzi, że zmiana jest już w bazie`, async () => {
    const { result, revalidated } = await call({ state: afterLost, write: zeroRows, read: row('Nowa nazwa', 'paused', NEW) });
    assert.deepEqual(result, kind === 'nazwa' ? { saved: true, name: 'Nowa nazwa' } : { saved: true });
    assert.deepEqual(revalidated, paths);
  });

  test(`${kind}: wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
      await assert.rejects(call({ access: async () => go() }), error => digest.test(error.digest));
  });
}

test('status: zmiana w innym oknie, po której status jest ten sam, też zatrzymuje zapis', async () => {
  const { result } = await change({ write: zeroRows, read: row('Stara', 'open', NEW) });
  assert.match(result.error, /^Ta rekrutacja zmieniła się po otwarciu tej strony \(status teraz: Otwarta\)\. Status nie został zmieniony\./);
});

// ---- formularze
const { act } = TestRenderer;
const SubmitButton = ({ children }) => React.createElement('button', { type: 'submit' }, children);
function forms(actions) {
  const none = () => assert.fail('inna akcja');
  return load(DIR + 'recruitment-forms.tsx', {
    react: React, 'next/navigation': navigation, './recruitment-actions': { renameRecruitment: none, changeRecruitmentStatus: none, ...actions },
    '../../../../components/submit-button': { SubmitButton }, [LIB + 'recruitment-status']: recruitmentStatus, [LIB + 'write-result']: writeResult,
  });
}
const props = data => ({ recruitment: { id: recruitment, company_id: company, name: 'Stara', status: 'open', updated_at: OLD, ...data } });
async function mount(t, Form) {
  let view;
  await act(async () => { view = TestRenderer.create(React.createElement(Form, props())); });
  t.after(() => act(() => view.unmount()));
  return {
    root: view.root, refresh: data => act(async () => view.update(React.createElement(Form, props(data)))),
    submit: (at, values) => act(async () => { React.startTransition(() => view.root.findAllByType('form')[at].props.action(form(values))); }),
    text: role => view.root.findAllByProps({ role }).map(p => p.children.join('')),
  };
}

test('formularz nazwy: wpisana nazwa i pamięć nieznanego wyniku zostają aż do zapisu; odświeżenie nie podmienia poprzedniej nazwy', async t => {
  const calls = [];
  const replies = [throws, async () => ({ error: READ_ONLY, unknown: true }), async () => ({ saved: true, name: 'Nowa' }), async () => ({ error: NAME_FAILED })];
  const view = await mount(t, forms({ renameRecruitment: async (...args) => { calls.push(args); return replies.shift()(); } }).RecruitmentNameForm);
  const input = () => view.root.findByProps({ name: 'name' });
  assert.equal(input().props.value, 'Stara');
  await act(async () => input().props.onChange({ target: { value: 'Nowa' } }));
  await view.submit(0, { name: 'Nowa' });
  assert.deepEqual(view.text('alert'), [UNKNOWN_NAME]);
  let prevented = false;
  view.root.findByType('form').props.onReset({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented, 'React nie czyści pola po akcji');
  await view.refresh({ name: 'Z innego okna' });
  assert.equal(input().props.value, 'Nowa');
  await view.submit(0, { name: 'Nowa' });
  await view.submit(0, { name: 'Nowa' });
  assert.deepEqual([view.text('status'), view.text('alert')], [['Nazwa rekrutacji jest zapisana.'], []]);
  await view.submit(0, { name: 'Nowa' });
  assert.deepEqual(view.text('alert'), [NAME_FAILED]);
  const lost = { error: UNKNOWN_NAME, unknown: true };
  assert.deepEqual(calls.map(args => args.slice(0, 4)), [[company, recruitment, 'Stara', {}], [company, recruitment, 'Stara', lost],
    [company, recruitment, 'Stara', { error: READ_ONLY, unknown: true }], [company, recruitment, 'Nowa', { saved: true, name: 'Nowa' }]]);
});

test('formularz statusu: jedna pamięć wyniku dla wszystkich przycisków, wersja zgodna z widocznym statusem', async t => {
  const calls = [], replies = [throws, async () => ({ error: STATUS_FAILED, unknown: true }), async () => ({ saved: true })];
  const view = await mount(t, forms({ changeRecruitmentStatus: async (...args) => { calls.push(args); return replies.shift()(); } }).RecruitmentStatusForm);
  await view.submit(0, { status: 'paused' });
  assert.deepEqual(view.text('alert'), [UNKNOWN_STATUS]);
  await view.submit(1, { status: 'closed' });
  await view.refresh({ status: 'paused', updated_at: NEW });
  assert.deepEqual(view.text('alert'), [STATUS_FAILED], 'komunikat zostaje po zmianie przycisków');
  await view.submit(1, { status: 'closed' });
  assert.deepEqual([view.text('status'), view.text('alert')], [['Status rekrutacji jest zapisany.'], []]);
  assert.deepEqual(calls.map(([, , before, state, data]) => [before, state, data.get('status')]), [
    [{ status: 'open', updated_at: OLD }, {}, 'paused'], [{ status: 'open', updated_at: OLD }, { error: UNKNOWN_STATUS, unknown: true }, 'closed'],
    [{ status: 'paused', updated_at: NEW }, { error: STATUS_FAILED, unknown: true }, 'closed']]);
});

test('ekran: przyciski zależą od statusu, a przed wstrzymaniem i zamknięciem widać, co się zatrzyma i co zostaje', () => {
  const { RecruitmentStatusForm, RecruitmentNameForm } = forms({});
  const sections = status => renderToStaticMarkup(React.createElement(RecruitmentStatusForm, props({ status }))).split('<details>').slice(1);
  const P = 'Wstrzymaj rekrutację', C = 'Zamknij rekrutację', O = 'Wznów rekrutację';
  for (const [status, expected] of [['draft', [P, C]], ['open', [P, C]], ['paused', [O, C]], ['closed', [O]], ['nieznany', []]]) {
    const found = sections(status);
    assert.deepEqual(found.map(html => html.match(/<summary>(.*?)<\/summary>/)[1]), expected, status);
    for (const [n, html] of found.entries()) {
      const text = html.slice(0, html.indexOf('<form'));
      assert.ok(html.includes(`<button type="submit">${expected[n]}</button>`));
      if (expected[n] === O) { assert.match(text, /linki do testu znów zadziałają.*pozostaną oznaczone jako nieaktualne, więc ranking i wyniki wrócą dopiero po nowych analizach CV i ich ocenie/s); continue; }
      for (const part of ['Nowe CV:', 'Nowe analizy CV:', 'nie wydasz nowego, a wydane linki przestaną działać',
        'Sesja Assessment Center: nie zapiszesz w niej etapów, ocen ani finalistów. Baza odmawia takich zapisów.',
        'CV z paczki, które czekają na analizę: nie zostaną przeanalizowane.', 'Co zostaje:</strong> kandydaci, ich CV i shortlista. Ta zmiana nie usuwa danych',
        'Ranking, wyniki i dowody znikną z raportu rekrutacji i z pliku CSV.', 'Zanim zmienisz status, pobierz raport rekrutacji i plik CSV.',
        'Wznowienie rekrutacji tych wyników nie przywróci.', 'nowe analizy CV i je ocenić;'])
        assert.ok(text.includes(part), part);
      // Stary tekst obiecywał, że raporty zostają: to już nieprawda.
      assert.ok(!text.includes('shortlista i raporty') && !text.includes('niczego nie usuwa'), 'stary tekst „co zostaje”');
      assert.equal(text.includes('okresy przechowywania danych'), expected[n] === C);
    }
  }
  assert.match(renderToStaticMarkup(React.createElement(RecruitmentNameForm, props())), /<label>Nazwa rekrutacji<input [^>]*name="name"/);
});

test('strona rekrutacji: formularze dla osoby z prawem edycji, brak dla roli tylko do odczytu', async () => {
  const stored = { id: recruitment, company_id: company, name: 'Stara', status: 'open', updated_at: OLD, position_id: 'p', opened_at: null };
  for (const canEdit of [true, false]) {
    const shown = [], spy = name => p => { shown.push([name, p]); return null; };
    const chain = one => { const q = { then: (ok, no) => Promise.resolve({ data: [], error: null }).then(ok, no), maybeSingle: async () => ({ data: one, error: null }) };
      for (const name of ['select', 'eq', 'gt', 'is', 'in', 'order', 'limit']) q[name] = () => q; return q; };
    const client = { from: table => chain(table === 'recruitments' ? stored : { status: 'active' }), rpc: async () => ({ data: [], error: null }) };
    const Page = load(DIR + 'page.tsx', {
      'next/link': { __esModule: true, default: ({ children, href }) => React.createElement('a', { href }, children) }, 'next/navigation': navigation,
      [LIB + 'company-access']: { companyAccess: async () => ({ client, canEdit }) },
      [LIB + 'application-withdrawal']: applicationWithdrawal, [LIB + 'screening-closed']: screeningClosed, [LIB + 'recruitment-status']: recruitmentStatus,
      [LIB + 'assessment-center-preview']: { assessmentCenterPreviewEnabled: () => false },
      [LIB + 'preselection-currency']: { loadCurrentRanking: async () => new Map(), withGroupCurrency: rows => rows, withClosedNotice: async (_c, _i, _r, rows) => rows },
      './assessment-forms': { StageForm: () => null, StageControls: () => null }, './bulk/groups': { PreselectionGroups: () => null },
      [LIB + 'shortlist-test-states']: shortlistTestStates,
      './recruitment-forms': { RecruitmentNameForm: spy('name'), RecruitmentStatusForm: spy('status') },
    }).default;
    renderToStaticMarkup(await Page({ params: Promise.resolve({ companyId: company, recruitmentId: recruitment }) }));
    assert.deepEqual(shown, canEdit ? ['name', 'status'].map(name => [name, props()]) : []);
  }
});
