// ROADMAP R0 SC-005ar (issue #1038): po nieznanym wyniku zapisu poprawek albo zatwierdzenia tekstu CV ekran nie mówi, że
// nic nie zapisano, a każda kolejna nieudana próba przypomina o wcześniejszej aż do udanego zapisu. Odmowy przy pierwszej
// próbie zachowują dotychczasowe teksty. Akcje i formularz wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch.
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
import * as cvText from '../lib/cv-text.ts';
import * as writeResult from '../lib/write-result.ts';

const DIR = 'app/dashboard/[companyId]/candidates/[candidateId]/cv/', lib = '../../../../../../lib/';
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const company = id('a'), candidate = id('b'), documentId = id('c'), VERSION = 3;
const PATH = `/dashboard/${company}/candidates/${candidate}/cv`;
const navigation = createRequire(import.meta.url)('next/navigation');
const RAW = 'synthetic raw database message', TEXT = 'Syntetyczne doświadczenie zawodowe.';

const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const FAILED = 'Nie udało się zapisać CV. Sprawdź, czy moduł CV jest już uruchomiony. Dane pozostały w formularzu.';
const BAD_TEXT = 'Wpisz tekst CV (do 100 000 znaków, bez danych binarnych).';
const NOT_CONFIRMED = 'Najpierw sprawdź tekst i potwierdź usunięcie danych identyfikujących.';
const READ_FAILED = 'Nie zatwierdzono dokumentu z powodu chwilowego błędu. Spróbuj ponownie.';
const NOT_FOUND = 'Nie znaleziono dokumentu.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });

const commands = {
  editCv: {
    form: { redacted_text: TEXT }, saved: json(200, [{ id: documentId }]), conflictReply: json(200, []),
    write: [`PATCH /rest/v1/candidate_documents?company_id=eq.${company}&candidate_id=eq.${candidate}&id=eq.${documentId}&version=eq.${VERSION}&select=id`, { redacted_text: TEXT }],
    unknown: 'Nie wiemy, czy poprawki zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie CV tego kandydata, czy ten dokument ma wyższy numer wersji i Twoje poprawki w tekście.',
    conflict: 'Dokument zmienił się w innym oknie. Skopiuj swoje poprawki, odśwież stronę i porównaj wersje.',
    conflictAfter: 'Ta próba nic nie zapisała: dokument ma już nowszą wersję, być może z Twojej wcześniejszej próby. Skopiuj swoje poprawki, odśwież stronę i porównaj je z zapisanym tekstem.',
  },
  reviewCv: {
    form: { confirmed: 'on' }, saved: json(200, true), conflictReply: json(200, false),
    write: ['POST /rest/v1/rpc/review_candidate_document', { document_id: documentId, expected_version: VERSION }],
    unknown: 'Nie wiemy, czy tekst został zatwierdzony. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie CV tego kandydata, czy ten dokument ma oznaczenie „Sprawdzone przez rekrutera”.',
    conflict: 'Dokument zmienił się. Odśwież stronę i sprawdź najnowszą wersję przed zatwierdzeniem.',
    conflictAfter: 'Ta próba nic nie zatwierdziła: dokument ma już nowszą wersję, być może po Twojej wcześniejszej próbie. Odśwież stronę i sprawdź, czy dokument ma oznaczenie „Sprawdzone przez rekrutera”. Jeśli nie, przeczytaj najnowszy tekst przed zatwierdzeniem.',
  },
};
const later = (command, text) => `${text} Wcześniejsza próba mogła się jednak udać. ${command.unknown}`;

const unknownReplies = {
  'zerwane połączenie': throws,
  '503 bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  'pusty kod': rejected('', 400),
  '08006': rejected('08006', 503),
  '40003': rejected('40003', 500),
  XX000: rejected('XX000', 500),
  PGRST003: rejected('PGRST003', 504),
};
// PT404 i PT409 zgłasza strażnik usuwania danych, 42501 polityka tabeli i sama funkcja zatwierdzająca.
const refusals = [['42501', 403], ['23514', 400], ['22P02', 400], ['55P03', 500], ['P0001', 400], ['57014', 500], ['42P01', 404], ['PGRST205', 404],
  ['PGRST204', 400], ['PGRST202', 404], ['PT404', 404], ['PT409', 409], ['40001', 500], ['40P01', 500]];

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
const realAccess = load('lib/action-access.ts', { 'next/navigation': navigation });

function formOf(values) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

// `reply` to odpowiedź na zapis, `read` na odczyt dokumentu przed zatwierdzeniem. Każdy zapis jest rejestrowany z treścią.
async function run(name, { state = {}, reply = commands[name].saved, read = json(200, [{ id: documentId }]), access, canEdit = true, form = commands[name].form } = {}) {
  const sent = [], revalidated = [], log = console.error;
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input)), method = init?.method ?? 'GET';
      if (method === 'GET') return read();
      sent.push([`${method} ${url.pathname}${decodeURIComponent(url.search)}`, JSON.parse(init.body)]);
      return reply();
    } },
  });
  const actions = load(DIR + 'actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    [lib + 'action-access']: realAccess,
    [lib + 'company-access']: { companyAccess: access ?? (async () => ({ client, canEdit })) },
    [lib + 'cv-text']: cvText,
    [lib + 'write-result']: writeResult,
  });
  console.error = () => {};
  try { return { result: await actions[name](company, candidate, documentId, VERSION, state, formOf(form)), sent, revalidated }; }
  finally { console.error = log; }
}
// Dokładny tekst, więc bez surowego komunikatu bazy i bez tekstu CV.
function expectError({ result, sent, revalidated }, error, writes, unknown = false) {
  assert.deepEqual(result, unknown ? { error, unknown: true } : { error });
  assert.deepEqual(sent, writes);
  assert.deepEqual(revalidated, []);
}

for (const [name, command] of Object.entries(commands)) {
  const fresh = [{}, { error: FAILED }, { saved: true }];
  const remembered = [{ error: command.unknown, unknown: true }, { error: later(command, BAD_TEXT), unknown: true }, { error: command.conflictAfter, unknown: true }];

  for (const [label, reply] of Object.entries({ ...unknownReplies, ...(name === 'reviewCv' && { '200 bez odpowiedzi funkcji': json(200, null) }) })) {
    test(`${name}: ${label} to wynik nieznany z radą, co sprawdzić, zapis wysłany raz`, async () => {
      for (const state of [...fresh, ...remembered]) expectError(await run(name, { state, reply }), command.unknown, [command.write], true);
    });
  }

  for (const [code, status] of refusals) {
    test(`${name}: odmowa ${code} przy pierwszej próbie ma dotychczasowy tekst`, async () => {
      for (const state of fresh) expectError(await run(name, { state, reply: rejected(code, status) }), FAILED, [command.write]);
    });
    test(`${name}: odmowa ${code} po wyniku nieznanym mówi o wcześniejszej próbie`, async () => {
      for (const state of remembered) expectError(await run(name, { state, reply: rejected(code, status) }), later(command, RETRY_REFUSED), [command.write], true);
    });
  }

  test(`${name}: nowsza wersja przy pierwszej próbie ma dotychczasowy tekst`, async () => {
    for (const state of fresh) expectError(await run(name, { state, reply: command.conflictReply }), command.conflict, [command.write]);
  });
  test(`${name}: nowsza wersja po wyniku nieznanym to być może skutek wcześniejszej próby, a nie inne okno`, async () => {
    for (const state of remembered) expectError(await run(name, { state, reply: command.conflictReply }), command.conflictAfter, [command.write], true);
  });

  // Wyjścia przed zapisem: tekst pierwszej próby bez zmian i tekst po wyniku nieznanym.
  for (const [label, options, today, after] of [
    ['błąd sprawdzenia dostępu', { access: async () => { throw new Error(RAW); } }, ACCESS_FAILED, command.unknown],
    ['tylko odczyt', { canEdit: false }, READ_ONLY, READ_ONLY],
    ...(name === 'editCv' ? [['pusty tekst', { form: { redacted_text: ' ' } }, BAD_TEXT, later(command, BAD_TEXT)]] : [
      ['brak potwierdzenia', { form: {} }, NOT_CONFIRMED, later(command, NOT_CONFIRMED)],
      ['błąd odczytu dokumentu', { read: rejected('57014', 500) }, READ_FAILED, command.unknown],
      ['brak dokumentu', { read: json(200, []) }, NOT_FOUND, later(command, NOT_FOUND)],
      ['zły identyfikator', { read: rejected('22P02', 400) }, NOT_FOUND, later(command, NOT_FOUND)],
    ]),
  ]) {
    test(`${name}: ${label}, pierwsza próba: dotychczasowy tekst, bez zapisu`, async () => {
      for (const state of fresh) expectError(await run(name, { ...options, state }), today, []);
    });
    test(`${name}: ${label} po wyniku nieznanym nie kasuje pamięci, bez zapisu`, async () => {
      for (const state of remembered) expectError(await run(name, { ...options, state }), after, [], true);
    });
  }

  test(`${name}: sukces, także po wyniku nieznanym: jeden zapis i czysty stan`, async () => {
    for (const state of [...fresh, ...remembered])
      assert.deepEqual(await run(name, { state }), { result: { saved: true }, sent: [command.write], revalidated: [PATH] });
  });

  test(`${name}: wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
      for (const state of [{}, remembered[0]])
        await assert.rejects(run(name, { state, access: async () => go() }), error => digest.test(error.digest));
  });
}

// Prawdziwy formularz z podstawionym stanem. `submit` to funkcje, które formularz podaje Reactowi (poprawki, zatwierdzenie).
function mount({ save = {}, states = [{}, {}], typed = TEXT } = {}) {
  const submit = [], bound = [];
  const action = name => async (...args) => { bound.push([name, ...args.slice(0, 4)]); return save[name](args[4], args[5]); };
  const { RedactionForm } = load(DIR + 'forms.tsx', {
    react: { ...React, useState: () => [typed, () => {}], useActionState: reducer => { submit.push(reducer); return [states[submit.length - 1], () => {}, false]; } },
    'next/navigation': navigation,
    '../../../../../components/submit-button': { SubmitButton: ({ children }) => React.createElement('button', null, children) },
    './actions': { addCv: action('addCv'), editCv: action('editCv'), reviewCv: action('reviewCv') },
    [lib + 'write-result']: writeResult,
  });
  const html = renderToStaticMarkup(React.createElement(RedactionForm, { document: {
    id: documentId, company_id: company, candidate_id: candidate, version: VERSION, status: 'draft', redacted_text: TEXT } }));
  return { submit, bound, html };
}

for (const [index, name] of ['editCv', 'reviewCv'].entries()) {
  const command = commands[name];
  test(`formularz ${name}: pamięta wynik nieznany przez kolejne nieudane próby aż do udanego zapisu`, async () => {
    const steps = [{ reply: throws }, { canEdit: false }, { form: {} }, { reply: rejected('57014', 500) }, { reply: command.conflictReply }, {}, { reply: command.conflictReply }];
    let step = 0, state = {};
    const { submit, bound } = mount({ save: { [name]: async (previous, form) => (await run(name, { ...steps[step++], state: previous, ...(steps[step - 1].form && { form: Object.fromEntries(form) }) })).result } });
    const errors = [];
    for (const { form = command.form } of steps) errors.push((state = await submit[index](state, formOf(form))).error);
    assert.deepEqual(errors, [command.unknown, READ_ONLY, later(command, name === 'editCv' ? BAD_TEXT : NOT_CONFIRMED), later(command, RETRY_REFUSED),
      command.conflictAfter, undefined, command.conflict]);
    assert.deepEqual(bound, steps.map(() => [name, company, candidate, documentId, VERSION]));
  });

  test(`formularz ${name}: brak odpowiedzi serwera to wynik nieznany, bez ponawiania i bez ekranu błędu`, async () => {
    let calls = 0;
    const { submit } = mount({ save: { [name]: async () => { calls++; throw new TypeError(RAW); } } });
    assert.deepEqual(await submit[index]({}, formOf(command.form)), { error: command.unknown, unknown: true });
    assert.equal(calls, 1);
  });

  test(`formularz ${name}: przepuszcza przekierowanie do logowania i „nie znaleziono”`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]]) {
      const { submit } = mount({ save: { [name]: async () => go() } });
      await assert.rejects(submit[index]({}, formOf(command.form)), error => digest.test(error.digest));
    }
  });
}

test('formularz: ostrzeżenie o nieznanym zatwierdzeniu nie znika, gdy użytkownik zacznie poprawiać tekst', () => {
  const lost = { error: commands.reviewCv.unknown, unknown: true };
  for (const typed of [TEXT, `${TEXT} Poprawka.`]) assert.equal(mount({ states: [{}, lost], typed }).html.split(lost.error).length, 2, typed);
  const refusedHtml = mount({ states: [{}, { error: FAILED }], typed: `${TEXT} Poprawka.` }).html;
  assert.ok(!refusedHtml.includes(FAILED) && refusedHtml.includes('Przed zatwierdzeniem zapisz poprawki.'), 'zwykła odmowa bez zmian');
});

test('strona pokazuje to, co każą sprawdzić komunikaty', () => {
  const page = readFileSync(new URL('../' + DIR + 'page.tsx', import.meta.url), 'utf8');
  assert.match(page, /d\.status==='reviewed'\?'Sprawdzone przez rekrutera'/);
  assert.match(page, /Wersja \{d\.version\}/);
  // Klucz zależy tylko od dokumentu i jego wersji: nieudana próba nie kasuje pamięci ani wpisanego tekstu.
  assert.match(page, /<RedactionForm key=\{`\$\{d\.id\}:\$\{d\.version\}`\}/);
});
