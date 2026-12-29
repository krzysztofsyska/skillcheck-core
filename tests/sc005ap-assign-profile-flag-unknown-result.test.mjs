// ROADMAP R0 SC-005ap (issue #1015): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu przypisanie kandydata, profil
// firmy i oznaczenie wymagania mogły się zapisać, więc nie wolno pisać, że się nie udało. Odmowy przy pierwszej próbie zachowują
// dotychczasowe teksty, a stan niesie `unknown` przez każdy nieudany wynik aż do udanego zapisu. Akcje wykonywane naprawdę;
// prawdziwy klient Supabase z atrapą fetch. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as candidateFields from '../lib/candidate-fields.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as writeResult from '../lib/write-result.ts';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const company = id('a'), candidate = id('b'), recruitment = id('c'), position = id('d');
const OLD = '2026-12-28T10:00:00.123456+00:00', NEW = '2026-12-28T10:05:00.654321+00:00';
const RAW = 'synthetic raw database message';
const DIR = 'app/dashboard/[companyId]/';
const navigation = createRequire(import.meta.url)('next/navigation');

const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const REFUSED_RETRY = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const ALREADY = 'Kandydat jest już przypisany do tej rekrutacji.';
const NOT_CHOSEN = 'Wybierz kandydata i rekrutację swojej firmy.';
const PAUSED = 'Rekrutacja jest wstrzymana lub zamknięta.';
const CHANGED = 'Treść wymagania zmieniła się. Odśwież stronę i oznacz je ponownie.';
const NOT_ASSIGNED = 'Kandydat nie został przypisany.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const throws = async () => { throw new TypeError(RAW); };
const rejected = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });

const unknownReplies = {
  'zerwane połączenie': throws,
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503, headers: { 'content-type': 'text/html' } }),
  '400 z pustym kodem': rejected('', 400),
  'kod spoza klas odrzucenia (08006)': rejected('08006', 503),
  'nieznane zakończenie transakcji (40003)': rejected('40003', 500),
};

// Każdy zapis: treść „gdzie sprawdzić”, odmowy bazy z tekstem pierwszej próby i (gdy jest inny niż ogólny) tekstem po wyniku nieznanym.
const commands = {
  assignCandidate: {
    file: 'candidates/actions.ts', up: '../../../../', write: 'POST applications', saved: async () => new Response(null, { status: 201 }),
    act: (a, state, values) => a.assignCandidate(company, candidate, state, form({ recruitment_id: recruitment, ...values })),
    what: 'Nie wiemy, czy kandydat został przypisany do rekrutacji.',
    check: 'Zanim spróbujesz ponownie, odśwież stronę i sprawdź w sekcji „Rekrutacje kandydata”, do których rekrutacji kandydat jest już przypisany.',
    failed: 'Nie udało się przypisać kandydata.',
    // PT404 i PT409 zgłaszają strażnicy usuwania danych, 42501 strażnicy pól i RLS.
    codes: [['42501', 403], ['23503', 409], ['PT404', 404], ['PT409', 409], ['57014', 500], ['40001', 500], ['40P01', 500]],
    body: { company_id: company, candidate_id: candidate, recruitment_id: recruitment },
    paths: [`/dashboard/${company}/candidates/${candidate}`, `/dashboard/${company}/recruitments/${recruitment}`],
  },
  saveProfile: {
    file: 'actions.ts', up: '../../../', write: 'PATCH company_profiles', saved: json(200, { updated_at: NEW }), extra: { updatedAt: NEW },
    act: (a, state, values) => a.saveProfile(company, OLD, state, form({ industry: 'IT', description: 'Opis', work_environment: 'Biuro', company_values: 'Jakość', ...values })),
    what: 'Nie wiemy, czy profil firmy został zapisany. Dane pozostały w formularzu.',
    check: 'Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Profil firmy, czy zmiany są zapisane.',
    failed: 'Nie udało się zapisać profilu.',
    codes: [['42501', 403], ['23514', 400], ['PGRST116', 406], ['PGRST204', 400], ['57014', 500], ['40001', 500], ['40P01', 500]],
    body: { industry: 'IT', description: 'Opis', work_environment: 'Biuro', company_values: ['Jakość'] },
    paths: [`/dashboard/${company}`],
    empty: true,
  },
  setRequirementFlag: {
    file: 'actions.ts', up: '../../../', write: 'POST rpc/set_position_requirement_flag', saved: json(200, 'required'),
    act: (a, state, values) => a.setRequirementFlag(company, position, state, form({ criterionId: 'task:1', expectedText: 'Analiza', flag: 'required', ...values })),
    what: 'Nie wiemy, czy oznaczenie zostało zapisane.',
    check: 'Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego stanowiska, w kolumnie „Teraz” przy tym wymaganiu, czy oznaczenie jest zapisane.',
    failed: 'Nie udało się zapisać oznaczenia.',
    codes: [['22023', 400], ['23514', 400], ['PGRST202', 404], ['42883', 404], ['57014', 500], ['40001', 500], ['40P01', 500]],
    body: { target_company: company, target_position: position, target_criterion: 'task:1', expected_text: 'Analiza', next_flag: 'required' },
    paths: [`/dashboard/${company}/positions/${position}`],
    empty: true,
  },
};
const unknownOf = c => `${c.what} ${c.check}`;
const beforeOf = c => ({ error: unknownOf(c), unknown: true });
const later = (c, text) => `${text} Wcześniejsza próba mogła się jednak udać. ${c.check}`;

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

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

// `write` i `reads` podmieniają odpowiedź bazy; `access` zastępuje sprawdzenie dostępu. Rejestrujemy każdy zapis.
async function run(c, { state = {}, write = c.saved, reads = {}, access, canEdit = true, values = {} } = {}) {
  const writes = [], bodies = [], revalidated = [];
  const rows = { candidates: [{ id: candidate }], recruitments: [{ id: recruitment, status: 'open', position_id: position }], positions: [{ status: 'active' }], company_profiles: [] };
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const target = new URL(String(input)).pathname.replace('/rest/v1/', ''), method = init?.method ?? 'GET';
      if (method === 'GET') return (reads[target] ?? json(200, rows[target]))();
      writes.push(`${method} ${target}`);
      bodies.push(JSON.parse(init.body));
      return write();
    } },
  });
  const lib = c.up + 'lib/';
  const actions = load(DIR + c.file, {
    'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation,
    [lib + 'action-access']: realAccess,
    [lib + 'company-access']: { companyAccess: access ?? (async () => ({ client, canEdit })) },
    [lib + 'candidate-fields']: candidateFields, [lib + 'position-fields']: positionFields,
    [lib + 'requirement-flags']: requirementFlags, [lib + 'screening-closed']: screeningClosed, [lib + 'write-result']: writeResult,
  });
  return { result: await c.act(actions, state, values), writes, bodies, revalidated };
}

function expectError({ result, writes, revalidated }, error, sent, unknown = false) {
  assert.deepEqual(result, unknown ? { error, unknown: true } : { error }); // dokładny tekst, więc bez surowego komunikatu bazy
  assert.deepEqual(writes, sent);
  assert.deepEqual(revalidated, []);
}

// Wyjścia przed zapisem i odmowy z własnym tekstem: [nazwa, opcje, tekst pierwszej próby, tekst po wyniku nieznanym, czy był zapis].
const accessFails = { access: async () => { throw new Error(RAW); } };
const assignment = commands.assignCandidate, profile = commands.saveProfile, flag = commands.setRequirementFlag;
const TEMPORARY = 'Nie przypisano kandydata z powodu chwilowego błędu. Spróbuj ponownie.';
const ARCHIVED = screeningClosed.closedProcessReason({ application: { status: 'new' }, recruitment: { status: 'open' }, position: { status: 'archived' } });
const exits = {
  assignCandidate: [
    ['już przypisany', { write: rejected('23505', 409) }, ALREADY, ALREADY, true],
    ['błąd odczytu kandydata', { reads: { candidates: rejected('57014', 500) } }, TEMPORARY, unknownOf(assignment)],
    ['błąd odczytu rekrutacji', { reads: { recruitments: rejected('57014', 500) } }, TEMPORARY, unknownOf(assignment)],
    ['brak kandydata', { reads: { candidates: json(200, []) } }, NOT_CHOSEN, NOT_CHOSEN],
    ['brak rekrutacji', { reads: { recruitments: json(200, []) } }, NOT_CHOSEN, later(assignment, NOT_CHOSEN)],
    ['nic nie wybrano', { reads: { recruitments: rejected('22P02', 400) } }, NOT_CHOSEN, later(assignment, NOT_CHOSEN)],
    ['rekrutacja wstrzymana', { reads: { recruitments: json(200, [{ id: recruitment, status: 'paused', position_id: position }]) } },
      `${PAUSED} ${NOT_ASSIGNED}`, later(assignment, `${PAUSED} ${REFUSED_RETRY}`)],
    ['błąd odczytu stanowiska', { reads: { positions: rejected('57014', 500) } },
      `Nie udało się wczytać stanowiska. ${NOT_ASSIGNED}`, later(assignment, `Nie udało się wczytać stanowiska. ${REFUSED_RETRY}`)],
    ['stanowisko w archiwum', { reads: { positions: json(200, [{ status: 'archived' }]) } },
      `${ARCHIVED} ${NOT_ASSIGNED}`, later(assignment, `${ARCHIVED} ${REFUSED_RETRY}`)],
  ],
  saveProfile: [
    ['za długa branża', { values: { industry: 'x'.repeat(201) } }, 'Skróć opis lub listę wartości firmy.', later(profile, 'Skróć opis lub listę wartości firmy.')],
  ],
  setRequirementFlag: [
    ['zmieniona treść', { write: rejected('PT409', 409) }, CHANGED, later(flag, CHANGED), true],
    ['odmowa dostępu z bazy', { write: rejected('42501', 403) }, READ_ONLY, READ_ONLY, true],
    ['nieznane wymaganie', { values: { criterionId: 'x' } }, 'Nie rozpoznano wymagania. Odśwież stronę.', later(flag, 'Nie rozpoznano wymagania. Odśwież stronę.')],
    ['nieznane oznaczenie', { values: { flag: 'x' } }, 'Wybierz: konieczne, dodatkowe albo nieoznaczone.', later(flag, 'Wybierz: konieczne, dodatkowe albo nieoznaczone.')],
  ],
};

for (const [name, c] of Object.entries(commands)) {
  const replies = { ...unknownReplies, ...(c.empty && { '200 z null zamiast wyniku': json(200, null), '204 bez treści': async () => new Response(null, { status: 204 }) }) };
  for (const [reply, write] of Object.entries(replies)) {
    test(`${name}, ${reply}: wynik nieznany, zapis wysłany raz`, async () => {
      expectError(await run(c, { write }), unknownOf(c), [c.write], true);
    });
    test(`${name}, ${reply} po wyniku nieznanym: nadal wynik nieznany, zapis wysłany raz`, async () => {
      expectError(await run(c, { write, state: beforeOf(c) }), unknownOf(c), [c.write], true);
    });
  }

  for (const [label, options, today, after, sent] of [
    ...c.codes.map(([code, status]) => [`odmowa ${code}`, { write: rejected(code, status) }, c.failed, later(c, REFUSED_RETRY), true]),
    ...exits[name],
    ['tylko odczyt', { canEdit: false }, READ_ONLY, READ_ONLY],
    ['błąd sprawdzenia dostępu', accessFails, ACCESS_FAILED, unknownOf(c)],
  ]) {
    const writes = sent ? [c.write] : [];
    test(`${name}, ${label}, pierwsza próba: dotychczasowy tekst`, async t => {
      t.mock.method(console, 'error', () => {});
      for (const state of [{}, { error: today }, { saved: true }]) expectError(await run(c, { ...options, state }), today, writes);
    });
    test(`${name}, ${label} po wyniku nieznanym: pamięć zostaje`, async t => {
      t.mock.method(console, 'error', () => {});
      expectError(await run(c, { ...options, state: beforeOf(c) }), after, writes, true);
    });
  }

  test(`${name}: wygasła sesja i brak dostępu do firmy idą dalej jako wyjątki Next.js`, async () => {
    for (const [go, digest] of [[() => navigation.redirect('/login'), /^NEXT_REDIRECT/], [() => navigation.notFound(), /;404$/]])
      for (const state of [{}, beforeOf(c)])
        await assert.rejects(run(c, { state, access: async () => go() }), error => digest.test(error.digest));
  });

  test(`${name}: sukces, także po wyniku nieznanym: jeden zapis i czysty stan`, async () => {
    for (const state of [{}, beforeOf(c)])
      assert.deepEqual(await run(c, { state }), { result: { saved: true, ...c.extra }, writes: [c.write], bodies: [c.body], revalidated: c.paths });
  });
}

// Formularz renderowany naprawdę; przechwytujemy tylko funkcję i stan, które podaje do useActionState.
function capture(file, name, actionsPath, props) {
  let reducer, steps = [];
  const act = async (...args) => (await run(commands[name], { ...steps.shift(), state: args.at(-2) })).result;
  const none = () => assert.fail('inna akcja');
  const module = load(DIR + file, {
    react: { ...React, useActionState: (action, initial) => { reducer = action; assert.deepEqual(initial, {}); return [initial, () => {}, false]; } },
    [actionsPath]: { addCandidate: none, savePosition: none, createRecruitment: none, [name]: act },
    '../../../components/submit-button': { SubmitButton: () => null }, '../../components/submit-button': { SubmitButton: () => null },
    '../../../lib/position-fields': positionFields, '../../../lib/write-result': writeResult, '../../../../lib/write-result': writeResult, '../../../../../lib/requirement-flags': requirementFlags,
  });
  const component = { assignCandidate: 'AssignmentForm', saveProfile: 'ProfileForm', setRequirementFlag: 'RequirementMarks' }[name];
  const html = renderToStaticMarkup(React.createElement(module[component], props));
  return { html, submit: async (list) => { steps = list; const states = []; let state = {}; while (steps.length) states.push(state = await reducer(state, form({}))); return states; } };
}
const forms = {
  assignCandidate: ['candidates/forms.tsx', './actions', { companyId: company, candidateId: candidate, recruitments: [{ id: recruitment, name: 'Nabór' }] }],
  saveProfile: ['forms.tsx', './actions', { companyId: company, profile: { industry: null, description: null, work_environment: null, company_values: [], updated_at: OLD } }],
  setRequirementFlag: ['positions/[positionId]/requirement-marks.tsx', '../../actions', { companyId: company, positionId: position, marks: {}, canEdit: true,
    requirements: [{ id: 'task:1', kind: 'task', text: 'Analiza', order: 0 }] }],
};
for (const [name, [file, actionsPath, props]] of Object.entries(forms)) {
  test(`${name}: formularz oddaje akcji poprzedni stan aż do udanego zapisu`, async () => {
    const c = commands[name], refusal = { write: rejected('57014', 500) };
    const states = await capture(file, name, actionsPath, props).submit([{ write: throws }, { canEdit: false }, refusal, {}, refusal]);
    assert.deepEqual(states, [beforeOf(c), { error: READ_ONLY, unknown: true }, { error: later(c, REFUSED_RETRY), unknown: true },
      { saved: true, ...c.extra }, { error: c.failed }]);
  });
}

test('po nieznanym wyniku „już przypisany” zostaje, a odmowa dla innej rekrutacji dalej przypomina o tamtej próbie', async () => {
  const [file, actionsPath, props] = forms.assignCandidate;
  const states = await capture(file, 'assignCandidate', actionsPath, props).submit([{ write: throws }, { write: rejected('23505', 409) }, { write: rejected('PT409', 409) }]);
  assert.deepEqual(states, [beforeOf(assignment), { error: ALREADY, unknown: true }, { error: later(assignment, REFUSED_RETRY), unknown: true }]);
});

test('ekrany pokazują to, co każe sprawdzić komunikat', () => {
  const page = file => readFileSync(new URL('../' + DIR + file, import.meta.url), 'utf8');
  assert.match(page('candidates/[candidateId]/page.tsx'), /<h2>Rekrutacje kandydata<\/h2>\{applications\.length \? <ul>\{applications\.map/);
  assert.match(page('page.tsx'), /<h2>Profil firmy<\/h2>\s*\{canEdit \? <ProfileForm companyId=\{companyId\} profile=\{profile\.data\}\/>/);
  const [file, actionsPath, props] = forms.setRequirementFlag;
  const { html } = capture(file, 'setRequirementFlag', actionsPath, { ...props, marks: { 'task:1': 'required' } });
  assert.match(html, /<th scope="col">Teraz<\/th>/);
  assert.match(html, /<td><strong>Konieczne<\/strong><\/td>/);
});
