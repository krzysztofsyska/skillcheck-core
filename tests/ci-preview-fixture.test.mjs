import test from 'node:test';
import assert from 'node:assert/strict';
import { localConfig } from '../scripts/ci-preview-fixture.mjs';

const env = { GITHUB_ACTIONS: 'true', CI_DISPOSABLE_PREVIEW: 'yes', SMOKE_BASE_URL: 'http://127.0.0.1:3000' };
const local = {
  API_URL: 'http://127.0.0.1:54321',
  DB_URL: 'postgresql://postgres:synthetic@127.0.0.1:54322/postgres',
  ANON_KEY: 'synthetic-anon-key',
  SERVICE_ROLE_KEY: 'synthetic-admin-key',
};
test('explicit fresh-runner settings accept only generated local connection parameters', () => {
  assert.equal(localConfig(local, env).api, 'http://127.0.0.1:54321');
  for (const key of Object.keys(env)) assert.throws(() => localConfig(local, { ...env, [key]: '' }));
});
test('refuses remote, alternate-port, credential-bearing, query and non-local targets', () => {
  for (const API_URL of ['https://production.example.invalid', 'http://127.0.0.1:80', 'http://user:pass@127.0.0.1:54321', 'http://127.0.0.1:54321?x=y'])
    assert.throws(() => localConfig({ ...local, API_URL }, env));
  for (const DB_URL of ['postgres://postgres:x@db.example.invalid:54322/postgres', 'postgres://postgres:x@127.0.0.1:5432/postgres', 'postgres://postgres:x@127.0.0.1:54322/other', 'postgres://postgres:x@127.0.0.1:54322/postgres?sslmode=disable'])
    assert.throws(() => localConfig({ ...local, DB_URL }, env));
});
test('requires separate valid single-line local keys, without environment fallback', () => {
  for (const change of [{ ANON_KEY: undefined }, { SERVICE_ROLE_KEY: undefined }, { ANON_KEY: 'injection\nBAD=value' }, { SERVICE_ROLE_KEY: local.ANON_KEY }])
    assert.throws(() => localConfig({ ...local, ...change }, env));
});
