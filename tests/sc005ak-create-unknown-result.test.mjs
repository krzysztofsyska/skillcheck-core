// ROADMAP SC-005ak (issue #952): po zerwanym połączeniu albo odpowiedzi 5xx zwykły insert mógł już wpisać wiersz,
// więc bez kodu odmowy nie wolno pisać „nie udało się zapisać”. Akcje (addCandidate, addCv, savePosition,
// createRecruitment) wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch: odczyty dostają poprawne dane,
// zmienia się tylko odpowiedź zapisu. Zapis idzie dokładnie raz. Dane syntetyczne.
// SC-005al (issue #965): gdy po nieznanym wyniku ponowienie nie może na chwilę czegoś odczytać przed zapisem, akcja
// dalej mówi, że wyniku nie znamy (zamiast „nie zapisano”), i niczego nie wysyła.
// SC-005an (issue #986): stan formularza pamięta nieznany wynik do udanego zapisu, więc odmowa ponowienia i komunikat
// o błędnych danych też mówią, że wcześniejsza próba mogła się udać.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as candidateFields from '../lib/candidate-fields.ts';
import * as cvText from '../lib/cv-text.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as screeningClosed from '../lib/screening-closed.ts';
import * as writeResult from '../lib/write-result.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const company = uuid(1), candidate = uuid(2), position = uuid(3), created = uuid(9);
const RAW = 'synthetic raw database message';
const VERSION = '2026-12-28T10:00:00.123456+00:00';
const SIGNAL = new Error('NEXT_REDIRECT (test)');

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const saved = () => json(201, { id: created, updated_at: VERSION })();

const formOf = values => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

const positionForm = {
  title: 'Analityk', description: 'Raporty', tasks: 'Analiza', kpis: 'Terminowość', autonomy_level: '3', required_competencies: 'SQL',
  ...Object.fromEntries(positionFields.behaviorAreas.map(([key]) => [key, 'Standardowy'])),
};

const UNKNOWN_CANDIDATE = 'Nie wiemy, czy kandydat został zapisany. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie Kandydaci, czy kandydat jest już na liście.';
const UNKNOWN_CV = 'Nie wiemy, czy CV zostało zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie CV tego kandydata, czy nowe CV jest na liście dokumentów.';
const UNKNOWN_POSITION = 'Nie wiemy, czy stanowisko zostało zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Stanowiska, czy stanowisko jest już na liście.';
const UNKNOWN_POSITION_EDIT = 'Nie wiemy, czy zmiany stanowiska zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego stanowiska, czy zmiany są zapisane.';
const UNKNOWN_RECRUITMENT = 'Nie wiemy, czy rekrutacja została utworzona. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Rekrutacje, czy rekrutacja jest już na liście.';
const FAILED_CANDIDATE = 'Nie udało się zapisać kandydata. Dane pozostały w formularzu.';
const FAILED_CV = 'Nie udało się zapisać CV. Sprawdź, czy moduł CV jest już uruchomiony. Dane pozostały w formularzu.';
const FAILED_POSITION = 'Nie udało się zapisać stanowiska. Twoje odpowiedzi pozostały w formularzu.';
const FAILED_RECRUITMENT = 'Nie udało się utworzyć rekrutacji.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const CV_CANDIDATE_FAILED = 'Nie zapisano CV z powodu chwilowego błędu. Spróbuj ponownie.';
const POSITION_UNAVAILABLE = 'Wybierz dostępne stanowisko swojej firmy.';

// Każda akcja: plik, odczyty przed zapisem, zapis (metoda i ścieżka), teksty i wynik sukcesu.
const commands = {
  addCandidate: {
    file: 'app/dashboard/[companyId]/candidates/actions.ts', up: '../../../../',
    reads: {}, write: 'POST /rest/v1/candidates', singleRow: true,
    act: (a, state, form) => a.addCandidate(company, state, formOf({ first_name: 'Testowy', last_name: 'Kandydat', ...form })),
    invalid: { first_name: '' }, advice: 'Podaj imię i nazwisko (do 100 znaków każde).',
    unknown: UNKNOWN_CANDIDATE, rejected: FAILED_CANDIDATE,
    success: { redirect: `/dashboard/${company}/candidates/${created}?saved=1` },
  },
  addCv: {
    file: 'app/dashboard/[companyId]/candidates/[candidateId]/cv/actions.ts', up: '../../../../../../',
    reads: { '/rest/v1/candidates': { first_name: 'Testowy', last_name: 'Kandydat' } },
    write: 'POST /rest/v1/candidate_documents', singleRow: false,
    act: (a, state, form) => a.addCv(company, candidate, state, formOf({ source_text: 'Syntetyczne doświadczenie zawodowe.', ...form })),
    invalid: { source_text: '' }, advice: 'Wpisz tekst CV (do 100 000 znaków, bez danych binarnych).',
    unknown: UNKNOWN_CV, rejected: FAILED_CV,
    success: { saved: true },
  },
  savePositionNew: {
    file: 'app/dashboard/[companyId]/actions.ts', up: '../../../',
    reads: {}, write: 'POST /rest/v1/positions', singleRow: true,
    act: (a, state, form) => a.savePosition(company, null, state, formOf({ ...positionForm, ...form })),
    invalid: { title: '' }, advice: 'Podaj nazwę stanowiska (do 200 znaków).',
    unknown: UNKNOWN_POSITION, rejected: FAILED_POSITION,
    success: { redirect: `/dashboard/${company}/positions/${created}?saved=1` },
  },
  savePositionEdit: {
    file: 'app/dashboard/[companyId]/actions.ts', up: '../../../',
    // SC-005bd: zapis zaczyna się od odczytu stanowiska i jego aktualnych analiz CV.
    reads: { '/rest/v1/positions': { title: 'Inny tytuł', updated_at: VERSION }, '/rest/v1/screening_analysis_versions': [] },
    write: 'PATCH /rest/v1/positions', singleRow: true,
    act: (a, state, form) => a.savePosition(company, { id: position, updatedAt: VERSION }, state, formOf({ ...positionForm, ...form })),
    invalid: { title: '' }, advice: 'Podaj nazwę stanowiska (do 200 znaków).',
    unknown: UNKNOWN_POSITION_EDIT, rejected: FAILED_POSITION,
    success: { redirect: `/dashboard/${company}/positions/${created}?saved=1&v=${encodeURIComponent(VERSION)}` },
  },
  createRecruitment: {
    file: 'app/dashboard/[companyId]/actions.ts', up: '../../../',
    reads: { '/rest/v1/positions': { id: position, status: 'active' } }, write: 'POST /rest/v1/recruitments', singleRow: true,
    act: (a, state, form) => a.createRecruitment(company, state, formOf({ name: 'Nabór', position_id: position, ...form })),
    invalid: { name: '' }, advice: 'Podaj nazwę rekrutacji (do 200 znaków).',
    unknown: UNKNOWN_RECRUITMENT, rejected: FAILED_RECRUITMENT,
    success: { redirect: `/dashboard/${company}/recruitments/${created}` },
  },
};

// Odpowiedzi zapisu, przy których nie wiadomo, czy baza przyjęła wiersz.
const unknownReplies = {
  'zerwane połączenie': async () => { throw new TypeError(RAW); },
  '503 z JSON': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '500 bez kodu': json(500, { message: RAW }),
  '400 z pustym kodem': json(400, { code: '', message: RAW, details: RAW, hint: null }),
};
// Kody odmowy bazy (albo brak tabeli w schemacie API): dotychczasowy tekst.
const rejections = [['42501', 403], ['23505', 409], ['22P02', 400], ['57014', 500], ['PGRST205', 404], ['PGRST204', 400]];

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const source = readFileSync(absolute, 'utf8');
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

const navigation = redirects => ({
  redirect: url => { redirects.push(url); throw SIGNAL; },
  unstable_rethrow: error => { if (error === SIGNAL) throw error; },
});

// Zapis wykonywany przez prawdziwy klient Supabase; reply to odpowiedź na zapis, odczyty są poprawne,
// chyba że accessFails (odczyt dostępu) albo readReplies (odpowiedź na wskazany odczyt) mówią inaczej.
async function scenario(command, reply, { state = {}, form = {}, canEdit = true, accessFails = false, readReplies = {} } = {}) {
  const writes = [], reads = [], revalidated = [], redirects = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (method !== 'GET') { writes.push(`${method} ${pathname}`); return reply(); }
      reads.push(pathname);
      if (pathname in readReplies) return readReplies[pathname]();
      if (pathname in command.reads) return json(200, command.reads[pathname])();
      throw new Error(`unexpected request ${pathname}`);
    } },
  });
  const up = command.up;
  const actions = load(command.file, {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    'next/navigation': navigation(redirects),
    [up + 'lib/action-access']: load('lib/action-access.ts', { 'next/navigation': navigation(redirects) }),
    [up + 'lib/company-access']: { companyAccess: async () => {
      if (accessFails) throw new Error(RAW);
      return { client, canEdit };
    } },
    [up + 'lib/write-result']: writeResult,
    [up + 'lib/candidate-fields']: candidateFields,
    [up + 'lib/cv-text']: cvText,
    [up + 'lib/position-fields']: positionFields,
    [up + 'lib/requirement-flags']: requirementFlags,
    [up + 'lib/screening-closed']: screeningClosed,
  });
  let result;
  try { result = await command.act(actions, state, form); }
  catch (error) { if (error !== SIGNAL) throw error; result = { redirect: redirects.at(-1) }; }
  return { result, writes, reads, revalidated };
}

for (const [name, command] of Object.entries(commands)) {
  for (const [replyName, reply] of Object.entries(unknownReplies)) {
    test(`${name}: ${replyName} to wynik nieznany, zapis wysłany raz`, async () => {
      const { result, writes, reads, revalidated } = await scenario(command, reply);
      assert.deepEqual(result, { error: command.unknown, unknown: true });
      assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
      assert.deepEqual(writes, [command.write]);
      assert.deepEqual(reads, Object.keys(command.reads));
      assert.deepEqual(revalidated, []);
    });
  }

  if (command.singleRow) {
    test(`${name}: brak błędu i brak danych to wynik nieznany, zapis wysłany raz`, async () => {
      const { result, writes, revalidated } = await scenario(command, json(201, null));
      assert.deepEqual(result, { error: command.unknown, unknown: true });
      assert.deepEqual(writes, [command.write]);
      assert.deepEqual(revalidated, []);
    });
  }

  for (const [code, status] of rejections) {
    test(`${name}: odmowa ${code} zachowuje dotychczasowy tekst, zapis wysłany raz`, async () => {
      const reply = json(status, { code, message: RAW, details: RAW, hint: null });
      const { result, writes, revalidated } = await scenario(command, reply);
      assert.deepEqual(result, { error: command.rejected });
      assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
      assert.deepEqual(writes, [command.write]);
      assert.deepEqual(revalidated, []);
    });
  }

  test(`${name}: sukces zachowuje dotychczasowy wynik, zapis wysłany raz`, async () => {
    const { result, writes, revalidated } = await scenario(command, saved);
    assert.deepEqual(result, command.success);
    assert.deepEqual(writes, [command.write]);
    assert.equal(revalidated.length, 1);
  });
}

// SC-005al: każdy odczyt przed zapisem, który może chwilowo zawieść, i tekst, który daje bez wcześniejszego
// nieznanego wyniku. 500 zamiast 503, bo odczyt z 503 klient Supabase sam ponawia z opóźnieniem.
const brokenRead = json(500, { message: RAW });
const readFailures = [
  ...Object.keys(commands).map(name => [name, 'odczytu dostępu', { accessFails: true }, ACCESS_FAILED]),
  ['addCv', 'odczytu kandydata', { readReplies: { '/rest/v1/candidates': brokenRead } }, CV_CANDIDATE_FAILED],
  ['createRecruitment', 'odczytu stanowiska', { readReplies: { '/rest/v1/positions': brokenRead } }, POSITION_UNAVAILABLE],
];

for (const [name, label, failure, today] of readFailures) {
  const command = commands[name];

  test(`${name}: po nieznanym wyniku błąd ${label} nadal mówi, że wyniku nie znamy, i nic nie wysyła`, async t => {
    t.mock.method(console, 'error', () => {});
    let { result } = await scenario(command, unknownReplies['zerwane połączenie']);
    assert.deepEqual(result, { error: command.unknown, unknown: true });
    for (let retry = 1; retry <= 2; retry++) {
      const next = await scenario(command, saved, { ...failure, state: result });
      assert.deepEqual(next.result, { error: command.unknown, unknown: true }, `ponowienie ${retry}`);
      assert.deepEqual(next.writes, []);
      assert.deepEqual(next.revalidated, []);
      result = next.result;
    }
  });

  test(`${name}: bez wcześniejszego nieznanego wyniku błąd ${label} daje dotychczasowy tekst`, async t => {
    t.mock.method(console, 'error', () => {});
    for (const state of [{}, { error: command.rejected }, { error: today }]) {
      const { result, writes, revalidated } = await scenario(command, saved, { ...failure, state });
      assert.deepEqual(result, { error: today }, JSON.stringify(state));
      assert.deepEqual(writes, []);
      assert.deepEqual(revalidated, []);
    }
  });
}

// SC-005an: stan z poprzedniej odpowiedzi trafia do następnej próby, tak jak w useActionState.
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const warned = (message, command) => ({ error: `${message} Wcześniejsza próba mogła się jednak udać. ${command.unknown}`, unknown: true });
const refusal = (code, status) => json(status, { code, message: RAW, details: RAW, hint: null });

for (const [name, command] of Object.entries(commands)) {
  const lost = async () => (await scenario(command, unknownReplies['zerwane połączenie'])).result;

  for (const [code, status] of rejections) {
    test(`${name}: po nieznanym wyniku odmowa ${code} mówi o odrzuconym ponowieniu i o wcześniejszej próbie, zapis wysłany raz`, async () => {
      const { result, writes, revalidated } = await scenario(command, refusal(code, status), { state: await lost() });
      assert.deepEqual(result, warned(RETRY_REFUSED, command));
      assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
      assert.deepEqual(writes, [command.write]);
      assert.deepEqual(revalidated, []);
    });
  }

  test(`${name}: błędne dane po nieznanym wyniku zachowują poradę i ostrzeżenie, a późniejsza odmowa nadal ostrzega`, async () => {
    let state = await lost();
    for (let attempt = 1; attempt <= 2; attempt++) {
      const invalid = await scenario(command, saved, { state, form: command.invalid });
      assert.deepEqual(invalid.result, warned(command.advice, command), `próba ${attempt}`);
      assert.deepEqual(invalid.writes, []);
      state = invalid.result;
    }
    for (let attempt = 1; attempt <= 2; attempt++) {
      const refused = await scenario(command, refusal('57014', 500), { state });
      assert.deepEqual(refused.result, warned(RETRY_REFUSED, command), `odmowa ${attempt}`);
      assert.deepEqual(refused.writes, [command.write]);
      state = refused.result;
    }
  });

  test(`${name}: błąd odczytu dostępu po błędnych danych nadal mówi, że wyniku nie znamy`, async t => {
    t.mock.method(console, 'error', () => {});
    const { result: state } = await scenario(command, saved, { state: await lost(), form: command.invalid });
    const { result, writes } = await scenario(command, saved, { state, accessFails: true });
    assert.deepEqual(result, { error: command.unknown, unknown: true });
    assert.deepEqual(writes, []);
  });

  test(`${name}: brak uprawnień po nieznanym wyniku zostaje samą odmową, ale nie kasuje pamięci`, async () => {
    const denied = await scenario(command, saved, { state: await lost(), canEdit: false });
    assert.equal(denied.result.error, READ_ONLY);
    assert.deepEqual(denied.writes, []);
    const { result } = await scenario(command, refusal('57014', 500), { state: denied.result });
    assert.deepEqual(result, warned(RETRY_REFUSED, command));
  });

  test(`${name}: udany zapis po nieznanym wyniku daje zwykły sukces bez ostrzeżenia, zapis wysłany raz`, async () => {
    const { result, writes } = await scenario(command, saved, { state: await lost() });
    assert.deepEqual(result, command.success);
    assert.deepEqual(writes, [command.write]);
  });

  test(`${name}: bez nieznanego wyniku błędne dane, brak uprawnień i odmowa mają dotychczasowe teksty`, async () => {
    const invalid = await scenario(command, saved, { form: command.invalid });
    assert.deepEqual(invalid.result, { error: command.advice });
    const denied = await scenario(command, saved, { state: invalid.result, canEdit: false });
    assert.deepEqual(denied.result, { error: READ_ONLY });
    const refused = await scenario(command, refusal('57014', 500), { state: denied.result });
    assert.deepEqual(refused.result, { error: command.rejected });
    assert.deepEqual([invalid.writes, denied.writes, refused.writes], [[], [], [command.write]]);
  });
}

// Odpowiedź odczytu, która nie jest chwilowa, zachowuje swój tekst i ostrzeżenie o wcześniejszej próbie.
for (const [name, path, message] of [
  ['createRecruitment', '/rest/v1/positions', POSITION_UNAVAILABLE],
  ['addCv', '/rest/v1/candidates', 'Nie znaleziono kandydata w tej firmie.'],
]) {
  for (const [label, reply] of [['22P02', json(400, { code: '22P02', message: RAW })], ['brak wiersza', json(200, [])]]) {
    test(`${name}: ${label} przy odczycie przed zapisem zachowuje tekst, a po nieznanym wyniku także ostrzeżenie`, async () => {
      const command = commands[name], readReplies = { [path]: reply };
      const first = await scenario(command, saved, { readReplies });
      assert.deepEqual(first.result, { error: message });
      const { result: state } = await scenario(command, unknownReplies['zerwane połączenie']);
      const retry = await scenario(command, saved, { state, readReplies });
      assert.deepEqual(retry.result, warned(message, command));
      assert.deepEqual([...first.writes, ...retry.writes], []);
    });
  }
}

test('writeRejected: kody odmowy bazy i brak tabeli w schemacie API', () => {
  for (const code of ['22P02', '23505', '42501', '55000', 'P0001', '57014', 'PGRST205', 'PGRST204']) {
    assert.equal(writeResult.writeRejected({ code }), true, code);
  }
});

test('writeRejected: inny kod, pusty kod i brak błędu to wynik nieznany', () => {
  for (const error of [{ code: '' }, { code: 'PT409' }, { code: 'PGRST116' }, { code: '08006' }, { code: '57P01' }, { message: RAW }, null, undefined]) {
    assert.equal(writeResult.writeRejected(error), false, JSON.stringify(error));
  }
});
