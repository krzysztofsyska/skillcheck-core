import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as bulk from '../lib/cv-bulk.ts';
import * as bulkClose from '../lib/cv-bulk-close.ts';
import { bulkProgressCore, closeBulkUploadCore, createBulkBatchCore } from '../lib/cv-bulk-actions.ts';

// Synthetic fixture only: a fake client records every call. This proves the action's own
// ordering and refusals; it is NOT evidence of real RLS (that lives in the database tests).
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RA = '11111111-1111-4111-8111-111111111111';   // recruitment of company A
const RB = '22222222-2222-4222-8222-222222222222';   // recruitment of company B
const BATCH_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', BATCH_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const KEY = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const files = [{ name: 'a.pdf', kind: 'pdf', size: 10 }];
const recruitments = [{ id: RA, company_id: A }, { id: RB, company_id: B }];
const batches = { [BATCH_A]: RA, [BATCH_B]: RB };
const ITEM = '99999999-9999-4999-8999-999999999999';
const statusOf = id => ({ batch: { id, recruitment_id: batches[id], declared_files: 1, reserved_slots: 1 },
  items: [{ id: ITEM, position: 1, file_name: 'a.pdf', file_kind: 'pdf', application_id: null, group_key: null }] });

function harness({ canEdit = true, aiEnabled = true, rpcErrors = {}, selectError = false, rpcData = {} } = {}) {
  const calls = { rpc: [], mutations: 0, pumps: 0, selects: [] };
  const client = {
    from(table) {
      const filters = {};
      const q = {
        select() { return q; },
        eq(k, v) { filters[k] = v; return q; },
        async maybeSingle() {
          calls.selects.push({ table, ...filters });
          if (selectError) return { data: null, error: { message: 'boom' } };
          return { data: recruitments.find(r => r.id === filters.id && r.company_id === filters.company_id) ?? null, error: null };
        },
      };
      return q;
    },
    async rpc(fn, args) {
      calls.rpc.push(fn);
      if (fn === 'cv_bulk_create_batch' || fn === 'cv_bulk_close_upload') calls.mutations++;
      if (rpcErrors[fn]) return { data: null, error: typeof rpcErrors[fn] === 'string' ? { message: rpcErrors[fn] } : rpcErrors[fn] };
      if (fn in rpcData) return { data: typeof rpcData[fn] === 'function' ? rpcData[fn](args) : rpcData[fn], error: null };
      if (fn === 'cv_bulk_create_batch') return { data: { batch_id: BATCH_A, reserved_slots: 1, over_limit: 0 }, error: null };
      if (fn === 'cv_bulk_batch_status') return { data: batches[args.target_batch] ? statusOf(args.target_batch) : null, error: null };
      if (fn === 'cv_bulk_close_upload') return { data: 0, error: null };
      throw new Error(`unexpected rpc ${fn}`);
    },
  };
  const deps = {
    access: async companyId => { calls.access = (calls.access ?? 0) + 1; calls.company = companyId; return { client, canEdit }; },
    pump: async () => { calls.pumps++; },
    aiEnabled: () => aiEnabled,
  };
  return { deps, calls };
}
const noEffects = c => { assert.equal(c.mutations, 0, 'no create/close RPC'); assert.equal(c.pumps, 0, 'no pump'); };

test('create: company A URL with company B recruitment is refused before reserve', async () => {
  const { deps, calls } = harness();
  const r = await createBulkBatchCore(deps, A, RB, KEY, files);
  assert.ok(r.error); assert.equal(r.batchId, undefined);
  noEffects(calls); assert.deepEqual(calls.rpc, []);
});

test('create: read-only, AI off, bad UUIDs, query error all refuse with zero mutations', async () => {
  for (const [name, h, args] of [
    ['read-only', { canEdit: false }, [A, RA, KEY]],
    ['ai off', { aiEnabled: false }, [A, RA, KEY]],
    ['bad recruitment uuid', {}, [A, 'nope', KEY]],
    ['bad request key', {}, [A, RA, 'nope']],
    ['recruitment query error', { selectError: true }, [A, RA, KEY]],
  ]) {
    const { deps, calls } = harness(h);
    const r = await createBulkBatchCore(deps, ...args, files);
    assert.ok(r.error, name); noEffects(calls); assert.deepEqual(calls.rpc, [], name);
  }
});

test('create: invalid file list is refused before the reserve RPC', async () => {
  const { deps, calls } = harness();
  const r = await createBulkBatchCore(deps, A, RA, KEY, []);
  assert.ok(r.error); noEffects(calls);
});

test('create: RPC failure, malformed id and mismatched status never report success', async () => {
  for (const h of [
    { rpcErrors: { cv_bulk_create_batch: 'cv_bulk_recruitment_closed' } },
    { rpcErrors: { cv_bulk_create_batch: 'other' } },
    { rpcData: { cv_bulk_create_batch: { batch_id: 'not-a-uuid', reserved_slots: 1, over_limit: 0 } } },
    { rpcData: { cv_bulk_create_batch: [] } },
    { rpcErrors: { cv_bulk_batch_status: 'down' } },
    { rpcData: { cv_bulk_batch_status: statusOf(BATCH_B) } },   // status of another company's batch
  ]) {
    const { deps, calls } = harness(h);
    const r = await createBulkBatchCore(deps, A, RA, KEY, files);
    assert.ok(r.error); assert.equal(r.batchId, undefined); assert.equal(calls.pumps, 0);
  }
});

test('create: valid A/A path reserves exactly once and returns the verified batch', async () => {
  const { deps, calls } = harness();
  const r = await createBulkBatchCore(deps, A, RA, KEY, files);
  assert.equal(r.error, undefined); assert.equal(r.batchId, BATCH_A); assert.equal(r.reserved, 1);
  assert.equal(calls.mutations, 1);
  assert.deepEqual(calls.rpc, ['cv_bulk_create_batch', 'cv_bulk_batch_status']);
  assert.equal(calls.pumps, 0, 'creating a batch does not pump');
});

const NOT_CLOSED = 'Nie zamknięto wysyłania z powodu chwilowego błędu. Spróbuj ponownie.';
test('close: foreign batch, foreign recruitment, bad ids, read-only, errors → refused before close/pump', async () => {
  for (const [name, h, args, error = 'Brak dostępu.'] of [
    ['batch of B via A/RA', {}, [A, RA, BATCH_B]],
    ['recruitment of B via company A', {}, [A, RB, BATCH_B]],
    ['A batch under B recruitment', {}, [A, RB, BATCH_A]],
    ['unknown batch', {}, [A, RA, 'ffffffff-ffff-4fff-8fff-ffffffffffff']],
    ['bad batch uuid', {}, [A, RA, 'x']],
    ['bad recruitment uuid', {}, [A, 'x', BATCH_A]],
    ['read-only', { canEdit: false }, [A, RA, BATCH_A]],
    ['status rpc error', { rpcErrors: { cv_bulk_batch_status: 'down' } }, [A, RA, BATCH_A], NOT_CLOSED],
    ['company query error', { selectError: true }, [A, RA, BATCH_A], NOT_CLOSED],
  ]) {
    const { deps, calls } = harness(h);
    const r = await closeBulkUploadCore(deps, ...args);
    assert.deepEqual(r, { error }, name); noEffects(calls);
  }
});

test('close: bad RPC result is an error and does not pump; valid path closes and pumps once', async () => {
  for (const bad of [null, -1, 1.5, 'x']) {
    const { deps, calls } = harness({ rpcData: { cv_bulk_close_upload: bad } });
    const r = await closeBulkUploadCore(deps, A, RA, BATCH_A);
    assert.ok(r.error); assert.equal(calls.pumps, 0);
  }
  const bad = harness({ rpcErrors: { cv_bulk_close_upload: 'x' } });
  assert.ok((await closeBulkUploadCore(bad.deps, A, RA, BATCH_A)).error); assert.equal(bad.calls.pumps, 0);
  const ok = harness({ rpcData: { cv_bulk_close_upload: 3 } });
  assert.deepEqual(await closeBulkUploadCore(ok.deps, A, RA, BATCH_A), { released: 3 });
  assert.equal(ok.calls.mutations, 1); assert.equal(ok.calls.pumps, 1);
});

test('poll: foreign/invalid/failed lookups return null with zero pumps', async () => {
  for (const [name, h, args] of [
    ['batch of B via A/RA', {}, [A, RA, BATCH_B]],
    ['recruitment of B via company A', {}, [A, RB, BATCH_B]],
    ['unknown batch', {}, [A, RA, 'ffffffff-ffff-4fff-8fff-ffffffffffff']],
    ['bad uuid', {}, [A, RA, 'x']],
    ['status error', { rpcErrors: { cv_bulk_batch_status: 'down' } }, [A, RA, BATCH_A]],
    ['company query error', { selectError: true }, [A, RA, BATCH_A]],
  ]) {
    const { deps, calls } = harness(h);
    assert.equal(await bulkProgressCore(deps, ...args), null, name); noEffects(calls);
  }
});

test('poll: recruiter A/A pumps exactly once; read-only viewer reads without pumping', async () => {
  const rec = harness();
  const r = await bulkProgressCore(rec.deps, A, RA, BATCH_A);
  assert.equal(r.batch.id, BATCH_A); assert.equal(rec.calls.pumps, 1); assert.equal(rec.calls.mutations, 0);
  const view = harness({ canEdit: false });
  const v = await bulkProgressCore(view.deps, A, RA, BATCH_A);
  assert.equal(v.batch.id, BATCH_A); assert.equal(view.calls.pumps, 0);
});

test('poll: a pump that throws does not break the status; a post-pump status of another batch is refused', async () => {
  const { deps } = harness();
  deps.pump = async () => { throw new Error('pump down'); };
  assert.equal((await bulkProgressCore(deps, A, RA, BATCH_A)).batch.id, BATCH_A);
  let n = 0;
  const swapped = harness({ rpcData: { cv_bulk_batch_status: () => (++n === 1 ? statusOf(BATCH_A) : statusOf(BATCH_B)) } });
  assert.equal(await bulkProgressCore(swapped.deps, A, RA, BATCH_A), null);
});

// SC-005at (#1044): after an unknown result the batch may exist with package slots reserved. Only a second click in the
// same window (same request key) resumes it, so no message may deny the batch or ask for a refresh.
const RAW = 'synthetic raw database message';
const UNKNOWN = 'Nie wiemy, czy paczka została utworzona. Nie odświeżaj strony i nie wybieraj plików ponownie. '
  + 'Kliknij „Rozpocznij przetwarzanie” jeszcze raz — jeśli paczka już powstała, zostanie wznowiona ta sama.';
const unknown = { error: UNKNOWN, unknown: true };
const later = text => ({ error: `${text} ${UNKNOWN}`, unknown: true });
const REFUSED = 'Nie udało się utworzyć paczki. Odśwież stronę i spróbuj ponownie.';
const CLOSED = 'Rekrutacja jest wstrzymana lub zamknięta albo stanowisko jest w archiwum.';
const NOT_CREATED = 'Nie utworzono paczki z powodu chwilowego błędu. Spróbuj ponownie.';
const NOT_PREPARED = 'Nie udało się przygotować wysyłania. Spróbuj ponownie — paczka zostanie wznowiona.';
const AI_OFF = 'Analiza AI jest teraz wyłączona, więc nie można wgrać paczki CV.';
const createError = (code, message = RAW) => ({ rpcErrors: { cv_bulk_create_batch: { message, code } } });
const lost = createError('');

for (const code of [undefined, '', '08006', '40003', 'PGRST003', 'XX000', 'PT500']) {
  test(`create: an error that is not a refusal (${code}) is an unknown result, sent once`, async () => {
    for (const earlier of [false, true]) {
      const { deps, calls } = harness(createError(code));
      assert.deepEqual(await createBulkBatchCore(deps, A, RA, KEY, files, earlier), unknown);
      assert.deepEqual(calls.rpc, ['cv_bulk_create_batch'], 'no automatic retry');
    }
  });
}

// 42501, 22023, PT404, 55000 and PT409 are raised by the function itself; the rest by the database or its API.
test('create: refusals keep the present text on the first attempt and mention the earlier one after an unknown result', async () => {
  const cases = ['42501', '22023', 'PT404', 'PT409', '55000', '55P03', '23514', '22P02', '57014', 'P0001', '40001', '40P01', 'PGRST202']
    .map(code => [createError(code), REFUSED, 'Ta ponowna próba została odrzucona i nic nie zapisała.']);
  cases.push([createError('55000', 'cv_bulk_recruitment_closed'), CLOSED, CLOSED]);
  for (const [options, first, after] of cases) {
    const name = JSON.stringify(options);
    assert.deepEqual(await createBulkBatchCore(harness(options).deps, A, RA, KEY, files), { error: first }, name);
    assert.deepEqual(await createBulkBatchCore(harness(options).deps, A, RA, KEY, files, true), later(after), name);
  }
});

test('create: exits before the write keep the present text first and never deny the batch after an unknown result', async () => {
  for (const [options, recruitment, list, first, after] of [
    [{ canEdit: false }, RA, files, 'Masz dostęp tylko do odczytu.', later('Masz dostęp tylko do odczytu.')],
    [{ aiEnabled: false }, RA, files, bulk.bulkIntakeBlocked(false), later(AI_OFF)],
    [{}, 'nope', files, 'Odśwież stronę i spróbuj ponownie.', unknown],
    [{ selectError: true }, RA, files, NOT_CREATED, unknown],
    [{}, RB, files, 'Nie znaleziono rekrutacji w tej firmie.', later('Nie znaleziono rekrutacji w tej firmie.')],
    [{}, RA, [], 'Wybierz co najmniej jeden plik CV.', later('Wybierz co najmniej jeden plik CV.')],
  ]) {
    for (const [earlier, expected] of [[false, { error: first }], [true, after]]) {
      const { deps, calls } = harness(options);
      assert.deepEqual(await createBulkBatchCore(deps, A, recruitment, KEY, list, earlier), expected, first);
      noEffects(calls);
    }
  }
});

test('create: a batch that was created but not verified keeps its text and is remembered', async () => {
  for (const options of [{ rpcErrors: { cv_bulk_batch_status: 'down' } }, { rpcData: { cv_bulk_create_batch: null } }]) {
    assert.deepEqual(await createBulkBatchCore(harness(options).deps, A, RA, KEY, files), { error: NOT_PREPARED, unknown: true });
  }
});

// The real uploader with kept hook state; `steps` are the database states of successive clicks ('lost': no response).
function uploader(steps) {
  const file = fileURLToPath(new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/uploader.tsx', import.meta.url));
  const cells = [], sent = [], pushed = [];
  let at = 0;
  const cell = make => { const i = at++; if (!(i in cells)) cells[i] = make(); return i; };
  const mocks = {
    react: {
      useState: initial => { const i = cell(() => initial); return [cells[i], value => { cells[i] = value; }]; },
      useRef: current => cells[cell(() => ({ current }))],
    },
    'next/link': { __esModule: true, default: () => null },
    'next/navigation': { useRouter: () => ({ push: href => pushed.push(href) }) },
    '../../../../../../lib/cv-bulk': bulk, '../../../../../../lib/cv-bulk-close': bulkClose,
    './actions': { closeBulkUpload: async () => ({}), createBulkBatch: async (...args) => {
      const step = steps[sent.length];
      sent.push(args[2]);
      if (step === 'lost') throw new TypeError(RAW);
      return createBulkBatchCore(harness(step).deps, ...args);
    } },
  };
  const mod = new Module(file), real = createRequire(file);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : real(id));
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
  const find = (node, match) => Array.isArray(node) ? node.map(child => find(child, match)).find(Boolean)
    : !node?.props ? undefined : match(node) ? node : find(node.props.children, match);
  const get = match => { at = 0; return find(mod.exports.BulkUploader({ companyId: A, recruitmentId: RA, recruitmentName: 'Syntetyczna',
    available: 5, maxFiles: 10, maxFileBytes: 1000, billingHref: '/billing' }), match); };
  return {
    sent, pushed,
    pick: () => get(n => n.props.type === 'file').props.onChange({ target: { files: [new File(['synthetic1'], 'a.pdf')] } }),
    click: () => get(n => n.type === 'button').props.onClick(),
    alert: () => get(n => n.props.role === 'alert')?.props.children,
  };
}

test('uploader: after a lost action every later message keeps the unknown result and the same key, until the batch resumes', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  const steps = ['lost', { selectError: true }, createError('PT404'), createError('55000', 'cv_bulk_recruitment_closed'), {}];
  const page = uploader(steps), shown = [];
  await page.pick();
  for (let i = 0; i < steps.length; i++) { await page.click(); if (i < steps.length - 1) shown.push(page.alert()); }
  assert.deepEqual(shown, [UNKNOWN, UNKNOWN, later('Ta ponowna próba została odrzucona i nic nie zapisała.').error, later(CLOSED).error]);
  assert.equal(page.sent.length, steps.length, 'one request per click');
  assert.equal(new Set(page.sent).size, 1, 'the same request key');
  assert.deepEqual(page.pushed, [`/dashboard/${A}/recruitments/${RA}/bulk/${BATCH_A}`]);
});

test('uploader: an unknown answer from the action is remembered; a new pick clears it together with the key', async () => {
  const page = uploader([lost, { selectError: true }, { selectError: true }]), shown = [];
  await page.pick();
  await page.click(); shown.push(page.alert());
  await page.click(); shown.push(page.alert());
  await page.pick();
  await page.click(); shown.push(page.alert());
  assert.deepEqual(shown, [UNKNOWN, UNKNOWN, NOT_CREATED]);
  assert.equal(page.sent[0], page.sent[1]);
  assert.notEqual(page.sent[1], page.sent[2]);
});
