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
