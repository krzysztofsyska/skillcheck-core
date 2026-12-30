// Pilot-only bootstrap. No remote project names, credentials or URLs are accepted.
// The only writes are to a fresh loopback stack on the disposable GitHub runner.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function localConfig(status, env) {
  assert.equal(env.GITHUB_ACTIONS, 'true', 'GitHub Actions only');
  assert.equal(env.CI_DISPOSABLE_PREVIEW, 'yes', 'Explicit disposable runner required');
  assert.equal(env.SMOKE_BASE_URL, 'http://127.0.0.1:3000', 'Local application only');
  // CLI status can emit legacy or new key names; no arbitrary environment fallback.
  const api = new URL(status.API_URL ?? status.api?.url);
  const database = new URL(status.DB_URL ?? status.db?.url);
  assert.equal(api.origin, 'http://127.0.0.1:54321', 'Local Supabase HTTP only');
  assert.equal(api.pathname, '/');
  assert.ok(!api.username && !api.password && !api.search && !api.hash);
  assert.ok(['postgres:', 'postgresql:'].includes(database.protocol));
  assert.equal(database.hostname, '127.0.0.1');
  assert.equal(database.port, '54322');
  assert.equal(database.pathname, '/postgres');
  assert.equal(database.username, 'postgres');
  assert.ok(database.password && !database.search && !database.hash);
  const anon = status.ANON_KEY ?? status.PUBLISHABLE_KEY ?? status.auth?.anon_key ?? status.auth?.publishable_key;
  const admin = status.SERVICE_ROLE_KEY ?? status.SECRET_KEY ?? status.auth?.service_role_key ?? status.auth?.secret_key;
  assert.ok(typeof anon === 'string' && anon.length > 10 && !/[\r\n]/.test(anon), 'Local public key required');
  assert.ok(typeof admin === 'string' && admin.length > 10 && !/[\r\n]/.test(admin) && admin !== anon, 'Separate local admin key required');
  return { api: api.origin, database: database.href, anon, admin };
}

async function setup() {
  const config = localConfig(JSON.parse(await readFile(process.argv[2], 'utf8')), process.env);
  const { default: pg } = await import('pg');
  const { createClient } = await import('@supabase/supabase-js');
  const db = new pg.Client({ connectionString: config.database, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    assert.equal((await db.query('select count(*)::int n from public.companies')).rows[0].n, 0, 'Fresh local schema required');
    assert.equal((await db.query('select count(*)::int n from auth.users')).rows[0].n, 0, 'No copied user data allowed');
    const email = 'ci-smoke-' + randomUUID() + '@example.invalid';
    const password = 'Ci-' + randomBytes(24).toString('hex') + '!9';
    const supabase = createClient(config.api, config.admin, { auth: { autoRefreshToken: false, persistSession: false } });
    const created = await supabase.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ok(!created.error && created.data.user?.id, 'Local Auth user creation failed');
    const user = created.data.user.id;
    const [company, position, recruitment, candidate, application] = Array.from({ length: 5 }, () => randomUUID());
    await db.query('begin');
    await db.query('insert into public.companies(id,name,owner_id) values($1,$2,$3)', [company, 'Firma Testowa CI', user]);
    await db.query('insert into public.company_profiles(company_id) values($1)', [company]);
    await db.query("insert into public.positions(id,company_id,title,status) values($1,$2,'Stanowisko testowe','active')", [position, company]);
    await db.query("insert into public.recruitments(id,company_id,position_id,name,status,opened_at) values($1,$2,$3,'Rekrutacja testowa CI','open',now())", [recruitment, company, position]);
    await db.query("insert into public.candidates(id,company_id,first_name,last_name) values($1,$2,'Jan','Testowy')", [candidate, company]);
    await db.query("insert into public.applications(id,company_id,recruitment_id,candidate_id,status) values($1,$2,$3,$4,'in_progress')", [application, company, recruitment, candidate]);
    // Synthetic entitlement using the already-tested local fixture pattern; no provider, charge or offer publication.
    const { seedSyntheticPolicy } = await import('../tests/helpers/sc19-migration-fixture.mjs');
    await seedSyntheticPolicy(db);
    await db.query('select private.sc19_grant_paid($1,$2)', [company, 'ci-fixture-' + randomUUID()]);
    await db.query('commit');
    // Only the PUBLIC key and synthetic browser login are passed to later steps.
    assert.ok(process.env.GITHUB_ENV);
    console.log('::add-mask::' + password);
    await appendFile(process.env.GITHUB_ENV, Object.entries({
      NEXT_PUBLIC_SUPABASE_URL: config.api,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: config.anon,
      SMOKE_EMAIL: email, SMOKE_PASSWORD: password, SMOKE_COMPANY_ID: company,
      SMOKE_RECRUITMENT_ID: recruitment, SMOKE_CANDIDATE_ID: candidate, SMOKE_APPLICATION_ID: application,
    }).map(([key, value]) => key + '=' + value + '\n').join(''));
    console.log('Synthetic local Auth/company/recruitment/candidate/application fixture prepared.');
  } catch (error) {
    await db.query('rollback').catch(() => {});
    throw error;
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  setup().catch(error => {
    // All fixture data are synthetic. Do not emit connection strings or credential values.
    console.error('Local fixture setup failed:', error instanceof assert.AssertionError ? error.message : (error.code ?? error.name));
    process.exitCode = 1;
  });
}
