import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { previewSmokeAttemptLimit, previewSmokeConnectionString, previewSmokeFixtureIds, previewSmokePassed, previewSmokeRunnerCompleted } from '../scripts/preview-ai-smoke-guard.mjs';

const read = name => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');

test('background pump: main-only schedule, one secret, no write permissions', () => {
  const yml = read('cv-bulk-pump.yml');
  const triggers = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'));
  assert.match(triggers, /schedule:\n\s+- cron: '\*\/5 \* \* \* \*'/);
  assert.doesNotMatch(triggers, /push|pull_request|workflow_run/);
  assert.match(yml, /if: github\.ref == 'refs\/heads\/main'/);
  assert.match(yml, /^permissions: \{\}$/m);
  assert.equal(yml.match(/secrets\./g).length, 1);
  assert.match(yml, /APP_URL: https:\/\/skillcheck\.pl$/m);
  assert.doesNotMatch(yml, /uses:/, 'no third-party actions');
});

test('preview AI smoke: dispatches only on integration, with protected environment and pinned revision', () => {
  const yml = read('preview-ai-smoke.yml');
  const triggers = yml.slice(yml.indexOf('\non:'), yml.indexOf('\npermissions:'));
  assert.match(triggers, /workflow_dispatch:/);
  assert.doesNotMatch(triggers, /push|pull_request|schedule/);
  assert.match(yml, /if: github\.ref == 'refs\/heads\/integration'/);
  assert.match(yml, /environment: preview-ai-smoke/);
  assert.match(yml, /ref: \$\{\{ needs\.preflight\.outputs\.trusted_sha \}\}/);
  assert.match(yml, /MAX_ATTEMPTS: '10'/);
  assert.match(yml, /persist-credentials: false/);
  for (const [, ref] of yml.matchAll(/uses: [^@\s]+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
  const script = readFileSync(new URL('../scripts/preview-ai-smoke.mjs', import.meta.url), 'utf8');
  assert.match(script, /c\.name like 'Firma Testowa%'/);
  assert.match(yml, /FIXTURE_ATTEMPT_IDS: \$\{\{ inputs\.fixture_attempt_ids \}\}/);
  assert.match(script, /t\.id = any\(\$1::uuid\[\]\)/);
  assert.match(script, /limit \$2`, \[requested, max\]/);
  assert.match(script, /attempts\.length !== requested\.length/);
  assert.match(script, /!previewSmokeRunnerCompleted\(result\)\) failed\+\+/);
  assert.match(script, /previewSmokePassed\(requested\.length, summary, failed\)/);
  assert.match(script, /rejectUnauthorized: true/);
  assert.doesNotMatch(script, /input_cv_text_snapshot|source_text|redacted_text/, 'never logs CV text');
});

test('preview AI smoke: database URL is bound to the exact preview project, with no overrides', () => {
  const ref = 'orbyscrupgnupifzlqxp';
  const direct = 'postgresql://postgres:test@db.' + ref + '.supabase.co:5432/postgres';
  const pool = 'postgres://postgres.' + ref + ':test@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
  assert.equal(previewSmokeConnectionString(direct + '?sslmode=require'), direct);
  assert.equal(previewSmokeConnectionString(pool), pool);
  for (const bad of [undefined, direct.replace('db.' + ref, 'db.wsvjawuikxfzjyivxgsu') + '?ref=' + ref,
    direct.replace('.supabase.co:', '.supabase.co.example:'), direct + '?host=example.com', direct + '#fragment',
    direct + '?sslmode=require&sslmode=verify-full', direct.replace(':5432/', ':6543/'),
    pool.replace('postgres.' + ref, 'postgres.wsvjawuikxfzjyivxgsu'), pool.replace('aws-0-eu-west-1', 'untrusted')]) {
    assert.throws(() => previewSmokeConnectionString(bad), /not a supported skillcheck-preview database URL/);
  }
});

test('preview AI smoke: at most 10 attempts even if configured above the ceiling', () => {
  for (const [raw, want] of [[undefined, 10], ['1', 1], ['9', 9], ['10', 10], ['20', 10]]) assert.equal(previewSmokeAttemptLimit(raw), want);
  for (const raw of ['', '0', '-1', '1.5', 'Infinity', '9007199254740992']) assert.throws(() => previewSmokeAttemptLimit(raw));
});

test('preview AI smoke: explicitly seeded non-empty fixture; all attempts must complete', () => {
  const a = '00000000-0000-4000-8000-000000000001', b = '00000000-0000-4000-8000-000000000002';
  assert.deepEqual(previewSmokeFixtureIds(a + ', ' + b, 2), [a, b]);
  for (const raw of [undefined, '', a + ',' + a, 'not a uuid', a + ',' + b + ',' + a]) {
    assert.throws(() => previewSmokeFixtureIds(raw, 2));
  }
  assert.equal(previewSmokeRunnerCompleted({status: 'completed'}), true);
  for (const status of ['duplicate', 'claim_failed', 'abandoned', 'failed', 'disabled']) {
    assert.equal(previewSmokeRunnerCompleted({status}), false);
  }
  assert.equal(previewSmokePassed(2, {completed: 2, failed: 0}, 0), true);
  assert.equal(previewSmokePassed(0, {completed: 0, failed: 0}, 0), false);
  assert.equal(previewSmokePassed(2, {completed: 1, failed: 0}, 0), false);
  assert.equal(previewSmokePassed(2, {completed: 1, failed: 1}, 0), false);
  assert.equal(previewSmokePassed(2, {completed: 2, failed: 0}, 1), false);
});
