// ROADMAP R0 SC-005az (issue #1088): nazwa i status rekrutacji na prawdziwej bazie (natywny PostgreSQL 16/17, pełny łańcuch
// migracji). Prawdziwe akcje i prawdziwe companyAccess; klient Data API tłumaczy wywołania na SQL pod rolą zalogowanego
// użytkownika, więc uprawnienia, RLS i wyzwalacze wykonuje baza. Dane wyłącznie fikcyjne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as loginReturn from '../lib/login-return.ts';
import * as recruitmentStatus from '../lib/recruitment-status.ts';
import * as writeResult from '../lib/write-result.ts';
import { activeBoot, hash, users } from './helpers/competency-active-fixture.mjs';
import { createRankingHarness } from './helpers/screening-ranking-fixture.mjs';
import { lifecycleHarness } from './helpers/erasure-lifecycle-fixture.mjs';

const navigation = createRequire(import.meta.url)('next/navigation');
const READ_ONLY = { error: 'Masz dostęp tylko do odczytu.' };
const LIB = '../../../../../lib/';

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

// Tylko select/update z filtrami eq, czyli to, czego używa ta droga. Wiersze jako JSON, jak z API (updated_at co do mikrosekundy).
function client(db, userId, beforeWrite) {
  const from = table => {
    const filters = [];
    let fields = '*', change = null, single = false;
    const query = {
      select(value) { fields = value; return query; }, update(row) { change = row; return query; },
      eq(key, value) { filters.push([key, value]); return query; }, maybeSingle() { single = true; return query; },
      then: (ok, no) => execute().then(ok, no),
    };
    async function execute() {
      const values = [], p = value => `$${values.push(value)}`;
      const set = change && Object.entries(change).map(([key, value]) => `${key}=${p(value)}`).join(',');
      const where = filters.map(([key, value]) => `${key}=${p(value)}`).join(' and ');
      if (change) await beforeWrite?.();
      try {
        const { rows } = await db.query(change
          ? `with r as (update public.${table} set ${set} where ${where} returning ${fields}) select row_to_json(r) as row from r`
          : `select row_to_json(r) as row from (select ${fields} from public.${table} where ${where}) r`, values);
        const data = rows.map(item => item.row);
        return { data: single ? data[0] ?? null : data, error: null };
      } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
    }
    return query;
  };
  return { from, auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null }, error: null }) } };
}

test('SC-005az: nazwa i status rekrutacji — role, inna firma, równoczesne zmiany i skutki', async t => {
  const env = await activeBoot(t, { fullChain: true });
  const { db, h, call } = env;
  const own = await env.seed();
  const foreign = await env.seed({ owner: users.otherOwner, shortlist: false });
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: own.companyId, user_id: users[role], role });

  const admin = async (sql, args = []) => { await h.asAdmin(); return (await db.query(sql, args)).rows; };
  // Cały wiersz jako administrator, z pominięciem RLS.
  const stored = async id => (await admin('select row_to_json(r) as row from public.recruitments r where id=$1', [id]))[0].row;
  const fresh = async (status = 'open') => { await h.asUser(users.owner);
    return (await h.insert('recruitments', { company_id: own.companyId, position_id: own.position.id, name: 'Stara', status })).id; };
  const blocked = async pid => {
    const waiting = async () => (await env.admin.query("select wait_event_type='Lock' as waiting from pg_stat_activity where pid=$1", [pid])).rows[0].waiting;
    for (let i = 0; i < 200 && !(await waiting()); i++) await new Promise(done => setTimeout(done, 10));
    assert.equal(await waiting(), true, 'zapis czeka na wcześniejszą transakcję');
  };
  async function act(who, use, { beforeWrite, harness = h, connection = db, access } = {}) {
    if (who === 'anon') await harness.asUser(null, 'anon'); else await harness.asUser(users[who]);
    const api = client(connection, users[who], beforeWrite);
    const companyAccess = access ? async () => ({ client: api, canEdit: true }) : load('lib/company-access.ts', {
      'next/navigation': navigation, 'next/headers': { headers: async () => new Headers() },
      './auth-read-error.ts': authReadError, './login-return.ts': loginReturn, './supabase/server': { createClient: async () => api },
    }).companyAccess;
    return use(load('app/dashboard/[companyId]/recruitments/[recruitmentId]/recruitment-actions.ts', {
      'next/cache': { revalidatePath() {} }, [LIB + 'action-access']: load('lib/action-access.ts', { 'next/navigation': navigation }),
      [LIB + 'company-access']: { companyAccess }, [LIB + 'recruitment-status']: recruitmentStatus, [LIB + 'write-result']: writeResult,
    }));
  }
  const form = (key, value) => { const data = new FormData(); data.set(key, value); return data; };
  const rename = (who, id, before, name, { companyId = own.companyId, state = {}, ...options } = {}) =>
    act(who, a => a.renameRecruitment(companyId, id, before, state, form('name', name)), options);
  const change = (who, id, before, to, { companyId = own.companyId, state = {}, ...options } = {}) =>
    act(who, a => a.changeRecruitmentStatus(companyId, id, { status: before.status, updated_at: before.updated_at }, state, form('status', to)), options);

  for (const who of ['owner', 'recruiter']) await t.test(`${who}: nazwa, wstrzymanie, zamknięcie i wznowienie z właściwymi datami`, async () => {
    const id = await fresh('draft'), start = await stored(id);
    assert.deepEqual(await rename(who, id, 'Stara', 'Nowa'), { saved: true, name: 'Nowa' });
    assert.deepEqual(await stored(id), { ...start, name: 'Nowa' }, 'nazwa nie rusza wersji ani statusu');
    const seen = [];
    for (const to of ['paused', 'closed', 'open', 'closed']) {
      const before = await stored(id);
      assert.deepEqual(await change(who, id, before, to), { saved: true }, to);
      const after = await stored(id);
      assert.notEqual(after.updated_at, before.updated_at);
      assert.deepEqual([after.status, after.opened_at, after.name], [to, null, 'Nowa']);
      assert.equal(after.closed_at !== null, to === 'closed', `closed_at po ${to}`);
      seen.push(after.closed_at);
    }
    assert.notEqual(seen[3], seen[1], 'ponowne zamknięcie ma nową datę');
  });

  await t.test('tylko odczyt, inna firma, osoba spoza firmy i niezalogowany niczego nie zmieniają, także z pominięciem kontroli ekranu', async () => {
    const id = await fresh(), before = await stored(id);
    for (const attempt of [(who, o) => rename(who, id, 'Stara', 'Obca', o), (who, o) => change(who, id, before, 'closed', o)]) {
      assert.deepEqual(await attempt('viewer'), READ_ONLY);
      for (const who of ['otherOwner', 'outsider']) await assert.rejects(attempt(who), error => /;404$/.test(error.digest));
      await assert.rejects(attempt('anon'), error => /^NEXT_REDIRECT/.test(error.digest));
      // Właściciel innej firmy podstawia cudzą rekrutację pod adres swojej firmy.
      assert.match((await attempt('otherOwner', { companyId: foreign.companyId })).error, /^Ta rekrutacja nie jest już dostępna\./);
      // Sama baza: bez kontroli w akcji.
      assert.deepEqual(await attempt('viewer', { access: true }), READ_ONLY);
      for (const who of ['otherOwner', 'outsider']) assert.match((await attempt(who, { access: true })).error, /^Ta rekrutacja nie jest już dostępna\./);
      assert.match((await attempt('anon', { access: true })).error, /nie zosta(ła|ł) zmienion[ay]\.$/);
      assert.deepEqual(await stored(id), before);
    }
  });

  await t.test('zmiana z innego okna nie jest nadpisywana; nazwa i status nie blokują się nawzajem', async () => {
    const id = await fresh(), before = await stored(id);
    assert.ok((await rename('recruiter', id, 'Stara', 'Z okna rekrutera')).saved);
    assert.match((await rename('owner', id, 'Stara', 'Z okna właściciela')).error, /zmieniła się po otwarciu tej strony na „Z okna rekrutera”\. Nazwa nie została zmieniona\./);
    assert.ok((await change('recruiter', id, before, 'paused')).saved, 'zmiana nazwy nie blokuje statusu');
    const paused = await stored(id);
    assert.equal(paused.name, 'Z okna rekrutera');
    assert.match((await change('owner', id, before, 'closed')).error, /\(status teraz: Wstrzymana\)\. Status nie został zmieniony\./);
    assert.deepEqual(await stored(id), paused);
    // Wstrzymana i wznowiona w innym oknie: status wygląda tak samo, ale wersja jest inna.
    assert.ok((await change('recruiter', id, paused, 'open')).saved);
    assert.match((await change('owner', id, before, 'closed')).error, /\(status teraz: Otwarta\)/);
    assert.equal((await stored(id)).status, 'open');
  });

  await t.test('dwie równoczesne zmiany: przechodzi jedna, druga dostaje odmowę', async () => {
    for (const [sql, late, expected] of [
      ["update public.recruitments set name='Pierwsza' where id=$1", (id, _b, o) => rename('recruiter', id, 'Stara', 'Druga', o), /na „Pierwsza”/],
      ["update public.recruitments set status='closed' where id=$1", (id, b, o) => change('recruiter', id, b, 'paused', o), /status teraz: Zamknięta/],
    ]) {
      const id = await fresh(), before = await stored(id);
      const second = await env.connect(), h2 = createRankingHarness(second);
      await h.asUser(users.owner);
      await db.query('begin');
      await db.query(sql, [id]);
      const pid = (await second.query('select pg_backend_pid() pid')).rows[0].pid;
      const waiting = late(id, before, { harness: h2, connection: second });
      await blocked(pid);
      await db.query('commit');
      assert.match((await waiting).error, expected);
    }
  });

  await t.test('ponowienie po zgubionej odpowiedzi: ta sama zmiana to „zapisane”, inna to odmowa z przypomnieniem', async () => {
    const id = await fresh(), before = await stored(id);
    const lost = { error: writeResult.unknownRecruitmentStatus, unknown: true };
    assert.ok((await change('recruiter', id, before, 'paused')).saved); // odpowiedź zginęła, karta ma starą wersję
    assert.deepEqual(await change('recruiter', id, before, 'paused', { state: lost }), { saved: true });
    const other = await change('recruiter', id, before, 'closed', { state: lost });
    assert.equal(other.unknown, true);
    assert.match(other.error, /status teraz: Wstrzymana.*Wcześniejsza próba mogła się jednak udać\./);
    assert.ok((await rename('recruiter', id, 'Stara', 'Nowa')).saved);
    assert.deepEqual(await rename('recruiter', id, 'Stara', 'Nowa', { state: { error: 'x', unknown: true } }), { saved: true, name: 'Nowa' });
    assert.equal((await stored(id)).status, 'paused');
  });

  await t.test('prawo edycji odebrane po sprawdzeniu dostępu: odmowa, nie „zapisano”', async () => {
    const id = await fresh(), before = await stored(id);
    const setRole = async role => { await admin('update public.company_members set role=$3 where company_id=$1 and user_id=$2', [own.companyId, users.recruiter, role]); await h.asUser(users.recruiter); };
    for (const attempt of [o => rename('recruiter', id, 'Stara', 'Nowa', o), o => change('recruiter', id, before, 'closed', o)]) {
      assert.deepEqual(await attempt({ beforeWrite: () => setRole('viewer') }), READ_ONLY);
      await setRole('recruiter');
    }
    assert.deepEqual(await stored(id), before);
  });

  // Zdania z ekranu (recruitment-forms.tsx) sprawdzone na bazie.
  await t.test('co się zatrzymuje przy wstrzymaniu i zamknięciu, co zostaje i co wraca po wznowieniu', async () => {
    const id = own.recruitment.id;
    // Link otwiera się raz, więc jeden test jest rozpoczęty, a po jednym nieotwartym linku czeka na każdą próbę.
    const session = hash((await env.exchange(await env.issue(own))).session);
    const unopened = [];
    for (let i = 0; i < 2; i++) unopened.push(await env.issue({ ...own, definitionId: (await env.seed({ tenant: own, shortlist: false })).definitionId }));
    await env.asGateway();
    await call('private.start_candidate_competency_test', [session, randomUUID()]);
    const inspect = async () => { await env.asGateway(); return call('private.inspect_candidate_competency_test', [session]); };
    const batch = async () => { await h.asUser(users.owner); return call('public.cv_bulk_create_batch', [id, randomUUID(), JSON.stringify([{ name: 'cv.pdf', kind: 'pdf', size: 10 }])]); };
    const task = async () => { await h.asUser(users.owner); return call('public.save_exercise_definition', [id, randomUUID(), JSON.stringify(own.definition), 0, own.position.id, own.position.updated_at]); };
    const rotate = async () => { await h.asUser(users.owner); return call('public.create_competency_test_grant', [own.application.id, own.definitionId, new Date(Date.now() + 3600000).toISOString(), randomUUID()]); };
    const available = async () => Number((await admin('select available from private.sc19_balances where company_id=$1', [own.companyId]))[0].available);
    const kept = async () => (await admin(`select (select count(*)::int from public.applications where recruitment_id=$1) applications,
      (select count(*)::int from public.recruitment_shortlist_entries where recruitment_id=$1 and removed_at is null) shortlist,
      (select count(*)::int from public.screening_analysis_versions where recruitment_id=$1) analyses,
      (select count(*)::int from public.screening_criterion_results c join public.screening_analysis_versions v on v.id=c.analysis_id where v.recruitment_id=$1) results,
      (select count(*)::int from public.candidate_documents where company_id=$2) documents,
      (select count(*)::int from public.competency_test_attempts where recruitment_id=$1) attempts`, [id, own.companyId]))[0];
    const analyses = () => admin('select execution_status, stale_at is not null as stale from public.screening_analysis_versions where recruitment_id=$1 order by created_at, id', [id]);
    // Ranking z get_screening_ranking (funkcja działa tylko dla zalogowanego użytkownika z dostępem do firmy).
    // Osobno od kept(), bo tu zmiana jest zamierzona: wyniki mają zniknąć, a potem wrócić po nowych analizach.
    const ranking = async () => { await h.asUser(users.owner);
      return (await db.query('select application_id, analysis_id, rankable, eligibility_reason, raw_score, coverage from public.get_screening_ranking($1)', [id])).rows; };
    const ranked = async () => (await ranking()).filter(row => row.rankable);

    await batch();
    assert.equal((await inspect()).state, 'in_progress');
    assert.deepEqual(await analyses(), [{ execution_status: 'completed', stale: false }]);
    await rename('owner', id, (await stored(id)).name, 'Nazwa nie unieważnia analiz');
    assert.deepEqual(await analyses(), [{ execution_status: 'completed', stale: false }]);

    for (const [n, to] of ['paused', 'closed'].entries()) {
      const running = await h.candidate(own);
      const before = await available();
      await h.start(running); // analiza w toku
      assert.equal(await available(), before - 1);
      const data = await kept();
      const rankedBefore = await ranked(), rowsBefore = (await ranking()).length;
      assert.ok(rankedBefore.length > 0 && rankedBefore.every(row => row.analysis_id !== null && row.raw_score !== null && row.coverage !== null), 'przed zmianą ranking ma wyniki');
      assert.ok((await change('owner', id, await stored(id), to)).saved);
      assert.deepEqual(await kept(), data, 'nic nie zniknęło');
      // Wiersze kandydatów zostają, ale wyniki znikają z rankingu (nieaktualne analizy nie są brane pod uwagę).
      assert.deepEqual(await ranked(), [], `po ${to} ranking nie ma wyników`);
      assert.equal((await ranking()).length, rowsBefore, 'kandydaci zostają w rankingu');
      assert.ok((await ranking()).every(row => row.analysis_id === null && row.raw_score === null), 'bez analizy i punktów');
      assert.deepEqual((await analyses()).at(-1), { execution_status: 'cancelled', stale: true });
      assert.equal(await available(), before, 'przerwana analiza wróciła do puli');
      await assert.rejects(batch(), error => error.code === '55000');
      await assert.rejects(h.start(running), error => error.code === '55000');
      await assert.rejects(task(), error => /^(55000|42501)$/.test(error.code));
      await assert.rejects(rotate(), error => error.code === 'PT404');
      await assert.rejects(inspect(), error => error.code === 'PT404', 'rozpoczęty test');
      await assert.rejects(env.exchange(unopened[n]), error => error.code === 'PT404', 'nieotwarty link');

      assert.ok((await change('owner', id, await stored(id), 'open')).saved);
      assert.deepEqual(await ranked(), [], 'po wznowieniu ranking nadal bez wyników');
      assert.equal((await inspect()).state, 'in_progress', 'rozpoczęty test wraca');
      assert.ok((await env.exchange(unopened[n])).session);
      await batch();
      assert.ok((await analyses()).every(a => a.stale), 'gotowe analizy zostają nieaktualne');
      const again = await available();
      const fresh = await h.start(own);
      await h.complete(own, fresh, Array(5).fill('meets'));
      assert.equal(await available(), again - 1, 'nowa analiza zużywa kolejną');
      assert.deepEqual(await ranked(), [], 'sama nowa analiza bez oceny człowieka nie wraca do rankingu');
      await h.review(own, fresh.analysis_id);
      assert.ok((await ranked()).length > 0, 'nowa analiza po ocenie człowieka wraca do rankingu');
    }
  });

  await t.test('kandydat wstrzymany do usunięcia: jasna odmowa bez zmiany; po anulowaniu żądania zapis znów działa', async () => {
    const l = lifecycleHarness(h);
    const f = await l.ready({ owner: users.outsider }), id = f.recruitment.id, companyId = f.companyId;
    const request = await l.freeze(f), before = await stored(id);
    for (const result of [await rename('outsider', id, before.name, 'Nowa', { companyId }), await change('outsider', id, before, 'closed', { companyId })])
      assert.match(result.error, /^Nie można teraz zmienić tej rekrutacji: trwa usuwanie danych jednego z jej kandydatów/);
    assert.deepEqual(await stored(id), before);
    await h.asUser(f.owner);
    await l.cancel(f, request.request_id, request.generation);
    assert.ok((await change('outsider', id, before, 'closed', { companyId })).saved);
  });
});
