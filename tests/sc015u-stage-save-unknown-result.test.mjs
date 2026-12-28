// ROADMAP SC-015u (issue #953): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu zapis postępu etapu
// albo dodanie etapu mogły przejść w bazie, więc nie wolno pisać „nie udało się”. Kody odrzucenia z bazy (22, 23, 42, 55, P0,
// 57014) zachowują dotychczasowe teksty, 23505 też. Akcje (assessment-actions.ts) wykonywane naprawdę; prawdziwy klient
// Supabase z atrapą fetch zwraca poprawne odczyty, a zmienia się tylko odpowiedź na zapis. Zapis jest wysłany raz.
// SC-015v (issue #967): po wyniku nieznanym ponowienie, przy którym coś przed zapisem na chwilę zawodzi (dostęp,
// odczyty, wygasła sesja), nadal mówi, że wyniku nie znamy; bez wcześniejszego nieznanego wyniku teksty bez zmian.
// Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as assessmentFields from '../lib/assessment-fields.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = { company: uuid(1), recruitment: uuid(2), application: uuid(3), stage: uuid(4), row: uuid(5) };
const STAMP = '2026-12-20T10:00:00.000Z';
const NEW_STAMP = '2026-12-24T11:00:00.000Z';
const RAW = 'synthetic raw database message';
const PROGRESS_FAILED = 'Nie udało się zapisać postępu. Notatka pozostała w formularzu.';
const PROGRESS_UNKNOWN = 'Nie wiemy, czy status i notatka zostały zapisane. Skopiuj notatkę, odśwież stronę i sprawdź.';
const CONFLICT = 'Dane zmieniły się w innym oknie. Skopiuj notatkę, odśwież stronę i porównaj wersje.';
const STAGE_FAILED = 'Nie udało się dodać etapu. Dane pozostały w formularzu.';
const STAGE_UNKNOWN = 'Nie wiemy, czy etap został dodany. Odśwież stronę i sprawdź listę etapów, zanim spróbujesz ponownie.';
const SEQUENCE_TAKEN = 'Ten numer kolejności jest już zajęty. Wybierz inny numer lub odśwież listę.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const SESSION_EXPIRED = 'Sesja wygasła. Nic nie zapisano: notatka i wybrany status zostają w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, wróć tutaj i kliknij „Zapisz status etapu”.';
const SESSION_UNKNOWN = 'Sesja wygasła. Nie wiemy, czy wcześniejsza próba zapisała status i notatkę. Oba zostają w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, potem skopiuj notatkę, odśwież stronę i sprawdź.';
const STAGE_NOT_ADDED = 'Nie dodano etapu z powodu chwilowego błędu. Dane pozostały w formularzu. Spróbuj ponownie.';
const PROGRESS_NOT_SAVED = 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.';
const LOGIN_REDIRECT = 'NEXT_REDIRECT;replace;/login;307;';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = status => async () => new Response(`<html>${RAW}</html>`, { status, headers: { 'content-type': 'text/html' } });

// Odpowiedzi na zapis, przy których nie wiadomo, czy zapis przeszedł.
const unknownReplies = {
  'zerwane połączenie': async () => { throw new TypeError(RAW); },
  '503 z JSON bez kodu': json(503, { message: RAW }),
  '503 bez JSON': html(503),
  '400 z pustym kodem': json(400, { code: '', message: RAW, details: RAW, hint: null }),
  'kod spoza klas odrzucenia (08006)': json(503, { code: '08006', message: RAW, details: RAW, hint: null }),
};
// Kody odrzucenia z bazy: zapis się nie wykonał, dotychczasowe teksty.
const rejectionReplies = {
  '23505': json(409, { code: '23505', message: RAW, details: RAW, hint: null }),
  '23503': json(409, { code: '23503', message: RAW, details: RAW, hint: null }),
  '22P02': json(400, { code: '22P02', message: RAW, details: RAW, hint: null }),
  '42501': json(403, { code: '42501', message: RAW, details: RAW, hint: null }),
  '55P03': json(400, { code: '55P03', message: RAW, details: RAW, hint: null }),
  P0001: json(400, { code: 'P0001', message: RAW, details: RAW, hint: null }),
  '57014': json(500, { code: '57014', message: RAW, details: RAW, hint: null }),
};

// Wynik odczytu zależy od Accept, tak jak w PostgREST: `.single()` i `maybeSingle()` chcą obiektu albo nic.
function rowsFor(accept, rows) {
  if (accept?.includes('vnd.pgrst.object')) return rows.length === 1 ? rows[0] : null;
  return rows;
}

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : req(id));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

function formOf(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const progressForm = expected => formOf({ status: 'in_progress', notes: 'Syntetyczna notatka.', ...(expected ? { expectedUpdatedAt: expected } : {}) });
const stageForm = formOf({ name: 'Syntetyczny etap', description: '', sequence: '3' });

// `existing` = czy wiersz oceny już istnieje; `reply` odpowiada tylko na zapis (POST/PATCH). Odczyty są poprawne,
// chyba że `fail` wskazuje: 'access' (dostęp), 'session' (wygasła sesja) albo nazwę tabeli, której odczyt zawodzi.
async function scenario(op, reply, { state = {}, fail } = {}) {
  const writes = [], reads = [], revalidated = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init = {}) => {
      const { pathname } = new URL(String(input));
      const method = (init.method ?? 'GET').toUpperCase();
      const accept = new Headers(init.headers).get('accept');
      if (method !== 'GET') { writes.push(`${method} ${pathname}`); return reply(accept); }
      reads.push(pathname);
      const table = pathname.slice('/rest/v1/'.length);
      // 57014 zamiast 503, żeby klient nie ponawiał odczytu.
      if (table === fail) return json(500, { code: '57014', message: RAW })();
      const data = {
        recruitments: [{ id: ids.recruitment }],
        applications: [{ id: ids.application }],
        assessment_stages: [{ id: ids.stage }],
        candidate_assessments: op.existing ? [{ id: ids.row, updated_at: STAMP, status: 'pending', completed_at: null }] : [],
      }[table];
      if (!data) throw new Error(`unexpected request ${pathname}`);
      return new Response(JSON.stringify(rowsFor(accept, data)), { status: 200, headers: { 'content-type': 'application/json' } });
    } },
  });
  const lib = '../../../../../lib/';
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-actions.ts', {
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    [lib + 'action-access']: load('lib/action-access.ts', {}),
    [lib + 'company-access']: { companyAccess: async () => {
      if (fail === 'access') throw new Error(RAW);
      if (fail === 'session') throw Object.assign(new Error('NEXT_REDIRECT'), { digest: LOGIN_REDIRECT });
      return { client, canEdit: true };
    } },
    [lib + 'assessment-fields']: assessmentFields,
  });
  const result = op.act(actions, state);
  return { result: await result, writes, reads, revalidated };
}

const operations = {
  'wstawienie postępu': {
    existing: false, unknown: PROGRESS_UNKNOWN, failed: PROGRESS_FAILED, rejected23505: CONFLICT,
    write: 'POST /rest/v1/candidate_assessments', success: { saved: true, updatedAt: NEW_STAMP },
    successReply: accept => new Response(JSON.stringify(accept?.includes('vnd.pgrst.object') ? { updated_at: NEW_STAMP } : [{ updated_at: NEW_STAMP }]), { status: 201, headers: { 'content-type': 'application/json' } }),
    act: (actions, state) => actions.saveAssessmentProgress(ids.company, ids.recruitment, ids.application, ids.stage, state, progressForm()),
  },
  'aktualizacja postępu': {
    existing: true, unknown: PROGRESS_UNKNOWN, failed: PROGRESS_FAILED, rejected23505: PROGRESS_FAILED,
    write: 'PATCH /rest/v1/candidate_assessments', success: { saved: true, updatedAt: NEW_STAMP },
    successReply: accept => new Response(JSON.stringify(accept?.includes('vnd.pgrst.object') ? { updated_at: NEW_STAMP } : [{ updated_at: NEW_STAMP }]), { status: 200, headers: { 'content-type': 'application/json' } }),
    act: (actions, state) => actions.saveAssessmentProgress(ids.company, ids.recruitment, ids.application, ids.stage, state, progressForm(STAMP)),
  },
  'dodanie etapu': {
    existing: false, unknown: STAGE_UNKNOWN, failed: STAGE_FAILED, rejected23505: SEQUENCE_TAKEN,
    write: 'POST /rest/v1/assessment_stages', success: { saved: true },
    successReply: () => new Response(null, { status: 201 }),
    act: (actions, state) => actions.addAssessmentStage(ids.company, ids.recruitment, state, stageForm),
  },
};

for (const [name, op] of Object.entries(operations)) {
  for (const [replyName, reply] of Object.entries(unknownReplies)) {
    test(`${name}: ${replyName} to wynik nieznany, zapis wysłany raz`, async () => {
      const { result, writes, revalidated } = await scenario(op, reply);
      assert.deepEqual(result, { error: op.unknown });
      assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
      assert.deepEqual(writes, [op.write]);
      assert.deepEqual(revalidated, []);
    });
  }

  for (const [code, reply] of Object.entries(rejectionReplies)) {
    const expected = code === '23505' ? op.rejected23505 : op.failed;
    test(`${name}: kod ${code} zachowuje dotychczasowy tekst, zapis wysłany raz`, async () => {
      const { result, writes, revalidated } = await scenario(op, reply);
      assert.deepEqual(result, { error: expected });
      assert.ok(!JSON.stringify(result).includes(RAW), 'surowy komunikat bazy nie trafia na ekran');
      assert.deepEqual(writes, [op.write]);
      assert.deepEqual(revalidated, []);
    });
  }

  test(`${name}: sukces zachowuje dotychczasowy wynik`, async () => {
    const { result, writes, revalidated } = await scenario(op, op.successReply);
    assert.deepEqual(result, op.success);
    assert.deepEqual(writes, [op.write]);
    assert.equal(revalidated.length, 1);
  });
}

test('aktualizacja postępu: zmiana wersji w innym oknie zachowuje konflikt, bez zapisu', async () => {
  const op = { ...operations['aktualizacja postępu'], act: actions => actions.saveAssessmentProgress(ids.company, ids.recruitment, ids.application, ids.stage, {}, progressForm(NEW_STAMP)) };
  const { result, writes, revalidated } = await scenario(op, operations['aktualizacja postępu'].successReply);
  assert.deepEqual(result, { error: CONFLICT });
  assert.deepEqual(writes, []);
  assert.deepEqual(revalidated, []);
});

test('aktualizacja postępu: zapis bez dopasowanego wiersza (0 zmienionych) zachowuje konflikt', async () => {
  const { result, writes } = await scenario(operations['aktualizacja postępu'], json(200, []));
  assert.deepEqual(result, { error: CONFLICT });
  assert.deepEqual(writes, ['PATCH /rest/v1/candidate_assessments']);
});

test('wstawienie postępu: wiersz już istnieje w odczycie (wersja nie zgadza się) zachowuje konflikt, bez zapisu', async () => {
  const op = { ...operations['wstawienie postępu'], existing: true, act: actions => actions.saveAssessmentProgress(ids.company, ids.recruitment, ids.application, ids.stage, {}, progressForm()) };
  const { result, writes } = await scenario(op, operations['wstawienie postępu'].successReply);
  assert.deepEqual(result, { error: CONFLICT });
  assert.deepEqual(writes, []);
});

// SC-015v: błędy przed zapisem i tekst, który akcja pokazuje bez wcześniejszego nieznanego wyniku.
const progressFailures = {
  access: ACCESS_FAILED,
  applications: PROGRESS_NOT_SAVED,
  assessment_stages: PROGRESS_NOT_SAVED,
  candidate_assessments: 'Nie udało się wczytać postępu etapu.',
  session: SESSION_EXPIRED,
};
const preWriteFailures = {
  'wstawienie postępu': progressFailures,
  'aktualizacja postępu': progressFailures,
  'dodanie etapu': { access: ACCESS_FAILED, recruitments: STAGE_NOT_ADDED },
};

for (const [name, failures] of Object.entries(preWriteFailures)) {
  const op = operations[name];
  for (const [fail, today] of Object.entries(failures)) {
    const afterUnknown = fail === 'session' ? SESSION_UNKNOWN : op.unknown;

    test(`SC-015v ${name}: po nieznanym wyniku błąd „${fail}” nadal mówi, że wyniku nie znamy`, async () => {
      const first = await scenario(op, unknownReplies['zerwane połączenie']);
      assert.deepEqual(first.result, { error: op.unknown });
      let state = first.result;
      // Drugie ponowienie dostaje jako stan wynik pierwszego.
      for (let retry = 0; retry < 2; retry++) {
        const next = await scenario(op, op.successReply, { state, fail });
        assert.deepEqual(next.result, { error: afterUnknown });
        assert.deepEqual(next.writes, []);
        assert.deepEqual(next.revalidated, []);
        state = next.result;
      }
    });

    test(`SC-015v ${name}: bez nieznanego wyniku błąd „${fail}” zachowuje dotychczasowy tekst`, async () => {
      for (const state of [{}, { error: op.failed }]) {
        const { result, writes } = await scenario(op, op.successReply, { state, fail });
        assert.deepEqual(result, { error: today });
        assert.deepEqual(writes, []);
      }
    });
  }
}

for (const name of ['wstawienie postępu', 'aktualizacja postępu']) {
  test(`SC-015v ${name}: po tekście o wygasłej sesji kolejne błędy nie twierdzą, że nic nie zapisano`, async () => {
    const op = operations[name];
    for (const [fail] of Object.entries(progressFailures)) {
      const { result, writes } = await scenario(op, op.successReply, { state: { error: SESSION_UNKNOWN }, fail });
      assert.deepEqual(result, { error: fail === 'session' ? SESSION_UNKNOWN : op.unknown });
      assert.deepEqual(writes, []);
    }
  });
}

test('SC-015v dodanie etapu: wygasła sesja nadal prowadzi do logowania, bez zapisu', async () => {
  const op = operations['dodanie etapu'];
  for (const state of [{}, { error: op.unknown }]) {
    await assert.rejects(scenario(op, op.successReply, { state, fail: 'session' }), { digest: LOGIN_REDIRECT });
  }
});
