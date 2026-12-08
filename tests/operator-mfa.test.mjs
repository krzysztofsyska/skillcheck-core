import test from 'node:test';
import assert from 'node:assert/strict';
import { operatorMfaState } from '../lib/operator-mfa.ts';

const result = data => async () => ({ error: null, data });
const errorWithData = data => async () => ({ error: new Error('test provider error'), data });

for (const [currentLevel, nextLevel, expected] of [
  ['aal1', 'aal1', 'enroll'],
  ['aal1', 'aal2', 'challenge'],
  ['aal2', 'aal2', 'verified'],
  ['aal2', 'aal1', 'unavailable'],
  [null, 'aal2', 'unavailable'],
  ['unknown', 'aal2', 'unavailable'],
  ['aal2', null, 'unavailable'],
]) {
  test(`active operator ${currentLevel}/${nextLevel} -> ${expected}`, async () => {
    assert.equal(await operatorMfaState(result(true), result({ currentLevel, nextLevel })), expected);
  });
}

test('absent or revoked operator never reads authenticator status', async () => {
  let reads = 0;
  const assurance = async () => { reads++; return { data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null }; };
  assert.equal(await operatorMfaState(result(false), assurance), 'not-operator');
  assert.equal(await operatorMfaState(errorWithData(true), assurance), 'unavailable');
  assert.equal(await operatorMfaState(result(null), assurance), 'unavailable');
  assert.equal(reads, 0);
});

test('authenticator error takes precedence over concurrently returned AAL2', async () => {
  assert.equal(await operatorMfaState(result(true), errorWithData({ currentLevel: 'aal2', nextLevel: 'aal2' })), 'unavailable');
});

test('unexpected provider throws fail closed without leaking error text', async () => {
  const fail = async () => { throw new Error('private data'); };
  assert.equal(await operatorMfaState(fail, result(null)), 'unavailable');
  assert.equal(await operatorMfaState(result(true), fail), 'unavailable');
});

import { operatorMfaPreviewEnabled, operatorTotpCode, operatorTotpFactor } from '../lib/operator-mfa.ts';
import { readFileSync } from 'node:fs';

test('2FA draft can only be enabled in explicit Preview or local development', () => {
  const cases = [
    [{}, false], [{ VERCEL_ENV: 'preview' }, false],
    [{ OPERATOR_MFA_PREVIEW: 'true', VERCEL_ENV: 'preview' }, true],
    [{ OPERATOR_MFA_PREVIEW: 'true', NODE_ENV: 'development' }, true],
    [{ OPERATOR_MFA_PREVIEW: 'true', VERCEL_ENV: 'production', NODE_ENV: 'development' }, false],
    [{ OPERATOR_MFA_PREVIEW: 'true', NODE_ENV: 'production' }, false],
  ];
  for (const [env, expected] of cases) assert.equal(operatorMfaPreviewEnabled(env), expected);
});

test('accepts a six-digit TOTP as text, preserving leading zeros', () => {
  assert.equal(operatorTotpCode(' 012345 '), '012345');
  for (const code of [123456, '12345', '12-345', '1234567', '', null]) assert.equal(operatorTotpCode(code), null);
});

test('enrollment and sign-in use only eligible TOTP factors from the current user', () => {
  const factors = [
    { id: 'phone', factor_type: 'phone', status: 'verified' },
    { id: 'pending', factor_type: 'totp', status: 'unverified' },
    { id: 'active', factor_type: 'totp', status: 'verified' },
  ];
  assert.equal(operatorTotpFactor('challenge', factors, 'foreign'), 'active');
  assert.equal(operatorTotpFactor('enroll', factors, 'pending'), 'pending');
  for (const id of ['phone', 'foreign', 'active', null]) assert.equal(operatorTotpFactor('enroll', factors, id), null);
  for (const state of ['verified', 'unavailable', 'not-operator']) assert.equal(operatorTotpFactor(state, factors, 'pending'), null);
});

test('existing operator entry points use a server guard, not only the UI', () => {
  for (const path of ['sales/page.tsx','sales/[id]/page.tsx','leads/page.tsx','billing/page.tsx','fakturownia/page.tsx','ai-costs/page.tsx','pricing/access.ts',
    'sales/actions.ts','leads/actions.ts','ai-costs/actions.ts','billing/actions.ts','billing/catalog-order-actions.ts']) {
    assert.match(readFileSync(new URL('../app/operator/' + path, import.meta.url), 'utf8'), /await salesOperator\(\)/, path);
  }
  for (const path of ['page.tsx','actions.ts']) {
    assert.match(readFileSync(new URL('../app/operator/weryfikacja/' + path, import.meta.url), 'utf8'), /await operatorMfaAccess\(\)/, path);
  }
});
