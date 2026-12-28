// R1 SC-014ag (issue #1090): stan testu kompetencji osób z shortlisty jednym odczytem. Pełny łańcuch migracji na
// natywnym PostgreSQL 16/17: role, izolacja firm, każdy stan, brak danych wrażliwych. Wyłącznie fikcyjne dane.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { activeBoot, users, hash, observations } from './helpers/competency-active-fixture.mjs';

const FN = 'public.list_recruitment_competency_test_states', SIGNATURE = `${FN}(uuid)`;
const migration = '20261228180000_r1_shortlist_test_states';
const sql = path => readFile(new URL(`../supabase/${path}`, import.meta.url), 'utf8');
const refused = error => error.code === 'PT404' && error.message === 'Resource unavailable';

test('SC-014ag: stany testu całej shortlisty', async t => {
  const e = await activeBoot(t, { fullChain: true });
  const { db, h, call } = e;
  const admin = async (text, args) => { await h.asAdmin(); return (await db.query(text, args)).rows; };
  // Firma A: rekrutacja z osobami w różnych stanach. Firma B: osobna, z własną osobą i testem.
  const a = await e.seed();
  const b = await e.submitted({ owner: users.otherOwner });
  await admin("insert into public.company_members(company_id,user_id,role) values($1,$2,'recruiter'),($1,$3,'viewer')", [a.companyId, users.recruiter, users.viewer]);
  const list = async (user = users.recruiter, target = a.recruitment.id, client = db) => { await h.asUser(user); return call(FN, [target], client); };
  const states = async (...who) => { const all = new Map((await list()).map(r => [r.applicationId, r.state])); return who.map(f => all.get(f.application.id)); };
  const more = options => e.seed({ tenant: a, ...options });
  const start = async (f, g) => { const s = hash((await e.exchange(g)).session); await call('private.start_candidate_competency_test', [s, randomUUID()]); return s; };
  const submit = async s => { await e.asGateway(); return (await call('private.submit_candidate_competency_test', [s, JSON.stringify({ workSample: 'TAJNA ODPOWIEDŹ Plan i komunikacja.' }), randomUUID()])).attemptId; };
  const assess = async (attempt, items = observations) => { await h.asUser(users.recruiter); return call('public.save_competency_test_review', [attempt, 0, JSON.stringify(items)]); };
  const revoke = async g => { await h.asUser(users.owner); await call('public.revoke_competency_test_grant', [g.grantId, randomUUID()]); };
  // Upływ czasu: administrator cofa zegar wiersza, bo zwykła droga nie pozwala zapisać terminu z przeszłości.
  const past = async (table, set, id) => { await h.asAdmin(); await db.exec('begin;set local session_replication_role=replica'); await db.query(`update ${table} set ${set} where id=$1`, [id]); await db.exec('commit'); };

  await t.test('droga jednego testu: brak dostępu, wydany, rozpoczęty, wysłany, oceniony; wymiana linku nic nie zmienia', async () => {
    assert.deepEqual(await states(a), ['none']);
    let g = await e.issue(a);
    assert.deepEqual(await states(a), ['issued']);
    await h.asUser(users.owner);
    g = await call('public.rotate_competency_test_grant', [g.grantId, 1, randomUUID()]);
    assert.deepEqual(await states(a), ['issued']);
    const s = await start(a, g);
    assert.deepEqual(await states(a), ['started']);
    const attempt = await submit(s);
    assert.deepEqual(await states(a), ['submitted']);
    await assess(attempt);
    assert.deepEqual(await states(a), ['assessed']);
    // Ocena innych odpowiedzi niż wysłane nie liczy się jako ocena tego testu.
    const [review] = await admin('select id,submission_digest from public.competency_test_review_entries where attempt_id=$1', [attempt]);
    await past('public.competency_test_review_entries', "submission_digest=decode(repeat('00',32),'hex')", review.id);
    assert.deepEqual(await states(a), ['submitted']);
    await h.asAdmin(); await db.exec('begin;set local session_replication_role=replica');
    await db.query('update public.competency_test_review_entries set submission_digest=$2 where id=$1', [review.id, review.submission_digest]); await db.exec('commit');
    // Odwołanie po wysłaniu: odpowiedzi nadal można czytać i oceniać, więc stan zostaje.
    await revoke(g);
    assert.deepEqual(await states(a), ['assessed']);
  });

  await t.test('ocena bez wystarczających dowodów to też zapisana ocena', async () => {
    const f = await more(), attempt = await submit(await start(f, await e.issue(f)));
    await assess(attempt, observations.map(o => ({ criterionIndex: o.criterionIndex, rating: 'insufficient_data', evidence: '' })));
    assert.equal((await admin('select status from public.competency_test_review_entries where attempt_id=$1', [attempt]))[0].status, 'insufficient_evidence');
    assert.deepEqual(await states(f), ['assessed']);
  });

  await t.test('dostęp odwołany i przeterminowany nie wygląda na czynny', async () => {
    const [revoked, startedRevoked, late, startedLate] = [await more(), await more(), await more(), await more()];
    await revoke(await e.issue(revoked));
    const g1 = await e.issue(startedRevoked); await start(startedRevoked, g1); await revoke(g1);
    await past('private.competency_test_grants', "start_by_at=clock_timestamp()-interval '1 minute'", (await e.issue(late)).grantId);
    const g2 = await e.issue(startedLate); await start(startedLate, g2);
    const [{ id }] = await admin('select id from public.competency_test_attempts where grant_id=$1', [g2.grantId]);
    // Termin rozpoczęcia minął, ale test trwa: liczy się termin odpowiedzi.
    await past('private.competency_test_grants', "start_by_at=clock_timestamp()-interval '1 minute'", g2.grantId);
    assert.deepEqual(await states(startedLate), ['started']);
    await past('public.competency_test_attempts', "started_at=clock_timestamp()-interval '2 hours',deadline_at=clock_timestamp()-interval '1 minute'", id);
    assert.deepEqual(await states(revoked, startedRevoked, late, startedLate), ['revoked', 'revoked', 'expired', 'expired']);
  });

  await t.test('kilka testów jednej osoby: najpierw to, co czeka na rekrutera, potem trwające, na końcu zakończone', async () => {
    const f = await more();
    const definitions = [f.definitionId];
    for (let i = 0; i < 2; i += 1) definitions.push((await more({ shortlist: false })).definitionId);
    const [one, two, three] = definitions.map(definitionId => ({ ...f, definitionId }));
    await revoke(await e.issue(one));
    assert.deepEqual(await states(f), ['revoked']);
    const g2 = await e.issue(two);
    assert.deepEqual(await states(f), ['issued']);
    const attempt = await submit(await start(two, g2));
    const g3 = await e.issue(three), s3 = await start(three, g3);
    assert.deepEqual(await states(f), ['submitted'], 'trwający test nie zasłania odpowiedzi do oceny');
    await assess(attempt);
    assert.deepEqual(await states(f), ['started'], 'oceniony test nie zasłania trwającego');
    await submit(s3);
    assert.deepEqual(await states(f), ['submitted']);
    assert.equal((await list()).filter(r => r.applicationId === f.application.id).length, 1);
  });

  await t.test('zakończone zgłoszenie, wstrzymana rekrutacja i zarchiwizowane stanowisko: dostęp nie działa; wycofanie osobno', async () => {
    const [issued, started, sent, empty, gone] = [await more(), await more(), await more(), await more(), await more()];
    await e.issue(issued); await start(started, await e.issue(started)); await submit(await start(sent, await e.issue(sent)));
    const who = [issued, started, sent, empty];
    assert.deepEqual(await states(...who), ['issued', 'started', 'submitted', 'none']);
    for (const [change, restore, id] of [
      ["update public.recruitments set status='paused' where id=$1", "update public.recruitments set status='open' where id=$1", a.recruitment.id],
      ["update public.positions set status='archived' where id=$1", "update public.positions set status='active' where id=$1", a.position.id],
    ]) {
      await admin(change, [id]);
      assert.deepEqual(await states(...who), ['closed', 'closed', 'submitted', 'none'], change);
      await admin(restore, [id]);
    }
    await admin("update public.applications set status='rejected' where id=$1", [issued.application.id]);
    assert.deepEqual(await states(issued, started), ['closed', 'started']);
    await submit(await start(gone, await e.issue(gone)));
    await h.asUser(users.owner);
    await call('public.withdraw_competency_test_access', [JSON.stringify({ kind: 'application', application_id: gone.application.id, reason: 'candidate_withdrawn' }), randomUUID()]);
    assert.deepEqual(await states(gone), ['withdrawn']);
  });

  await t.test('tylko osoby, które są teraz na shortliście tej rekrutacji', async () => {
    const f = await more(), never = await more({ shortlist: false });
    await e.issue(f);
    assert.deepEqual(await states(f, never), ['issued', undefined]);
    await h.asUser(users.owner);
    await db.query('select public.remove_recruitment_shortlist_entry($1)', [f.shortlistId]);
    assert.deepEqual(await states(f), [undefined]);
    const shown = (await admin('select application_id from public.recruitment_shortlist_entries where recruitment_id=$1 and removed_at is null order by application_id', [a.recruitment.id])).map(r => r.application_id);
    assert.deepEqual((await list()).map(r => r.applicationId), shown);
  });

  await t.test('role i firmy: właściciel i rekruter czytają, każdy inny dostaje tę samą odmowę co przy nieznanej rekrutacji', async () => {
    assert.deepEqual(await list(users.owner), await list(users.recruiter));
    for (const user of [users.viewer, users.otherOwner, users.outsider]) for (const target of [a.recruitment.id, randomUUID(), null])
      await assert.rejects(list(user, target), refused, user);
    for (const user of [users.owner, users.recruiter]) await assert.rejects(list(user, b.f.recruitment.id), refused);
    assert.deepEqual(await list(users.otherOwner, b.f.recruitment.id), [{ applicationId: b.f.application.id, state: 'submitted' }]);
    // Sesja bez tożsamości i role bez uprawnienia.
    await h.asUser(users.owner); await db.query("select set_config('request.jwt.claim.sub','',false)");
    await assert.rejects(call(FN, [a.recruitment.id]), refused);
    for (const role of ['anon', 'competency_test_gateway']) {
      await h.asAdmin(); await db.exec(`set role ${role}`);
      await assert.rejects(call(FN, [a.recruitment.id]), error => error.code === '42501', role);
    }
    // Odebrana rola działa od razu.
    await admin("update public.company_members set role='viewer' where company_id=$1 and user_id=$2", [a.companyId, users.recruiter]);
    await assert.rejects(list(), refused);
    await admin("update public.company_members set role='recruiter' where company_id=$1 and user_id=$2", [a.companyId, users.recruiter]);
  });

  await t.test('odpowiedź to wyłącznie id zgłoszenia i stan', async () => {
    const rows = await list();
    assert.ok(rows.length > 5);
    for (const row of rows) {
      assert.deepEqual(Object.keys(row).sort(), ['applicationId', 'state']);
      assert.match(row.state, /^(none|issued|started|submitted|assessed|expired|revoked|closed|withdrawn)$/);
    }
    assert.doesNotMatch(JSON.stringify(rows), /TAJNA|token|digest|score/);
  });

  await t.test('działa w transakcji tylko do odczytu i nie czeka na kandydata, który właśnie wysyła odpowiedzi', async () => {
    const f = await more(); await e.issue(f);
    const other = await e.connect();
    await other.query('begin');
    try {
      await other.query('select 1 from public.applications where id=$1 for update', [f.application.id]);
      await other.query('select 1 from public.companies where id=$1 for update', [a.companyId]);
      await h.asUser(users.recruiter);
      await db.query('begin read only');
      const rows = await call(FN, [a.recruitment.id]);
      await db.query('commit');
      assert.equal(rows.find(r => r.applicationId === f.application.id).state, 'issued');
    } finally { await other.query('rollback'); }
  });

  await t.test('kandydat zamrożony do usunięcia znika tak samo jak ze strony; izolacja po odtworzeniu odmawia odczytu', async () => {
    const f = await more(); await e.issue(f);
    const visible = async () => { await h.asUser(users.recruiter); return (await db.query(`select e.application_id id from public.recruitment_shortlist_entries e
      join public.applications a on a.id=e.application_id where e.recruitment_id=$1 and e.removed_at is null order by 1`, [a.recruitment.id])).rows.map(r => r.id); };
    assert.ok((await visible()).includes(f.application.id));
    await h.asAdmin(); await db.exec('begin;set local session_replication_role=replica');
    await db.query("insert into private.erasure_candidate_lifecycle(candidate_id,company_id,generation,status,request_id) values($1,$2,1,'frozen',$3)", [f.candidate.id, a.companyId, randomUUID()]);
    await db.exec('commit');
    const ids = (await list()).map(r => r.applicationId);
    assert.ok(!ids.includes(f.application.id));
    assert.deepEqual(ids, await visible());
    await admin('update private.erasure_execution_config set restore_isolated=true where singleton');
    await assert.rejects(list(), error => error.code === 'PT409');
    await admin('update private.erasure_execution_config set restore_isolated=false where singleton');
  });

  await t.test('migracja tylko dodaje funkcję do odczytu; cofnięcie ją usuwa, a ponowne wykonanie działa', async () => {
    const describe = async () => (await admin(`select pg_get_userbyid(proowner) as owner,prosecdef,provolatile,proconfig,proacl::text acl,
      private.erasure_schema_signature() signature from pg_proc where oid=to_regprocedure($1)`, [SIGNATURE]))[0];
    const others = async () => (await admin("select count(*)::int n,md5(string_agg(oid::regprocedure::text||md5(prosrc)||coalesce(proacl::text,''),',' order by oid)) h from pg_proc where oid is distinct from to_regprocedure($1)", [SIGNATURE]))[0];
    const now = await describe(), rest = await others();
    const { signature, ...shape } = now;
    assert.deepEqual(shape, { owner: 'postgres', prosecdef: true, provolatile: 's', proconfig: ['search_path=""'], acl: '{postgres=X/postgres,authenticated=X/postgres}' });
    await db.exec(await sql(`rollbacks/${migration}_down.sql`));
    assert.equal(await describe(), undefined);
    assert.equal((await admin('select private.erasure_schema_signature() s'))[0].s, signature);
    await assert.rejects(list(), error => error.code === '42883', 'kod, który strona zna jako brak funkcji');
    await h.asAdmin();
    // Domyślne uprawnienia środowiska (jak w Supabase) nie zostają przy nowej funkcji.
    await db.exec('alter default privileges in schema public grant execute on functions to anon');
    await db.exec(await sql(`migrations/${migration}.sql`));
    assert.deepEqual(await describe(), now);
    assert.deepEqual(await others(), rest);
  });
});
