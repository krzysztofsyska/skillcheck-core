// ROADMAP SC-005x (issue #841): chwilowy błąd odczytu paczki przy wysyłaniu pliku CV i odczytu aplikacji przy
// zmianie grupy nie może brzmieć jak brak danych. Trasa i akcja wykonywane naprawdę (z prawdziwym companyAccess
// i prawdziwym odczytem pliku TXT); atrapy tylko dla bazy, sesji i next. Dane syntetyczne, to NIE dowód RLS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as bulk from '../lib/cv-bulk.ts';
import * as bulkActions from '../lib/cv-bulk-actions.ts';
import * as bulkExtract from '../lib/cv-bulk-extract.ts';
import * as cvOcr from '../lib/cv-ocr.ts';
import * as cvText from '../lib/cv-text.ts';
import * as writeResult from '../lib/write-result.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = { companyId: uuid(1), recruitmentId: uuid(2), batchId: uuid(3), itemId: uuid(4) };
const APPLICATION = uuid(5), USER = uuid(6), OTHER = uuid(7);
const STAMP = '2026-10-01T10:00:00.000000+00:00';
const RAW = 'synthetic raw database message';
const NOT_MOVED = 'Nic nie przeniesiono z powodu chwilowego błędu. Spróbuj ponownie.';
const NOT_FOUND = 'Nie znaleziono kandydata w tej rekrutacji.';

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = id => {
    if (Object.hasOwn(mocks, id)) return mocks[id];
    const lib = /\/lib\/(.+)$/.exec(id)?.[1];
    if (lib) {
      assert.ok(Object.hasOwn(mocks, `lib/${lib}`), `unexpected lib import ${id}`);
      return mocks[`lib/${lib}`];
    }
    return req(id);
  };
  mod._compile(ts.transpileModule(readFileSync(absolute, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
  return mod.exports;
}

const statusOf = ({ recruitmentId = ids.recruitmentId, itemId = ids.itemId } = {}) => ({
  batch: { id: ids.batchId, recruitment_id: recruitmentId },
  items: [{ id: itemId, position: 1, file_kind: 'txt', phase: 'awaiting_upload', error_reason: null }],
});

// `statusRead`, `recruitmentRead`, `applicationRead` to wyniki odczytów; wywołania RPC są zapisywane.
function database({ statusRead, recruitmentRead, applicationRead } = {}) {
  const calls = { rpc: [], reads: [], pumps: 0, revalidated: 0, after: 0 };
  const rows = {
    companies: { data: { id: ids.companyId, owner_id: USER }, error: null },
    company_members: { data: null, error: null },
    recruitments: recruitmentRead ?? { data: { id: ids.recruitmentId }, error: null },
    applications: applicationRead ?? { data: { id: APPLICATION, company_id: ids.companyId, recruitment_id: ids.recruitmentId }, error: null },
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    from(table) {
      assert.ok(Object.hasOwn(rows, table), `unexpected table ${table}`);
      const q = { select() { return q; }, eq() { return q; }, async maybeSingle() { calls.reads.push(table); return rows[table]; } };
      return q;
    },
    async rpc(name) {
      calls.rpc.push(name);
      if (name === 'cv_bulk_batch_status') return statusRead ?? { data: statusOf(), error: null };
      if (name === 'cv_bulk_register_item') return { data: { status: 'queued', error_reason: null }, error: null };
      if (name === 'move_preselection_group') return { data: STAMP, error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  const supabase = { createClient: async () => client };
  const pumpWithSession = async () => { calls.pumps++; };
  return { client, calls, supabase, pumpWithSession };
}

async function upload(options) {
  const db = database(options);
  const route = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/[batchId]/items/[itemId]/route.ts', {
    'next/server': { after: () => { db.calls.after++; } },
    'lib/supabase/server': db.supabase,
    'lib/auth-read-error': authReadError,
    'lib/cv-bulk': bulk,
    'lib/cv-bulk-extract': bulkExtract,
    'lib/cv-ocr': cvOcr,
    'lib/cv-text': cvText,
    'lib/cv-bulk-server': { pumpWithSession: db.pumpWithSession },
  });
  let fileReads = 0;
  const body = new FormData();
  body.set('file', new File(['Doświadczenie: przygotowuję raporty sprzedaży i obsługuję klientów od pięciu lat. '.repeat(5)], 'cv.txt'));
  const request = { formData: async () => { fileReads++; return body; } };
  const response = await route.POST(request, { params: Promise.resolve({ ...ids }) });
  return { status: response.status, body: await response.json(), fileReads, calls: db.calls };
}

async function move(options, companyId = ids.companyId) {
  const db = database(options);
  const navigation = { notFound() { throw new Error('notFound'); }, redirect() { throw new Error('redirect'); } };
  const access = load('lib/company-access.ts', { './supabase/server': db.supabase, 'next/navigation': navigation });
  const actions = load('app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/actions.ts', {
    'next/cache': { revalidatePath: () => { db.calls.revalidated++; } },
    'lib/company-access': access,
    // Atrapy notFound/redirect wyżej rzucają zwykłe Error, więc ta atrapa przepuszcza je dalej jak Next.js.
    'lib/action-access': load('lib/action-access.ts', { 'next/navigation': {
      unstable_rethrow: error => { if (['notFound', 'redirect'].includes(error.message)) throw error; },
    } }),
    'lib/cv-bulk': bulk,
    'lib/cv-bulk-actions': bulkActions,
    'lib/cv-bulk-server': { pumpWithSession: db.pumpWithSession },
    'lib/screening-dispatch': { screeningAiUserEnabled: () => true },
    'lib/write-result': writeResult,
  });
  const form = new FormData();
  form.set('group', 'review');
  const result = await actions.movePreselectionGroup(companyId, ids.recruitmentId, APPLICATION, STAMP, {}, form);
  return { result, calls: db.calls };
}

/** Temporary failures: with a code, with an empty one, without any; with and without data. */
function* failures(data, codes = ['57014', 'PGRST003', '', undefined]) {
  for (const code of codes) {
    for (const [label, value] of [['without data', null], ['with data', data]]) {
      const error = code === undefined ? { message: RAW } : { message: RAW, code };
      yield [`code ${JSON.stringify(code) ?? 'undefined'} ${label}`, { data: value, error }];
    }
  }
}

function assertNothingDone(out, status, body, rpc, name) {
  assert.equal(out.status, status, name);
  assert.deepEqual(out.body, body, name);
  assert.equal(out.fileReads, 0, `${name}: file not read`);
  assert.deepEqual(out.calls.rpc, rpc, `${name}: no register/fail RPC`);
  assert.equal(out.calls.after + out.calls.pumps, 0, `${name}: no pump`);
}
const uploadRefused = async (options, status, error, name) =>
  assertNothingDone(await upload(options), status, { error }, ['cv_bulk_batch_status'], name);

for (const [name, statusRead] of failures(statusOf())) {
  test(`upload: failed batch read (${name}) answers 503 unavailable, so the uploader retries`, async () => {
    await uploadRefused({ statusRead }, 503, 'unavailable', name);
  });
}

test('upload: PT404, 42501, missing data, missing item and another recruitment stay 404', async () => {
  for (const [name, statusRead] of [
    ['PT404', { data: null, error: { code: 'PT404', message: RAW } }],
    ['42501', { data: null, error: { code: '42501', message: RAW } }],
    ['PT404 with data', { data: statusOf(), error: { code: 'PT404', message: RAW } }],
    ['42501 with data', { data: statusOf(), error: { code: '42501', message: RAW } }],
    ['missing data', { data: null, error: null }],
    ['missing item', { data: statusOf({ itemId: OTHER }), error: null }],
    ['another recruitment', { data: statusOf({ recruitmentId: OTHER }), error: null }],
  ]) await uploadRefused({ statusRead }, 404, 'not_found', name);
});

test('upload: a failed recruitment read answers 503, a missing recruitment 404', async () => {
  for (const [name, recruitmentRead] of failures({ id: ids.recruitmentId }, ['57014', '', undefined, 'PT404', '42501'])) {
    await uploadRefused({ recruitmentRead }, 503, 'unavailable', name);
  }
  await uploadRefused({ recruitmentRead: { data: null, error: null } }, 404, 'not_found', 'missing row');
});

test('upload: a working read registers the file', async () => {
  const out = await upload();
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { phase: 'queued', error_reason: null });
  assert.equal(out.fileReads, 1);
  assert.deepEqual(out.calls.rpc, ['cv_bulk_batch_status', 'cv_bulk_register_item']);
  assert.equal(out.calls.after, 1);
});

async function moveRefused(applicationRead, sentence, name) {
  const { result, calls } = await move({ applicationRead });
  assert.deepEqual(result, { error: sentence }, name);
  assert.ok(!JSON.stringify(result).includes(RAW), `${name}: raw message stays server-side`);
  assert.deepEqual(calls.rpc, [], `${name}: no move_preselection_group`);
  assert.equal(calls.revalidated, 0, name);
}
const row = { id: APPLICATION, company_id: ids.companyId, recruitment_id: ids.recruitmentId };

// Zwykły odczyt tabeli nie zgłasza braku wiersza błędem, więc każdy błąd (także z kodem odmowy) to nieudany odczyt.
for (const [name, applicationRead] of failures(row, ['57014', 'PGRST003', '', undefined, 'PT404', '42501'])) {
  test(`move: failed application read (${name}) says nothing was moved`, async () => {
    await moveRefused(applicationRead, NOT_MOVED, name);
  });
}

test('move: a missing or foreign application keeps the present wording', async () => {
  for (const [name, data] of [
    ['missing row', null],
    ['another application', { ...row, id: OTHER }],
    ['another company', { ...row, company_id: OTHER }],
    ['another recruitment', { ...row, recruitment_id: OTHER }],
  ]) await moveRefused({ data, error: null }, NOT_FOUND, name);
});

test('move: a malformed company id never reaches the application read', async () => {
  await assert.rejects(move({}, 'not-a-uuid'), /notFound/);
});

test('move: a working read saves the group', async () => {
  const { result, calls } = await move();
  assert.deepEqual(result, { saved: true });
  assert.deepEqual(calls.rpc, ['move_preselection_group']);
  assert.equal(calls.revalidated, 1);
});
