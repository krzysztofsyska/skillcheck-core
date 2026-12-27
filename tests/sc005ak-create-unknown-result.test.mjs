// ROADMAP SC-005ak (issue #952): po zerwanym połączeniu albo odpowiedzi 5xx zwykły insert mógł już wpisać wiersz,
// więc bez kodu odmowy nie wolno pisać „nie udało się zapisać”. Akcje (addCandidate, addCv, savePosition,
// createRecruitment) wykonywane naprawdę; prawdziwy klient Supabase z atrapą fetch: odczyty dostają poprawne dane,
// zmienia się tylko odpowiedź zapisu. Zapis idzie dokładnie raz. Dane syntetyczne.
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
const SIGNAL = new Error('NEXT_REDIRECT (test)');

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const saved = () => json(201, { id: created })();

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

// Każda akcja: plik, odczyty przed zapisem, zapis (metoda i ścieżka), teksty i wynik sukcesu.
const commands = {
  addCandidate: {
    file: 'app/dashboard/[companyId]/candidates/actions.ts', up: '../../../../',
    reads: {}, write: 'POST /rest/v1/candidates', singleRow: true,
    act: a => a.addCandidate(company, {}, formOf({ first_name: 'Testowy', last_name: 'Kandydat' })),
    unknown: UNKNOWN_CANDIDATE, rejected: FAILED_CANDIDATE,
    success: { redirect: `/dashboard/${company}/candidates/${created}?saved=1` },
  },
  addCv: {
    file: 'app/dashboard/[companyId]/candidates/[candidateId]/cv/actions.ts', up: '../../../../../../',
    reads: { '/rest/v1/candidates': { first_name: 'Testowy', last_name: 'Kandydat' } },
    write: 'POST /rest/v1/candidate_documents', singleRow: false,
    act: a => a.addCv(company, candidate, {}, formOf({ source_text: 'Syntetyczne doświadczenie zawodowe.' })),
    unknown: UNKNOWN_CV, rejected: FAILED_CV,
    success: { saved: true },
  },
  savePositionNew: {
    file: 'app/dashboard/[companyId]/actions.ts', up: '../../../',
    reads: {}, write: 'POST /rest/v1/positions', singleRow: true,
    act: a => a.savePosition(company, null, {}, formOf(positionForm)),
    unknown: UNKNOWN_POSITION, rejected: FAILED_POSITION,
    success: { redirect: `/dashboard/${company}/positions/${created}?saved=1` },
  },
  savePositionEdit: {
    file: 'app/dashboard/[companyId]/actions.ts', up: '../../../',
    reads: {}, write: 'PATCH /rest/v1/positions', singleRow: true,
    act: a => a.savePosition(company, position, {}, formOf(positionForm)),
    unknown: UNKNOWN_POSITION_EDIT, rejected: FAILED_POSITION,
    success: { redirect: `/dashboard/${company}/positions/${created}?saved=1` },
  },
  createRecruitment: {
    file: 'app/dashboard/[companyId]/actions.ts', up: '../../../',
    reads: { '/rest/v1/positions': { id: position, status: 'active' } }, write: 'POST /rest/v1/recruitments', singleRow: true,
    act: a => a.createRecruitment(company, {}, formOf({ name: 'Nabór', position_id: position })),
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

// Zapis wykonywany przez prawdziwy klient Supabase; reply to odpowiedź na zapis, odczyty są poprawne.
async function scenario(command, reply) {
  const writes = [], reads = [], revalidated = [], redirects = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (method !== 'GET') { writes.push(`${method} ${pathname}`); return reply(); }
      reads.push(pathname);
      if (pathname in command.reads) return json(200, command.reads[pathname])();
      throw new Error(`unexpected request ${pathname}`);
    } },
  });
  const up = command.up;
  const actions = load(command.file, {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    'next/navigation': navigation(redirects),
    [up + 'lib/action-access']: load('lib/action-access.ts', { 'next/navigation': navigation(redirects) }),
    [up + 'lib/company-access']: { companyAccess: async () => ({ client, canEdit: true }) },
    [up + 'lib/write-result']: writeResult,
    [up + 'lib/candidate-fields']: candidateFields,
    [up + 'lib/cv-text']: cvText,
    [up + 'lib/position-fields']: positionFields,
    [up + 'lib/requirement-flags']: requirementFlags,
    [up + 'lib/screening-closed']: screeningClosed,
  });
  let result;
  try { result = await command.act(actions); }
  catch (error) { if (error !== SIGNAL) throw error; result = { redirect: redirects.at(-1) }; }
  return { result, writes, reads, revalidated };
}

for (const [name, command] of Object.entries(commands)) {
  for (const [replyName, reply] of Object.entries(unknownReplies)) {
    test(`${name}: ${replyName} to wynik nieznany, zapis wysłany raz`, async () => {
      const { result, writes, reads, revalidated } = await scenario(command, reply);
      assert.deepEqual(result, { error: command.unknown });
      assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
      assert.deepEqual(writes, [command.write]);
      assert.deepEqual(reads, Object.keys(command.reads));
      assert.deepEqual(revalidated, []);
    });
  }

  if (command.singleRow) {
    test(`${name}: brak błędu i brak danych to wynik nieznany, zapis wysłany raz`, async () => {
      const { result, writes, revalidated } = await scenario(command, json(201, null));
      assert.deepEqual(result, { error: command.unknown });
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
