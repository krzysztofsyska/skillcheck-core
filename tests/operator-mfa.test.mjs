import test from 'node:test';
import assert from 'node:assert/strict';
import * as mfa from '../lib/operator-mfa.ts';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
const { operatorMfaState } = mfa;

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

const phone = { id: 'phone', factor_type: 'phone', status: 'verified', friendly_name: 'Prywatny telefon' };
const pending = { id: 'pending', factor_type: 'totp', status: 'unverified' };
const first = { id: 'first', factor_type: 'totp', status: 'verified', friendly_name: 'Praca' };
const second = { id: 'second', factor_type: 'totp', status: 'verified', friendly_name: 'Zapasowa' };
const factors = [phone, pending, first, second];

test('the choice lists only verified TOTP without leaking unsupported factor labels', () => {
  assert.deepEqual(mfa.operatorTotpChoices(factors), [
    { id: 'first', label: 'Aplikacja 1: Praca' },
    { id: 'second', label: 'Aplikacja 2: Zapasowa' },
  ]);
  assert.deepEqual(mfa.operatorTotpChoices([phone, pending]), []);
  assert.deepEqual(mfa.operatorTotpChoices([{ ...first, friendly_name: '  ' }]), [
    { id: 'first', label: 'Aplikacja 1' },
  ]);
});

test('enrolment, verification and explicit factor selection reject stale or ineligible factors', () => {
  for (const id of ['phone', 'foreign', 'pending', '', null]) {
    assert.equal(operatorTotpFactor('challenge', factors, id), null);
  }
  assert.equal(operatorTotpFactor('challenge', factors, 'first'), 'first');
  assert.equal(operatorTotpFactor('challenge', factors, 'second'), 'second');
  assert.equal(operatorTotpFactor('enroll', [pending], 'pending'), 'pending');
  assert.equal(operatorTotpFactor('enroll', factors, 'pending'), null, 'no late re-enrolment');
  assert.equal(mfa.operatorCanEnroll([]), true);
  assert.equal(mfa.operatorCanEnroll([pending]), true);
  assert.equal(mfa.operatorCanEnroll([phone, pending]), false, 'a verified non-TOTP factor is still registered');
  assert.equal(mfa.operatorCanEnroll([{ ...phone, status: 'unknown' }]), false);
  for (const state of ['verified', 'unavailable', 'not-operator']) assert.equal(operatorTotpFactor(state, factors, 'pending'), null);
});

function providerScenario(state, providers, error = null) {
  const path = fileURLToPath(new URL('../app/operator/weryfikacja/actions.ts', import.meta.url));
  const module = new Module(path);
  const calls = [];
  const mocks = {
    'next/navigation': { redirect: target => { throw Object.assign(new Error('redirect'), { target }); } },
    '../../../lib/operator-mfa': mfa,
    './access': { operatorMfaAccess: async () => ({ state, client: { auth: { mfa: {
      listFactors: async () => { calls.push('list'); return { data: { all: providers }, error }; },
      enroll: async () => { calls.push('enroll'); return { data: null, error: 'synthetic refusal' }; },
      challengeAndVerify: async args => { calls.push(args); return { data: { ok: true }, error: null }; },
    } } } }) },
  };
  const require = createRequire(path);
  module.require = id => Object.hasOwn(mocks, id) ? mocks[id] : require(id);
  module._compile(ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, path);
  return { calls, ...module.exports };
}

const verifyForm = (...ids) => {
  const form = new FormData();
  form.set('code', '012345');
  for (const id of ids) form.append('factor', id);
  return form;
};

test('challenge action targets the explicitly selected second device on the fresh provider list', async () => {
  const s = providerScenario('challenge', factors);
  await assert.rejects(s.verifyCode(null, verifyForm('second')), { target: '/operator/sales' });
  assert.deepEqual(s.calls, ['list', { factorId: 'second', code: '012345' }]);
});

test('challenge action never calls the provider with a missing, duplicate, foreign or freshly revoked selection', async () => {
  const s = providerScenario('challenge', [first, pending, phone]);
  for (const ids of [[], ['first', 'first'], ['foreign'], ['second'], ['phone'], ['pending']]) {
    const response = await s.verifyCode(null, verifyForm(...ids));
    assert.match(response.message, /Wybrana aplikacja nie jest dostępna/);
  }
  assert.deepEqual(s.calls, Array(6).fill('list'));
});

test('phone-only challenge and stale enrolment return recovery, not enrolment or challenge', async () => {
  const phoneOnly = providerScenario('challenge', [phone, pending]);
  assert.equal((await phoneOnly.verifyCode(null, verifyForm('phone'))).message, mfa.operatorTotpRecovery);
  assert.deepEqual(phoneOnly.calls, ['list']);

  const stale = providerScenario('enroll', [phone, pending]);
  assert.equal((await stale.startEnrolment()).message, mfa.operatorTotpRecovery);
  assert.equal((await stale.verifyCode(null, verifyForm('pending'))).message, mfa.operatorTotpRecovery);
  assert.deepEqual(stale.calls, ['list', 'list']);
});

test('provider failure does not expose errors and first setup can still verify its own pending TOTP', async () => {
  const failed = providerScenario('challenge', [first], { message: 'provider detail' });
  assert.doesNotMatch((await failed.verifyCode(null, verifyForm('first'))).message, /provider detail/);
  assert.deepEqual(failed.calls, ['list']);

  const enrolled = providerScenario('enroll', [pending]);
  await assert.rejects(enrolled.verifyCode(null, verifyForm('pending')), { target: '/operator/sales' });
  assert.deepEqual(enrolled.calls, ['list', { factorId: 'pending', code: '012345' }]);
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
