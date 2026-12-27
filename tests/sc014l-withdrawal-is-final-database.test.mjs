// R1 SC-014l (issue #787): zapisanego wycofania nie da się zastąpić innym statusem zgłoszenia.
// Pilnuje tego baza, także przy zapisie wprost przez Data API. Natywny PostgreSQL 16/17, pełny łańcuch
// migracji, osobne połączenia (prawdziwa współbieżność), wyłącznie fikcyjne dane.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { activeBoot, users } from './helpers/competency-active-fixture.mjs';

const name = '20261227220000_r1_withdrawal_is_final';
const sql = path => readFile(new URL(`../supabase/${path}`, import.meta.url), 'utf8');
const appScope = f => JSON.stringify({ kind: 'application', application_id: f.application.id, reason: 'candidate_withdrawn' });
const others = ['new', 'in_progress', 'hired', 'rejected'];
const isWithdrawn = error => error.code === 'PT412' && error.message === 'Application withdrawal is final' && error.detail === 'withdrawn';

test('SC-014l: zapisanego wycofania nie zastępuje inny status, także w dwóch równoległych sesjach', async t => {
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
  const row = async f => { await h.asAdmin(); return (await db.query('select to_jsonb(a) as row from public.applications a where id=$1', [f.application.id])).rows[0]?.row; };
  const waitsOnLock = async pid => {
    for (let i = 0; i < 200; i += 1) {
      if ((await watcher.query("select 1 from pg_stat_activity where pid=$1 and wait_event_type='Lock'", [pid])).rowCount) return;
      await new Promise(done => setTimeout(done, 25));
    }
    assert.fail('sesja nie czeka na blokadę');
  };
  const a = await env.seed();
  await h.asUser(users.owner);
  await h.insert('company_members', { company_id: a.companyId, user_id: users.recruiter, role: 'recruiter' });
  await as(staff, users.recruiter);
  await as(rival, users.owner);

  await t.test('po wycofaniu każdy inny status jest odmówiony i nic się nie zmienia', async () => {
    const f = await env.seed({ tenant: a });
    await withdraw(staff, f);
    const before = await row(f);
    assert.equal(before.status, 'withdrawn');
    for (const status of others) {
      for (const client of [staff, rival]) await assert.rejects(setStatus(client, f, status), isWithdrawn);
      await assert.rejects(rival.query(`insert into public.applications(id,company_id,recruitment_id,candidate_id,status)
        values($1,$2,$3,$4,$5) on conflict(id) do update set status=excluded.status`, [f.application.id, f.companyId, f.recruitment.id, f.candidate.id, status]), isWithdrawn);
      await h.asAdmin();
      await assert.rejects(setStatus(db, f, status), isWithdrawn, 'administrator też nie zmienia go przypadkiem');
    }
    assert.deepEqual(await row(f), before);
  });

  await t.test('jeden wycofany wiersz zatrzymuje całe zbiorcze polecenie', async () => {
    const [gone, open] = [await env.seed({ tenant: a, shortlist: false }), await env.seed({ tenant: a, shortlist: false })];
    await withdraw(staff, gone);
    await assert.rejects(rival.query("update public.applications set status='rejected' where id=any($1::uuid[])", [[open.application.id, gone.application.id]]), isWithdrawn);
    assert.deepEqual([(await row(gone)).status, (await row(open)).status], ['withdrawn', 'new']);
  });

  await t.test('zapis statusu, który czekał na wycofanie, jest odmówiony po jego zatwierdzeniu', async () => {
    const f = await env.seed({ tenant: a });
    const pid = (await rival.query('select pg_backend_pid() pid')).rows[0].pid;
    let pending;
    await staff.query('begin');
    try {
      await withdraw(staff, f);
      // Polecenie bez warunku na stary status rusza, gdy w bazie jest jeszcze `new`.
      pending = setStatus(rival, f, 'hired').then(() => null, error => error);
      await waitsOnLock(pid);
      await staff.query('commit');
    } finally { await staff.query('rollback'); }
    const error = await pending;
    assert.equal((await row(f)).status, 'withdrawn');
    assert.ok(error && isWithdrawn(error), `oczekiwana odmowa, jest: ${error?.code ?? 'zapisano status'}`);
  });

  await t.test('bez wycofania statusy zmieniają się jak dotąd', async () => {
    const f = await env.seed({ tenant: a, shortlist: false });
    for (const status of ['in_progress', 'hired', 'rejected', 'new', 'hired', 'new']) {
      assert.equal((await setStatus(rival, f, status)).rowCount, 1);
      assert.equal((await row(f)).status, status);
    }
    await assert.rejects(setStatus(rival, f, 'withdrawn'), { code: '42501' });
  });

  await t.test('inne kolumny wycofanego zgłoszenia, ten sam status i ponowienie działają jak dotąd', async () => {
    const f = await env.seed({ tenant: a });
    const key = randomUUID();
    const first = await withdraw(staff, f, key);
    assert.equal((await setStatus(rival, f, 'withdrawn')).rowCount, 1);
    await h.asAdmin();
    assert.equal((await db.query('update public.applications set human_decision_reason=human_decision_reason where id=$1', [f.application.id])).rowCount, 1);
    assert.deepEqual(await withdraw(staff, f, key), first);
    assert.equal((await row(f)).status, 'withdrawn');
  });

  await t.test('confirmed_subject: wycofanie zgody nie zmienia statusów, a po nim status bez wycofania nadal się zmienia', async () => {
    for (const start of ['withdrawn', 'hired']) {
      const { f } = await env.started({ tenant: a });
      if (start === 'withdrawn') await withdraw(staff, f); else await setStatus(rival, f, start);
      const resolution = await call('public.confirm_erasure_subject', [f.candidate.id, [f.candidate.id], 0, randomUUID()], rival);
      const scope = JSON.stringify({ kind: 'confirmed_subject', resolution_id: resolution, resolution_revision: 1, reason: 'consent_withdrawn' });
      assert.equal((await call('public.withdraw_competency_test_access', [scope, randomUUID()], rival)).scope, 'confirmed_subject');
      assert.equal((await row(f)).status, start);
      if (start === 'hired') assert.equal((await setStatus(rival, f, 'rejected')).rowCount, 1);
      else await assert.rejects(setStatus(rival, f, 'hired'), isWithdrawn);
    }
  });

  await t.test('wycofane zgłoszenie z innej firmy odpowiada dokładnie jak nieistniejące', async () => {
    const f = await env.seed({ tenant: a, shortlist: false });
    await withdraw(staff, f);
    const before = await row(f);
    for (const user of [users.otherOwner, users.outsider]) {
      await as(rival, user);
      for (const id of [f.application.id, randomUUID()]) assert.equal((await setStatus(rival, { application: { id } }, 'hired')).rowCount, 0);
    }
    await as(rival, users.owner);
    assert.deepEqual(await row(f), before);
  });

  await t.test('migracja zmienia tylko treść funkcji; cofnięcie przywraca poprzednią, ponowne wykonanie działa', async () => {
    const describe = async () => {
      await h.asAdmin();
      const { body, ...rest } = (await db.query(`select encode(sha256(convert_to(prosrc,'UTF8')),'hex') body,pg_get_userbyid(proowner) as owner,prosecdef,provolatile,
        proconfig,proacl::text acl,has_function_privilege('authenticated',oid,'execute') authenticated,has_function_privilege('anon',oid,'execute') anon
        from pg_proc where oid='private.competency_marker_guard()'::regprocedure`)).rows[0];
      const triggers = (await db.query("select tgrelid::regclass::text tab,pg_get_triggerdef(oid) def,tgenabled from pg_trigger where tgfoid='private.competency_marker_guard()'::regprocedure order by 1")).rows;
      return { body, rest, triggers, signature: (await db.query('select private.erasure_schema_signature() s')).rows[0].s };
    };
    const now = await describe();
    assert.deepEqual(now.rest, { owner: 'postgres', prosecdef: false, provolatile: 'v', proconfig: ['search_path=""'],
      acl: '{postgres=X/postgres}', authenticated: false, anon: false });
    assert.equal(now.triggers.length, 2);
    await db.exec(await sql(`rollbacks/${name}_down.sql`));
    const old = await describe();
    assert.notEqual(old.body, now.body);
    assert.deepEqual({ ...old, body: now.body }, now);
    // Dowód, że odmowa pochodzi z tej migracji: bez niej ten sam zapis zastępuje wycofanie.
    const f = await env.seed({ tenant: a, shortlist: false });
    await withdraw(staff, f);
    assert.equal((await setStatus(rival, f, 'hired')).rowCount, 1);
    assert.equal((await row(f)).status, 'hired');
    await db.exec(await sql(`migrations/${name}.sql`));
    assert.deepEqual(await describe(), now);
    // Drugie wykonanie zatrzymuje się: funkcja nie jest już tą sprawdzoną.
    await assert.rejects(db.exec(await sql(`migrations/${name}.sql`)), /r1_withdrawal_is_final_source_unreviewed/);
    await db.query('rollback');
    assert.deepEqual(await describe(), now);
  });
});
