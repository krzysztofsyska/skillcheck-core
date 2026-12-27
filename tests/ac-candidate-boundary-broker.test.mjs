import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startCompetencyHttps, httpSession } from './helpers/competency-broker-harness.mjs';

// SC-016t (ROADMAP R3, issue #338, audit gap L2), broker half. The candidate-facing API is the SC-014-B3
// competency broker. It cannot run under `next start` (it needs a pinned HTTPS origin and a non-loopback
// gateway DSN), so the HTTP test of the Next app cannot prove the handler ran. This file runs the SAME enabled
// broker adapter used in production (createCompetencyGatewayRuntime) over real HTTPS against native PostgreSQL
// with the restricted gateway LOGIN, with a real candidate session. Synthetic data only.
// 503 is a failure here: a broker that is down would prove nothing, so every answer below must come from a
// broker that demonstrably works (positive control: inspect returns 200 for the same session).
const AC_LEAK = /ac_[a-z_]+|assessment[-_ ]center|AsesorPierwszy|AsesorDrugi|UzasadnienieUzgodnienia|criteria|submission_digest|assessor|reconcil/i;
const body = fields => JSON.stringify(fields);

test('SC-016t broker: a valid candidate session works, and AC-directed requests get nothing but refusals (never 5xx)', async t => {
  // The B3 harness reads SCREENING_TEST_DATABASE_URL; the AC database job provides the same disposable server as SC19_TEST_DATABASE_URL.
  process.env.SCREENING_TEST_DATABASE_URL ??= process.env.SC19_TEST_DATABASE_URL;
  const e = await startCompetencyHttps(t, { redis: false });
  const f = await e.seed(), grant = await e.issue(f), s = await httpSession(e, grant);
  const auth = { csrf: s.csrf, cookie: s.cookie };
  const positiveControl = async label => {
    const inspect = await e.request('inspect', auth);
    assert.equal(inspect.status, 200, `${label}: broker answers a valid candidate session (503 would mean no proof): ${inspect.raw}`);
    assert.deepEqual(Object.keys(inspect.data).sort(), ['durationMinutes', 'label', 'revisionId', 'state', 'version']);
    assert.doesNotMatch(inspect.raw, AC_LEAK, label);
    return inspect;
  };
  await positiveControl('before');
  const before = e.acquired;

  const attempts = [
    ['ac_session_read operation', 'ac_session_read', body({ operation: 'ac_session_read', session: randomUUID() })],
    ['ac_read_pair operation', 'inspect', body({ operation: 'ac_read_pair', pair: randomUUID() })],
    ['ac_find_pair operation', 'inspect', body({ operation: 'ac_find_pair', application: randomUUID(), definition: randomUUID() })],
    ['inspect with AC identifiers smuggled in', 'inspect', body({ operation: 'inspect', session: randomUUID(), recruitment: randomUUID(), application: randomUUID() })],
    ['rpc name as operation', 'rpc', body({ operation: 'rpc', name: 'ac_session_read', args: [randomUUID()] })],
    ['SQL-shaped operation', 'inspect', body({ operation: "inspect'; select * from private.ac_session_entries; --" })],
    ['no operation, AC fields only', 'inspect', body({ action: 'ac_session_read', session: randomUUID() })],
  ];
  for (const [label, operation, payload] of attempts) {
    const res = await e.request(operation, { ...auth, body: payload });
    assert.ok(res.status >= 400 && res.status < 500, `${label} -> ${res.status} (5xx, including 503, fails the test): ${res.raw}`);
    assert.doesNotMatch(res.raw, AC_LEAK, label);
    assert.doesNotMatch(JSON.stringify(res.headers), AC_LEAK, label);
    await positiveControl(`after "${label}"`);
  }
  assert.ok(e.acquired > before, 'the broker really reached the database for the control requests');

  // The candidate's own database role cannot name an AC object at all (the boundary is the role, not the app).
  const direct = await e.pool.connect();
  try {
    for (const statement of ['select * from private.ac_session_entries', 'select * from private.ac_sessions', 'select public.ac_session_read($1::uuid)']) {
      await assert.rejects(direct.query(statement, statement.includes('$1') ? [randomUUID()] : []), x => ['42501', '42P01', '42883'].includes(x.code), statement);
    }
  } finally { direct.release(true); }
});
