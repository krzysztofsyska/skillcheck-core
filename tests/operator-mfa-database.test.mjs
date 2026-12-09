// #649: native disposable PostgreSQL in CI, with synthetic auth claims and data.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { activeBoot, users } from './helpers/competency-active-fixture.mjs';
import { ingestRetellWebhook } from '../lib/voice/retell-dispatch-ledger.ts';

const previous = '20261127170000_r7_competency_test_package_gate.sql';
const migration = '20261209095327_core_operator_mfa_database_gate';
const protectedReads = [
  ["select * from public.list_sales_leads()", 'sales_lead_forbidden'],
  ["select * from public.list_sales_leads_inbox()", 'sales_lead_forbidden'],
  ["select * from public.list_sales_pipeline()", 'sales_lead_forbidden'],
  ["select * from public.sc19_operator_package_policy()", 'sc19_operator_forbidden'],
  ["select * from public.sc021_operator_fx_rates()", 'sc19_operator_forbidden'],
  ["select * from public.r7_operator_voice_cost_cap()", 'sc19_operator_forbidden'],
];
const billingWrite = "select public.sc19_operator_set_package_policy('FREE', 1) v";
const routines = ['public.platform_operator_status()', 'private.is_platform_operator(uuid)',
  'public.grant_platform_operator(uuid)', 'public.revoke_platform_operator(uuid)'];
const helpers = ['private.has_platform_operator_role(uuid)', 'private.platform_operator_mfa_required()',
  'private.platform_operator_assurance_ok(uuid)'];
const roleStatus = 'select public.platform_operator_status() v';
const roleOf = 'select private.is_platform_operator($1) v';
const grant = 'select public.grant_platform_operator($1) v';
const revoke = 'select public.revoke_platform_operator($1) v';
const synthetic = '30000000-0000-4000-8000-000000000001';
const adc = '30000000-0000-4000-8000-000000000002';

test('Core #649 operator DB MFA: staged migration, enforcement, isolation, rollback', async t => {
  const env = await activeBoot(t, { throughMigration: previous });
  assert.ok(!env.embedded, 'Native PostgreSQL is required for the concurrent lock check');
  const { db, h } = env;
  const one = async (q, p = [], c = db) => (await c.query(q, p)).rows[0].v;
  const as = async (user, claims, client = db, role = 'authenticated') => {
    assert.ok(['authenticated', 'anon', 'retell_webhook'].includes(role));
    // Trust boundary of this synthetic PostgREST driver: claim settings are
    // populated by the harness, not supplied by an application's RPC input.
    await client.exec('reset role');
    await client.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [user || '', typeof claims === 'string' ? claims : JSON.stringify(claims ?? {})]);
    await client.exec('set role ' + role);
  };
  const roles = async () => (await db.query(
    'select user_id, revoked_at is null active from public.platform_operators order by user_id')).rows;
  const acl = async () => (await db.query(`
    select p.oid::int as oid, p.proowner::int as owner, p.proacl::text acl
    from pg_proc p where p.oid = any($1::regprocedure[]) order by p.oid`, [routines])).rows;
  const originalAcl = await acl();
  assert.equal(originalAcl.length, 4);
  const originalSignature = await one('select private.erasure_schema_signature() v');
  await db.query('insert into auth.users values($1),($2)', [synthetic, adc]);
  await db.query('insert into public.platform_operators(user_id) values($1)', [synthetic]);

  // Force broader default grants to prove the migration's explicit ACLs.
  await db.exec(`alter default privileges grant execute on functions to anon, authenticated;`);
  await db.exec(await readFile(new URL('../supabase/migrations/' + migration + '.sql', import.meta.url), 'utf8'));
  await db.exec(`alter default privileges revoke execute on functions from anon, authenticated;`);

  await t.test('installation is off, keeps function ACLs and erasure inventory, and exposes no new helpers', async () => {
    assert.equal(await one('select private.platform_operator_mfa_required() v'), false);
    assert.deepEqual(await acl(), originalAcl);
    assert.equal(await one('select private.erasure_schema_signature() v'), originalSignature);
    for (const helper of helpers) {
      for (const role of ['anon', 'authenticated', 'retell_webhook', 'competency_test_gateway']) {
        assert.equal(await one("select has_function_privilege($1,$2,'execute') v", [role, helper]), false, helper + '/' + role);
      }
    }
    await as(synthetic, { aal: 'aal1' });
    assert.equal(await one(roleStatus), true);
    assert.equal(await one(roleOf, [synthetic]), true);
    for (const [q] of protectedReads) await db.query(q);
    assert.equal(await one(grant, [adc]), 'ok');
    assert.equal(await one(revoke, [adc]), 'ok');
    await as(null, { aal: 'aal2' }, db, 'anon');
    await assert.rejects(db.query(roleStatus), { code: '42501' });
    await h.asAdmin();
  });

  // Simulate authenticated provider + separate activation in this test DB.
  // Never apply either fixture statement to a real/project PostgreSQL DB.
  await db.exec(`
    create function auth.jwt() returns jsonb language sql stable set search_path = '' as $$
      select nullif(pg_catalog.current_setting('request.jwt.claims', true),'')::jsonb;
    $$;
    create or replace function private.platform_operator_mfa_required()
    returns boolean language sql stable set search_path = '' as $$ select true; $$;
  `);

  await t.test('AAL1 and untrusted or unusable assurance never authorize the privileged read or write RPCs', async () => {
    for (const claims of [
      { aal: 'aal1' }, {}, { aal: 'aal3' }, { aal: 2 }, { aal: ['aal2'] },
      { aal: 'AAL2' }, { user_metadata: { aal: 'aal2' }, app_metadata: { aal: 'aal2' } }, ''
    ]) {
      await as(synthetic, claims);
      assert.equal(await one(roleStatus), true, 'role-only enrolment remains visible');
      assert.equal(await one(roleOf, [synthetic]), false);
      for (const [q, message] of protectedReads) await assert.rejects(db.query(q), { message });
      await assert.rejects(db.query(billingWrite), { message: 'sc19_operator_forbidden' });
      assert.equal(await one(grant, [adc]), 'sales_lead_forbidden');
      assert.equal(await one(revoke, [synthetic]), 'sales_lead_forbidden');
    }
    await as(synthetic, '{malformed');
    await assert.rejects(db.query(protectedReads[0][0]), { code: '22P02' });
    await as(null, { aal: 'aal2' });
    assert.equal(await one(roleStatus), false);
    assert.equal(await one(roleOf, [synthetic]), false);
    await h.asAdmin();
    assert.deepEqual(await roles(), [{ user_id: synthetic, active: true }, { user_id: adc, active: false }]);
  });

  await t.test('AAL2 permits only a still-active role; retained last-operator rule and later revocation', async () => {
    for (const user of [users.owner, adc]) {
      await as(user, { aal: 'aal2' });
      assert.equal(await one(roleStatus), false);
      assert.equal(await one(roleOf, [synthetic]), false, 'a different caller cannot borrow an operator id');
      for (const [q, message] of protectedReads) await assert.rejects(db.query(q), { message });
      assert.equal(await one(grant, [user]), 'sales_lead_forbidden');
    }
    await as(synthetic, { aal: 'aal2' });
    for (const [q] of protectedReads) await db.query(q);
    await db.exec('begin');
    try { assert.equal(await one(billingWrite), 1); }
    finally { await db.exec('rollback'); }
    assert.equal(await one(revoke, [synthetic]), 'sales_lead_last_operator');
    assert.equal(await one(grant, [adc]), 'ok');
    await as(adc, { aal: 'aal2' });
    assert.equal(await one(roleStatus), true);
    assert.equal(await one(revoke, [synthetic]), 'ok');
    await as(synthetic, { aal: 'aal2' });
    assert.equal(await one(roleStatus), false, 'old AAL2 no longer authorizes a revoked operator');
    assert.equal(await one(revoke, [adc]), 'sales_lead_forbidden');
    await as(adc, { aal: 'aal2' });
    assert.equal(await one(revoke, [adc]), 'sales_lead_last_operator');
    await h.asAdmin();
  });

  await t.test('both role mutation RPCs still wait on the same lock', async () => {
    const holder = await env.connect();
    const contender = await env.connect();
    await holder.exec('begin; select pg_advisory_xact_lock(6105,1)');
    try {
      await as(adc, { aal: 'aal2' }, contender);
      await contender.exec("set lock_timeout='150ms'");
      await assert.rejects(contender.query(grant, [synthetic]), { code: '55P03' });
      await assert.rejects(contender.query(revoke, [adc]), { code: '55P03' });
    } finally { await holder.exec('rollback'); }
    assert.equal(await one(revoke, [adc], contender), 'sales_lead_last_operator');
  });

  await t.test('client and candidate complete the manual sample without operator MFA', async () => {
    await as(users.owner, { aal: 'aal1' });
    assert.equal(await one(roleStatus), false);
    const out = await env.submitted({ owner: users.owner });
    assert.ok(out.receipt, 'candidate gateway accepted a synthetic response with no operator account');
    await as(users.owner, { aal: 'aal1' });
    assert.equal(await one('select count(*)::int v from public.applications where id=$1', [out.f.application.id]), 1);
    await as(users.otherOwner, { aal: 'aal1' });
    assert.equal(await one('select count(*)::int v from public.applications where id=$1', [out.f.application.id]), 0);
    await h.asAdmin();
  });

  await t.test('Retell server identity without a user JWT still processes a synthetic webhook delivery', async () => {
    const now = Date.now(), key = 'key_synthetic_webhook_0123456789', agentId = 'agent_1234567890abcdef';
    const raw = Buffer.from(JSON.stringify({ event: 'call_started', call: {
      call_type: 'phone_call', direction: 'outbound', call_id: 'call_synthetic_unknown', agent_id: agentId, agent_version: 2,
      start_timestamp: now - 30_000,
    } }));
    const signature = 'v=' + now + ',d=' + createHmac('sha256', key)
      .update(Buffer.concat([raw, Buffer.from(String(now))])).digest('hex');
    await as(null, {}, db, 'retell_webhook');
    assert.deepEqual(await ingestRetellWebhook(db, raw, signature, { webhookKey: key, agentId, agentVersion: 2 }, now),
      { outcome: 'uncorrelated' }, 'the dedicated integration reaches its expected business outcome');
    await assert.rejects(db.query(roleStatus), { code: '42501' });
    await h.asAdmin();
  });

  await t.test('rollback restores original active-role access without changing grants or role data', async () => {
    const before = await roles();
    await db.exec(await readFile(new URL('../supabase/rollbacks/' + migration + '_down.sql', import.meta.url), 'utf8'));
    assert.deepEqual(await acl(), originalAcl);
    assert.equal(await one('select private.erasure_schema_signature() v'), originalSignature);
    assert.deepEqual(await roles(), before);
    for (const helper of helpers) assert.equal(await one('select to_regprocedure($1) v', [helper]), null);
    await as(adc, { aal: 'aal1' });
    assert.equal(await one(roleStatus), true);
    assert.equal(await one(roleOf, [adc]), true);
    await db.query(protectedReads[0][0]);
  });
});
