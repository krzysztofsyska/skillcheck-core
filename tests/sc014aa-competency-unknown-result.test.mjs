// ROADMAP R1 SC-014aa (issue #978): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu wydanie, wymiana i odwołanie
// dostępu do testu oraz zapis oceny testu mogły przejść w bazie, więc nie wolno pisać, że brakuje dostępu. Odmowy zachowują
// dotychczasowe teksty, odczyt list_competency_test_access nie jest opisywany jak nieznany zapis, a ponowienie z formularza
// zachowuje klucz żądania. Akcje i formularz wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import ts from 'typescript';
import * as staff from '../lib/competency-staff.ts';
import * as staffAccess from '../lib/competency-access.ts';
import * as competencyTest from '../lib/competency-test.ts';
import * as staffResponse from '../lib/competency-staff-response.ts';
import { exerciseUuid } from '../lib/exercise-context-identity.ts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, create } = TestRenderer;
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const route = { companyId: id('a'), recruitmentId: id('b'), applicationId: id('c') };
const definitionId = id('d'), attemptId = id('e'), requestKey = id('f'), grantId = id('1');
const RAW = 'synthetic raw database message', TOKEN = 'ab'.repeat(32), ORIGIN = 'https://broker.example.test';
const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';
const PATH = `/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}/exercises`;
process.env.COMPETENCY_BROKER_ORIGIN = ORIGIN;

const DENIED = 'Dostęp do testu jest niedostępny. Sprawdź uprawnienia, shortlistę i stan zgłoszenia.';
const CHANGED = 'Stan zmienił się. Odśwież stronę i sprawdź status przed ponowieniem.';
const FIELDS = 'Sprawdź termin i wymagane pola.';
const PACKAGE = staff.competencyActionError('PT402');
const READ_FAILED = 'Nie wykonano tej operacji z powodu chwilowego błędu. Spróbuj ponownie.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const REVIEW_FAILED = 'Nie zapisano oceny z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const PACKAGE_CHECK = 'Nie udało się teraz sprawdzić pakietu firmy. Odśwież stronę za chwilę.';
const STILL = ' Nadal nie wiemy, czy poprzednia próba przeszła.';
const REVIEW_CHANGED = 'Ocena mogła zostać zapisana przy poprzedniej próbie. Skopiuj wpisane cytaty, odśwież stronę i sprawdź, czy widać nową „Wersja oceny”, zanim spróbujesz ponownie.';

const definition = { title: 'Test planowania', kind: 'competency_test', instructions: 'Zaplanuj działanie',
  expectedOutput: 'Plan', durationMinutes: 20,
  criteria: [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }] };
const answer = { ...route, attemptId, definitionId, workSample: 'Najpierw ustalę cel i terminy.' };
const grant = { grantId, definitionId, revision: 1, startBy: '2026-12-30T10:00:00+00:00', state: 'not_started', attemptId: null, deadlineAt: null };
const listed = (...access) => ({ cancelled: false, shortlisted: true, access });

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = status => async () => new Response(`<html>${RAW}</html>`, { status, headers: { 'content-type': 'text/html' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status = 400) => json(status, { code, message: RAW, details: RAW, hint: null });
const unanswered = {
  'zerwane połączenie': throws,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': html(503),
  'pusty kod': rejected(''),
  'kod spoza klas odmowy (08006)': rejected('08006', 503),
};
// PT4xx i 42501 zgłaszają funkcje testu i ich strażnicy; reszta to błędy samej bazy albo PostgREST przed wywołaniem funkcji.
const refusals = { PT402: PACKAGE, PT409: CHANGED, PT422: FIELDS, PT404: DENIED, 42501: DENIED, 42883: DENIED, 22023: DENIED,
  '22P02': DENIED, 23503: DENIED, 23505: DENIED, 23514: DENIED, 55000: DENIED, '55P03': DENIED, P0001: DENIED, 57014: DENIED,
  PGRST202: DENIED, PGRST301: DENIED };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}
const actionAccess = load('lib/action-access.ts', { 'next/navigation': createRequire(import.meta.url)('next/navigation') });

const form = (values = {}) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const grantForm = () => form({ requestKey, hours: '24' });
const reviewForm = (evidence = 'ustalę cel') => form({ 'rating-0': 'meets', 'evidence-0': evidence });

const actions = [
  { name: 'wydanie', write: 'create_competency_test_grant', list: listed(), reply: { token: TOKEN },
    call: (a, state, data = grantForm()) => a.issueCompetencyGrant(route, definitionId, state, data),
    done: { confirmed: true, link: `${ORIGIN}/zadanie-kompetencyjne#grant=${TOKEN}` },
    unknown: 'Nie wiemy, czy dostęp do testu został wydany. Kliknij ponownie „Wydaj dostęp do tej wersji”, aby to sprawdzić. Drugi dostęp nie powstanie.' },
  { name: 'wymiana linku', write: 'rotate_competency_test_grant', list: listed(grant), reply: { token: TOKEN },
    call: (a, state, data = grantForm()) => a.rotateCompetencyGrant(route, grantId, 1, state, data),
    done: { confirmed: true, link: `${ORIGIN}/zadanie-kompetencyjne#grant=${TOKEN}` },
    unknown: 'Nie wiemy, czy link do testu został wymieniony. Poprzedni link może już nie działać. Nie odświeżaj strony i kliknij ponownie „Rotuj link i unieważnij poprzedni”, aby to sprawdzić. Ta sama wymiana nie wykona się drugi raz.' },
  { name: 'odwołanie', write: 'revoke_competency_test_grant', list: listed(grant), reply: { revoked: true },
    call: (a, state, data = grantForm()) => a.revokeCompetencyGrant(route, grantId, state, data),
    done: { confirmed: true, message: 'Dostęp odwołany. Poprzedni link i sesje są nieważne.' },
    unknown: 'Nie wiemy, czy dostęp został odwołany. Link może nadal działać. Kliknij ponownie „Odwołaj dostęp” (to bezpieczne) albo odśwież stronę i sprawdź, czy przy tej wersji testu widać „Dostęp odwołany”.' },
  { name: 'ocena', write: 'save_competency_test_review', review: true, reply: id('2'),
    call: (a, state, data = reviewForm()) => a.saveCompetencyReview(route, attemptId, 0, state, data),
    done: { message: 'Zapisano nową wersję oceny z dowodami.' },
    unknown: 'Nie wiemy, czy ocena została zapisana. Skopiuj wpisane cytaty, bo odświeżenie strony je usunie. Potem odśwież stronę i sprawdź, czy widać nową „Wersja oceny”, zanim spróbujesz ponownie.' },
];
const grants = actions.filter(action => !action.review), [issue, , , review] = actions;

// `replies` podmienia odpowiedź bazy na dane RPC lub odczyt tabeli. Rejestrujemy każdy zapis z parametrami.
function setup(action, { replies = {}, canEdit = true, access, screen = { allowed: true, refusal: null }, revalidate } = {}) {
  const writes = [], revalidated = [];
  const answers = { list_competency_test_access: json(200, action.list), read_competency_test_response: json(200, answer),
    exercise_definition_entries: json(200, [{ id: definitionId, definition }]), [action.write]: json(200, action.reply), ...replies };
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    // Klient ponawia tylko nieudane odczyty GET (z kilkusekundowym odstępem); tu wyłączone, żeby test nie czekał.
    db: { retry: !Object.hasOwn(replies, 'exercise_definition_entries') },
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const target = new URL(String(input)).pathname.replace(/^\/rest\/v1\/(rpc\/)?/, '');
      if (!/^(list_|read_|exercise_)/.test(target)) writes.push({ name: target, args: JSON.parse(init.body) });
      assert.ok(Object.hasOwn(answers, target), 'unexpected request ' + target);
      return answers[target]();
    } },
  });
  const loaded = load(DIR + 'competency-actions.ts', {
    'next/cache': { revalidatePath: path => { revalidated.push(path); revalidate?.(); } },
    [lib + 'behavior-context']: { loadBehaviorContext: access ?? (async () => ({ client, canEdit })) },
    [lib + 'action-access']: actionAccess,
    [lib + 'exercise-context']: { exerciseUuid },
    [lib + 'competency-staff']: staff, [lib + 'competency-test']: competencyTest, [lib + 'competency-staff-response']: staffResponse,
    [lib + 'candidate-report-competency']: { competencyScreensMode: () => 'preview', competencyScreenAccess: async () => screen },
  });
  return { loaded, answers, writes, revalidated };
}
async function run(action, { state = {}, data, ...options } = {}) {
  const env = setup(action, options), log = console.error;
  console.error = () => {}; // accessForSave zapisuje błąd odczytu w dzienniku
  try { return { ...env, result: await action.call(env.loaded, state, data) }; } finally { console.error = log; }
}
// Dokładny wynik: bez surowego błędu, bez `confirmed` (formularz zachowuje klucz) i najwyżej jeden zapis.
function expectError({ result, writes, revalidated }, expected, sent) {
  assert.deepEqual(result, expected);
  assert.deepEqual(writes.map(write => write.name), sent);
  assert.deepEqual(revalidated, []);
}
const prior = { unknown: true };

for (const action of actions) {
  const { name, write, unknown, done } = action;
  for (const [reply, response] of Object.entries(unanswered)) test(`${name}: ${reply} to wynik nieznany, zapis wysłany raz`, async () => {
    for (const state of [{}, prior])
      expectError(await run(action, { state, replies: { [write]: response } }), { error: unknown, unknown: true }, [write]);
  });
  for (const [code, text] of Object.entries(refusals)) test(`${name}: odmowa ${code} bez zmian, a po wyniku nieznanym go nie kasuje`, async () => {
    const replies = { [write]: rejected(code) };
    expectError(await run(action, { replies }), { error: text }, [write]);
    expectError(await run(action, { replies, state: prior }),
      { error: action.review && code === 'PT409' ? REVIEW_CHANGED : text + STILL, unknown: true }, [write]);
  });
  test(`${name}: sukces, także po wyniku nieznanym, zapisuje raz i kończy stan nieznany`, async () => {
    for (const state of [{}, prior]) {
      const { result, writes, revalidated } = await run(action, { state });
      // SC-014ai: przy linku stoi termin; przy wydaniu dokładnie ten, który zapisała baza.
      const startBy = writes[0].args.start_by ?? grant.startBy;
      assert.deepEqual(result, done.link ? { ...done, linkNote: staff.competencyLinkNote({ startBy, deadlineAt: null }) } : done);
      assert.deepEqual(writes.map(item => item.name), [write]);
      assert.deepEqual(revalidated, [PATH]);
    }
  });

  const momentary = [
    ['sprawdzenie dostępu', { access: async () => { throw new Error(RAW); } }, action.review ? ACCESS_FAILED : READ_FAILED],
    ['sprawdzenie pakietu', { screen: { allowed: false, refusal: PACKAGE_CHECK, checkFailed: true } }, PACKAGE_CHECK],
  ];
  const failing = { ...unanswered, 'przekroczony czas (57014)': rejected('57014', 500) };
  const reads = action.review ? [['read_competency_test_response', REVIEW_FAILED], ['exercise_definition_entries', REVIEW_FAILED]]
    : [['list_competency_test_access', READ_FAILED],
      ...(action === issue ? [['exercise_definition_entries', 'Nie wydano dostępu z powodu chwilowego błędu. Spróbuj ponownie.']] : [])];
  for (const [read, text] of reads) for (const [cause, response] of Object.entries(failing))
    momentary.push([`${read}, ${cause}`, { replies: { [read]: response } }, text]);
  if (!action.review) momentary.push(['niezgodne dane list_competency_test_access', { replies: { list_competency_test_access: json(200, {}) } }, READ_FAILED]);
  for (const [cause, options, text] of momentary) test(`${name}: chwilowy błąd (${cause}) bez zapisu; po wyniku nieznanym nadal nieznany`, async () => {
    expectError(await run(action, options), { error: text }, []);
    expectError(await run(action, { ...options, state: prior }), { error: unknown, unknown: true }, []);
  });

  test(`${name}: brak uprawnień i brak pakietu bez zmian, a wynik nieznany zostaje`, async () => {
    const noAccess = action.review ? 'Brak uprawnień do oceny.' : 'Brak uprawnień do zarządzania testem.';
    for (const [options, text] of [[{ canEdit: false }, noAccess], [{ screen: { allowed: false, refusal: PACKAGE } }, PACKAGE]]) {
      expectError(await run(action, options), { error: text }, []);
      expectError(await run(action, { ...options, state: prior }), { error: text + STILL, unknown: true }, []);
    }
  });
}

for (const action of grants) test(`${action.name}: odmowy odczytu list_competency_test_access bez zmian`, async () => {
  for (const [code, text] of Object.entries(refusals)) if (code !== '57014') {
    const replies = { list_competency_test_access: rejected(code) };
    expectError(await run(action, { replies }), { error: text }, []);
    expectError(await run(action, { replies, state: prior }), { error: text + STILL, unknown: true }, []);
  }
});

test('walidacja po wyniku nieznanym nie kasuje go i nic nie wysyła', async () => {
  const hours = form({ requestKey, hours: '0' }), HOURS = 'Termin rozpoczęcia: od 1 do 168 godzin.';
  expectError(await run(issue, { data: hours }), { error: HOURS }, []);
  expectError(await run(issue, { data: hours, state: prior }), { error: HOURS + STILL, unknown: true }, []);
  const QUOTE = 'Ocena wymaga dokładnego cytatu z odpowiedzi kandydata.';
  expectError(await run(review, { data: reviewForm('brak w pracy') }), { error: QUOTE }, []);
  const invalid = await run(review, { data: reviewForm('brak w pracy'), state: prior });
  expectError(invalid, { error: QUOTE + STILL, unknown: true }, []);
  // Stan zwrócony przez walidację, podany dalej, nadal chroni przed „nie zapisano”.
  expectError(await run(review, { state: invalid.result, replies: { read_competency_test_response: throws } }),
    { error: review.unknown, unknown: true }, []);
});

test('wydanie po wyniku nieznanym: dostęp już jest na liście, więc potwierdzamy bez drugiego zapisu', async () => {
  const { result, writes, revalidated } = await run(issue, { state: prior, replies: { list_competency_test_access: json(200, listed(grant)) } });
  assert.deepEqual(result, { confirmed: true, message: 'Ta wersja ma już wydany dostęp. Sekret można zastąpić przez rotację.' });
  assert.deepEqual(writes, []);
  assert.deepEqual(revalidated, [PATH]);
});

test('ocena: wyjątek po udanym zapisie nie pokazuje surowego błędu ani „nie zapisano”', async () => {
  const { result, writes } = await run(review, { revalidate() { throw new Error(RAW); } });
  assert.deepEqual(result, { error: review.unknown, unknown: true });
  assert.equal(writes.length, 1);
});

for (const [index, action] of grants.entries()) test(`formularz, ${action.name}: ponowienie zachowuje klucz żądania aż do potwierdzenia`, async t => {
  const env = setup(action), states = [];
  // Kopia akcji zapisuje stan wysyłany z przeglądarki na serwer: nie może w nim być linku.
  const spied = Object.fromEntries(Object.entries(env.loaded).map(([name, run]) => [name, (...args) => {
    states.push(args.at(-2));
    return run(...args);
  }]));
  let finished;
  const observed = { ...React, useActionState: (reducer, ...options) => React.useActionState((...args) => {
    const completion = reducer(...args);
    finished.resolve(completion);
    return completion;
  }, ...options) };
  const { CompetencyGrantForm } = load(DIR + 'competency-forms.tsx',
    { './competency-actions': spied, [lib + 'competency-access']: staffAccess, react: observed });
  let tree;
  await act(async () => { tree = create(React.createElement(CompetencyGrantForm,
    { route, definitionId, canIssue: true, ...(action === issue ? {} : { grant }) })); });
  t.after(() => act(async () => tree.unmount()));
  const current = () => tree.root.findAllByType('form')[index === 2 ? 1 : 0];
  const key = () => current().findByProps({ name: 'requestKey' }).props.value;
  const alert = () => tree.root.findAllByProps({ role: 'alert' }).map(node => node.props.children);
  async function submit(reply, read = json(200, action.list)) {
    env.answers[action.write] = reply; env.answers.list_competency_test_access = read;
    finished = Promise.withResolvers();
    await act(async () => { React.startTransition(() => current().props.action(form({ requestKey: key(), hours: '24' }))); await finished.promise; });
  }
  const first = key();
  await submit(throws);
  assert.deepEqual(alert(), [action.unknown]);
  assert.equal(key(), first);
  await submit(throws, throws); // chwilowy błąd odczytu: nic nie wysłano, wynik nadal nieznany
  assert.deepEqual(alert(), [action.unknown]);
  await submit(rejected('PT409'));
  assert.deepEqual(alert(), [CHANGED + STILL]);
  assert.equal(key(), first);
  await submit(json(200, action.reply));
  assert.deepEqual(alert(), []);
  assert.notEqual(key(), first, 'potwierdzona operacja pozwala na nową');
  assert.deepEqual(env.writes.map(write => [write.name, write.args.request_key]), Array(3).fill([action.write, first]));
  await submit(json(200, action.reply));
  assert.deepEqual(states, [{}, prior, prior, prior, {}]);
});
