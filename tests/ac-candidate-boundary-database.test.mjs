import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionBoot, users } from './helpers/ac-session-fixture.mjs';

// SC-016t (ROADMAP R3, #338, audit gap L2), database half. An AC finalist is a candidate with no
// account. The only database identities a candidate-facing path can hold are `anon`, the competency
// broker role `competency_test_gateway`, or `authenticated` without membership of the company.
// None of them may read an `ac_*` table or call an `ac_*` function, even when a session with
// finalists, assessors and a submitted sheet exists. Native PostgreSQL, synthetic data only.
const denied = error => ['42501', 'PT404'].includes(error.code);
const rolesWithoutAc = ['anon', 'competency_test_gateway'];

test('SC-016t: anon, competency gateway and a non-member cannot read AC session data or assessor sheets', async t => {
 const e = await sessionBoot(t, { throughMigration: null }), { db, h, call } = e;
 const f1 = await e.finalist(), f2 = await e.finalist();
 const { sessionId, stages } = await e.plan(f1);
 await h.asUser(f1.owner);
 await e.addFinalist(sessionId, f1); await e.addFinalist(sessionId, f2);
 await e.setStatus(sessionId, 'open');
 const pair = await e.assign(sessionId, stages[0], f1);
 await e.submit(pair, [{ criterionIndex: 0, rating: 'meets', evidence: 'Syntetyczna obserwacja kryterium 1.', context: 'Etap sesji AC.' }]);
 // Positive control: the owner (staff) does read the session and the sheet, so a denial below is not an empty fixture.
 assert.ok(await e.read(sessionId));
 await h.asAdmin();
 const sheetRows = (await db.query('select count(*)::int n from private.ac_session_entries')).rows[0].n
  + (await db.query("select count(*)::int n from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='private' and c.relname like 'ac\\_%' and c.relkind in ('r','p')")).rows[0].n;
 assert.ok(sheetRows > 0, 'AC tables exist and the fixture is populated');

 const relations = (await db.query("select n.nspname||'.'||c.relname name from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relname like 'ac\\_%' and c.relkind in ('r','p','v','m','f') order by 1")).rows.map(r => r.name);
 const functions = (await db.query("select p.oid::regprocedure::text name from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.proname like 'ac\\_%' order by 1")).rows.map(r => r.name);
 assert.ok(relations.length >= 6 && functions.length >= 12, `catalog sees AC objects: ${relations.length} relations, ${functions.length} functions`);

 await t.test('catalog: no AC relation is selectable and no AC function executable by anon or the competency gateway', async () => {
  await h.asAdmin();
  for (const role of rolesWithoutAc) {
   assert.equal((await db.query('select 1 from pg_roles where rolname=$1', [role])).rowCount, 1, `${role} exists`);
   for (const name of relations) {
    assert.equal((await db.query("select has_table_privilege($1,$2::regclass,'select,insert,update,delete,truncate,references,trigger') v", [role, name])).rows[0].v, false, `${role} on ${name}`);
   }
   for (const name of functions) assert.equal((await db.query("select has_function_privilege($1,$2::regprocedure,'execute') v", [role, name])).rows[0].v, false, `${role} on ${name}`);
  }
  for (const name of relations.filter(name => name.startsWith('private.'))) {
   assert.equal((await db.query("select has_table_privilege('authenticated',$1::regclass,'select,insert,update,delete') v", [name])).rows[0].v, false, `authenticated on ${name}`);
  }
 });

 await t.test('actual statements: tables and RPCs are refused to anon and to the competency gateway', async () => {
  for (const role of rolesWithoutAc) {
   for (const name of relations) {
    await h.asAdmin(); await db.exec(`set role ${role}`);
    await assert.rejects(db.query(`select * from ${name} limit 1`), denied, `${role} select ${name}`);
   }
   for (const [name, args] of [['public.ac_session_read', [sessionId]], ['public.ac_session_find', [f1.recruitment.id]], ['public.ac_read_pair', [pair]]]) {
    await h.asAdmin(); await db.exec(`set role ${role}`);
    await assert.rejects(call(name, args), denied, `${role} ${name}`);
   }
  }
  await h.asAdmin();
 });

 await t.test('authenticated without company membership: no table read, no session, no sheet', async () => {
  const outsider = users.outsider;
  await h.asAdmin();
  assert.equal((await db.query('select count(*)::int n from public.company_members where user_id=$1', [outsider])).rows[0].n, 0, 'outsider is not a member of any company');
  for (const name of relations.filter(name => name.startsWith('private.'))) {
   await h.asUser(outsider);
   await assert.rejects(db.query(`select * from ${name} limit 1`), denied, name);
  }
  await h.asUser(outsider);
  await assert.rejects(call('public.ac_session_read', [sessionId]), denied, 'ac_session_read');
  await h.asUser(outsider);
  await assert.rejects(call('public.ac_read_pair', [pair]), denied, 'ac_read_pair');
  await h.asUser(outsider);
  assert.equal(await call('public.ac_session_find', [f1.recruitment.id]).catch(error => { assert.ok(denied(error), error.message); return null; }), null);
  await h.asUser(f1.owner);
  assert.ok(await e.read(sessionId), 'the staff owner still reads it');
 });
});
