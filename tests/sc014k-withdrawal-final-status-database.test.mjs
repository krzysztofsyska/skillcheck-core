// R1 SC-014k (issue #781): zapis wycofania nie nadpisuje końcowego statusu zgłoszenia (`hired`, `rejected`).
// Status sprawdza baza pod blokadą wiersza, w tej samej transakcji co zapis. Natywny PostgreSQL 16/17,
// pełny łańcuch migracji, osobne połączenia (prawdziwa współbieżność), wyłącznie fikcyjne dane.
// Komunikat w aplikacji sprawdza tests/sc014b-candidate-withdrawal-database.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { activeBoot, hash, users } from './helpers/competency-active-fixture.mjs';

const name = '20261223090000_r1_withdrawal_final_status';
const sql = path => readFile(new URL(`../supabase/${path}`, import.meta.url), 'utf8');
const appScope = f => JSON.stringify({ kind: 'application', application_id: f.application.id, reason: 'candidate_withdrawn' });
const isFinal = status => error => error.code === 'PT412' && error.message === 'Application status is final' && error.detail === status;
const busy = { code: 'PT409' };

test('SC-014k: wycofanie nie nadpisuje statusu końcowego, także w dwóch równoległych sesjach', async t => {
  const env = await activeBoot(t, { fullChain: true });
  const { db, h, call } = env;
  const [staff, rival, watcher] = [await env.connect(), await env.connect(), await env.connect()];
  const as = async (client, id) => {
    await client.query('reset role');
    await client.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
    await client.query('set role authenticated');
  };
  const withdraw = (client, f, key = randomUUID()) => call('public.withdraw_competency_test_access', [appScope(f), key], client);
  const setStatus = (client, f, status) => client.query('update public.applications set status=$1 where id=$2', [status, f.application.id]);
  // Tak zapis końcowego statusu powinien wyglądać na przyszłym ekranie: tylko z otwartego statusu.
  const finishOpen = (client, f, status) => client.query("update public.applications set status=$1 where id=$2 and status in ('new','in_progress')", [status, f.application.id]);
  /** Wszystko, co zapis wycofania zmienia: zgłoszenie, kandydat, linki, sesje, zdarzenia i zapisy wycofania. */
  const trace = async f => {
    await h.asAdmin();
    const of = async (table, where, id) => (await db.query(`select to_jsonb(x) as row from ${table} x where ${where}=$1 order by to_jsonb(x)::text`, [id])).rows.map(r => r.row);
    return {
      application: await of('public.applications', 'id', f.application.id),
      candidate: await of('public.candidates', 'id', f.candidate.id),
      grants: await of('private.competency_test_grants', 'application_id', f.application.id),
      sessions: await of('private.competency_test_sessions', 'application_id', f.application.id),
      events: (await db.query('select to_jsonb(e) as row from private.competency_test_grant_events e join private.competency_test_grants g on g.id=e.grant_id where g.application_id=$1 order by to_jsonb(e)::text', [f.application.id])).rows.map(r => r.row),
      cancellations: await of('private.competency_test_cancellations', 'company_id', f.companyId),
    };
  };
  const status = async f => (await trace(f)).application[0].status;
  const records = async f => (await trace(f)).cancellations.filter(row => row.application_id === f.application.id);
  /** Czeka, aż dana sesja stoi na blokadzie: dopiero wtedy obie transakcje naprawdę się nakładają. */
  const pidOf = async client => (await client.query('select pg_backend_pid() pid')).rows[0].pid;
  const waitsOnLock = async pid => {
    for (let i = 0; i < 200; i += 1) {
      if ((await watcher.query("select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock'", [pid])).rowCount) return;
      await new Promise(done => setTimeout(done, 25));
    }
    assert.fail('sesja nie czeka na blokadę');
  };
  const a = await env.seed();
  await h.asUser(users.owner);
  for (const role of ['recruiter', 'viewer']) await h.insert('company_members', { company_id: a.companyId, user_id: users[role], role });
  await as(staff, users.recruiter);

  for (const final of ['hired', 'rejected']) await t.test(`${final}: druga sesja zatwierdza status przed ponowieniem — odmowa bez śladu`, async () => {
    const { f } = await env.started({ tenant: a });
    await as(rival, users.owner);
    // Aplikacja odczytała otwarty status, zanim druga sesja zatwierdziła swój.
    assert.equal((await staff.query('select status from public.applications where id=$1', [f.application.id])).rows[0].status, 'new');
    const key = randomUUID();
    await rival.query('begin');
    try {
      await setStatus(rival, f, final);
      await assert.rejects(withdraw(staff, f, key), busy);
      await rival.query('commit');
    } finally { await rival.query('rollback'); }
    const before = await trace(f);
    assert.equal(before.application[0].status, final);
    for (const again of [key, randomUUID()]) await assert.rejects(withdraw(staff, f, again), isFinal(final));
    assert.deepEqual(await trace(f), before);
  });

  await t.test('trwające polecenie ze starym obrazem bazy odczytuje pod blokadą zatwierdzony status', async () => {
    const f = await env.seed({ tenant: a });
    await as(rival, users.owner);
    const pid = await pidOf(staff);
    await rival.query('select pg_advisory_lock(781)');
    // Polecenie rusza przy statusie `new` i czeka; status końcowy zatwierdza w tym czasie druga sesja.
    const pending = staff.query('with gate as materialized (select pg_advisory_lock_shared(781)) select public.withdraw_competency_test_access($1,$2) as result from gate', [appScope(f), randomUUID()])
      .then(() => null, error => error);
    try {
      await waitsOnLock(pid);
      await setStatus(rival, f, 'hired');
    } finally { await rival.query('select pg_advisory_unlock(781)'); }
    const error = await pending;
    await staff.query('select pg_advisory_unlock_all()');
    assert.equal(await status(f), 'hired');
    assert.ok(error && isFinal('hired')(error), `oczekiwana odmowa, jest: ${error?.code ?? 'zapisano wycofanie'}`);
    assert.deepEqual(await records(f), []);
  });

  await t.test('wycofanie pierwsze: zapis końcowego statusu czeka i nie zastępuje wycofania', async () => {
    const f = await env.seed({ tenant: a });
    await as(rival, users.owner);
    const pid = await pidOf(rival);
    let pending;
    await staff.query('begin');
    try {
      await withdraw(staff, f);
      pending = finishOpen(rival, f, 'hired');
      await waitsOnLock(pid);
      await staff.query('commit');
    } finally { await staff.query('rollback'); }
    assert.equal((await pending).rowCount, 0);
    assert.equal(await status(f), 'withdrawn');
    assert.equal((await records(f)).length, 1);
  });

  await t.test('wyścig dwóch sesji: zawsze jeden wynik i żadnego zakleszczenia', async () => {
    await as(rival, users.owner);
    const f = await env.seed({ tenant: a, shortlist: false });
    for (let round = 0; round < 40; round += 1) {
      const one = round ? await h.candidate({ ...a, owner: users.owner }) : f;
      const final = round % 2 ? 'rejected' : 'hired';
      const outcome = action => action.then(result => ({ ok: true, rowCount: result.rowCount }), error => ({ ok: false, code: error.code }));
      const [first, second] = round % 4 < 2 ? ['withdraw', 'finish'] : ['finish', 'withdraw'];
      const actions = { withdraw: () => outcome(withdraw(staff, one)), finish: () => outcome(finishOpen(rival, one, final)) };
      const results = Object.fromEntries(await Promise.all([first, second].map(async kind => [kind, await actions[kind]()])));
      const [now, saved] = [await status(one), await records(one)];
      for (const result of Object.values(results)) if (!result.ok) assert.ok(['PT409', 'PT412'].includes(result.code), result.code);
      if (results.withdraw.ok) {
        assert.deepEqual([now, saved.length], ['withdrawn', 1]);
        assert.notEqual(results.finish.rowCount, 1, 'oba zapisy naraz');
      } else {
        assert.deepEqual([now, saved.length], [results.finish.rowCount === 1 ? final : 'new', 0]);
      }
    }
  });

  await t.test('ponowienie z tym samym kluczem po zapisanym wycofaniu zwraca pierwszy wynik', async () => {
    const f = await env.seed({ tenant: a });
    const key = randomUUID();
    const first = await withdraw(staff, f, key);
    assert.deepEqual(await withdraw(staff, f, key), first);
    for (const final of ['hired', 'rejected']) {
      // Od SC-014l baza odmawia tej zmiany, więc wiersz sprzed tej reguły ustawia administrator z wyłączonym strażnikiem.
      await h.asAdmin();
      await db.exec('alter table public.applications disable trigger competency_application_marker_guard');
      try { await setStatus(db, f, final); }
      finally { await db.exec('alter table public.applications enable trigger competency_application_marker_guard'); }
      const before = await trace(f);
      assert.deepEqual(await withdraw(staff, f, key), first);
      await assert.rejects(withdraw(staff, f), isFinal(final));
      assert.deepEqual(await trace(f), before);
    }
    assert.deepEqual((await records(f)).map(row => row.id), [first.cancellationId]);
  });

  await t.test('new i in_progress: wycofanie działa jak dotąd', async () => {
    for (const open of ['new', 'in_progress']) {
      const { f, s } = await env.started({ tenant: a });
      await as(rival, users.owner);
      if (open !== 'new') await setStatus(rival, f, open);
      const result = await withdraw(staff, f);
      const after = await trace(f);
      assert.deepEqual([after.application[0].status, after.application[0].competency_access_cancel_reason, after.candidate[0].competency_access_cancelled_at], ['withdrawn', 'candidate_withdrawn', null]);
      assert.ok(after.application[0].competency_access_cancelled_at && after.grants.every(row => row.revoked_at));
      assert.deepEqual((await records(f)).map(row => [row.id, row.actor_id, row.scope_kind]), [[result.cancellationId, users.recruiter, 'application']]);
      await env.asGateway();
      await assert.rejects(call('private.inspect_candidate_competency_test', [hash(s.session)]), { code: 'PT404' });
    }
  });

  await t.test('confirmed_subject: wycofanie zgody działa przy statusie końcowym i go nie zmienia', async () => {
    for (const final of ['hired', 'rejected']) {
      const { f } = await env.started({ tenant: a });
      await as(rival, users.owner);
      await setStatus(rival, f, final);
      const resolution = await call('public.confirm_erasure_subject', [f.candidate.id, [f.candidate.id], 0, randomUUID()], rival);
      const scope = JSON.stringify({ kind: 'confirmed_subject', resolution_id: resolution, resolution_revision: 1, reason: 'consent_withdrawn' });
      const key = randomUUID();
      const result = await call('public.withdraw_competency_test_access', [scope, key], rival);
      assert.deepEqual(await call('public.withdraw_competency_test_access', [scope, key], rival), result);
      assert.equal(result.scope, 'confirmed_subject');
      const after = await trace(f);
      assert.deepEqual([after.application[0].status, after.application[0].competency_access_cancel_reason, after.candidate[0].competency_access_cancel_reason], [final, 'consent_withdrawn', 'consent_withdrawn']);
      assert.ok(after.grants.every(row => row.revoked_at));
    }
  });

  await t.test('zatrudniony z innej firmy odpowiada dokładnie jak nieistniejące zgłoszenie', async () => {
    const f = await env.seed({ tenant: a, shortlist: false });
    await as(rival, users.owner);
    await setStatus(rival, f, 'hired');
    const before = await trace(f);
    const answer = (client, id) => withdraw(client, { application: { id } }).then(() => 'zapisano', e => [e.code, e.message, e.detail, e.hint]);
    for (const user of [users.otherOwner, users.outsider, users.viewer]) {
      await as(rival, user);
      const foreign = await answer(rival, f.application.id);
      assert.deepEqual(foreign, await answer(rival, randomUUID()));
      assert.equal(foreign[0], 'PT404');
    }
    assert.deepEqual(await trace(f), before);
  });

  await t.test('migracja zmienia tylko treść funkcji; cofnięcie przywraca poprzednią, ponowne wykonanie działa', async () => {
    const describe = async () => {
      await h.asAdmin();
      const { body, ...rest } = (await db.query(`select encode(sha256(convert_to(prosrc,'UTF8')),'hex') body,pg_get_userbyid(proowner) as owner,prosecdef,provolatile,
        proconfig,proacl::text acl,pg_get_function_result(oid) result,pg_get_function_arguments(oid) args,has_function_privilege('anon',oid,'execute') anon
        from pg_proc where oid='public.withdraw_competency_test_access(jsonb,uuid)'::regprocedure`)).rows[0];
      return { body, rest, signature: (await db.query('select private.erasure_schema_signature() s')).rows[0].s };
    };
    const now = await describe();
    assert.deepEqual(now.rest, { owner: 'postgres', prosecdef: true, provolatile: 'v', proconfig: ['search_path=""'],
      acl: '{postgres=X/postgres,authenticated=X/postgres}', result: 'jsonb', args: 'scope jsonb, request_key uuid', anon: false });
    await db.exec(await sql(`rollbacks/${name}_down.sql`));
    const old = await describe();
    assert.notEqual(old.body, now.body);
    assert.deepEqual([old.rest, old.signature], [now.rest, now.signature]);
    await db.exec(await sql(`migrations/${name}.sql`));
    assert.deepEqual(await describe(), now);
    // Drugie wykonanie zatrzymuje się: funkcja nie jest już tą sprawdzoną.
    await assert.rejects(db.exec(await sql(`migrations/${name}.sql`)), /r1_withdrawal_final_status_source_unreviewed/);
    await db.query('rollback');
    assert.deepEqual(await describe(), now);
  });
});
