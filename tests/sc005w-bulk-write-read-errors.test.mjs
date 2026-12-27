import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeBulkUploadCore, createBulkBatchCore } from '../lib/cv-bulk-actions.ts';

// SC-005w (#837): a failed database read is not the same as missing data or missing access.
// Synthetic fixture only: a fake client records every call; it is NOT evidence of real RLS.
const COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RECRUITMENT = '11111111-1111-4111-8111-111111111111';
const BATCH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_BATCH = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const KEY = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const files = [{ name: 'a.pdf', kind: 'pdf', size: 10 }];

const NOT_CREATED = 'Nie utworzono paczki z powodu chwilowego błędu. Spróbuj ponownie.';
const NOT_CLOSED = 'Nie zamknięto wysyłania z powodu chwilowego błędu. Spróbuj ponownie.';
const NOT_FOUND = 'Nie znaleziono rekrutacji w tej firmie.';
const NO_ACCESS = 'Brak dostępu.';
const RAW = 'synthetic raw database message';

const statusOf = (id = BATCH) => ({ batch: { id, recruitment_id: RECRUITMENT, declared_files: 1, reserved_slots: 1 },
  items: [{ id: '99999999-9999-4999-8999-999999999999', position: 1, file_name: 'a.pdf', file_kind: 'pdf', application_id: null, group_key: null }] });

function harness({ recruitmentRead, statusRead } = {}) {
  const calls = { rpc: [], pumps: 0 };
  const client = {
    from() {
      const q = {
        select() { return q; },
        eq() { return q; },
        async maybeSingle() { return recruitmentRead ?? { data: { id: RECRUITMENT }, error: null }; },
      };
      return q;
    },
    async rpc(fn) {
      calls.rpc.push(fn);
      if (fn === 'cv_bulk_create_batch') return { data: { batch_id: BATCH, reserved_slots: 1, over_limit: 0 }, error: null };
      if (fn === 'cv_bulk_batch_status') return statusRead ?? { data: statusOf(), error: null };
      if (fn === 'cv_bulk_close_upload') return { data: 1, error: null };
      throw new Error(`unexpected rpc ${fn}`);
    },
  };
  const deps = {
    access: async () => ({ client, canEdit: true }),
    pump: async () => { calls.pumps++; },
    aiEnabled: () => true,
  };
  return { deps, calls };
}
const create = h => createBulkBatchCore(h.deps, COMPANY, RECRUITMENT, KEY, files);
const close = h => closeBulkUploadCore(h.deps, COMPANY, RECRUITMENT, BATCH);
const noWrites = (calls, rpc, name) => {
  assert.deepEqual(calls.rpc, rpc, `${name}: no create/close RPC`);
  assert.equal(calls.pumps, 0, `${name}: no pump`);
};

/** Temporary failures: with a code, with an empty one, without any; with and without data. */
function* failures(data) {
  for (const code of ['57014', 'PGRST003', '', undefined]) {
    for (const [label, value] of [['without data', null], ['with data', data]]) {
      const error = code === undefined ? { message: RAW } : { message: RAW, code };
      yield [`code ${JSON.stringify(code) ?? 'undefined'} ${label}`, { data: value, error }];
    }
  }
}

async function refused(run, options, sentence, rpc, name) {
  const h = harness(options);
  const result = await run(h);
  assert.deepEqual(result, { error: sentence }, name);
  assert.ok(!result.error.includes(RAW), `${name}: raw message stays server-side`);
  noWrites(h.calls, rpc, name);
}

test('create: a failed recruitment read says nothing was created, not that the recruitment is missing', async () => {
  for (const [name, recruitmentRead] of failures({ id: RECRUITMENT })) {
    await refused(create, { recruitmentRead }, NOT_CREATED, [], name);
  }
});

test('create: a missing recruitment keeps the present wording', async () => {
  await refused(create, { recruitmentRead: { data: null, error: null } }, NOT_FOUND, [], 'missing row');
});

test('close: a failed batch status read is not reported as missing access', async () => {
  for (const [name, statusRead] of failures(statusOf())) {
    await refused(close, { statusRead }, NOT_CLOSED, ['cv_bulk_batch_status'], name);
  }
});

test('close: no batch, no access and another batch keep "Brak dostępu."', async () => {
  for (const [name, statusRead] of [
    ['missing row', { data: null, error: null }],
    ['PT404', { data: null, error: { code: 'PT404', message: RAW } }],
    ['42501', { data: null, error: { code: '42501', message: RAW } }],
    ['another batch', { data: statusOf(OTHER_BATCH), error: null }],
  ]) {
    await refused(close, { statusRead }, NO_ACCESS, ['cv_bulk_batch_status'], name);
  }
});

test('close: a failed recruitment read is not reported as missing access', async () => {
  for (const [name, recruitmentRead] of failures({ id: RECRUITMENT })) {
    await refused(close, { recruitmentRead }, NOT_CLOSED, ['cv_bulk_batch_status'], name);
  }
});

test('close: a missing recruitment keeps "Brak dostępu."', async () => {
  await refused(close, { recruitmentRead: { data: null, error: null } }, NO_ACCESS, ['cv_bulk_batch_status'], 'missing row');
});

test('create and close still succeed when the reads work', async () => {
  const created = harness();
  const batch = await create(created);
  assert.equal(batch.error, undefined);
  assert.equal(batch.batchId, BATCH);
  assert.deepEqual(created.calls.rpc, ['cv_bulk_create_batch', 'cv_bulk_batch_status']);
  const closed = harness();
  assert.deepEqual(await close(closed), { released: 1 });
  assert.deepEqual(closed.calls.rpc, ['cv_bulk_batch_status', 'cv_bulk_close_upload']);
  assert.equal(closed.calls.pumps, 1);
});
