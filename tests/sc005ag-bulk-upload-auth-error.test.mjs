// ROADMAP R0 SC-005ag (#907): chwilowy błąd usługi logowania przy wysyłaniu pliku CV to 503 (uploader ponawia), a nie 401.
// Prawdziwe są klient logowania Supabase (jego błędy powstają z odpowiedzi HTTP), trasa pliku, odczyt pliku TXT
// i uploader; atrapami są sieć, baza, hooki React i next. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';
import * as authReadError from '../lib/auth-read-error.ts';
import * as bulk from '../lib/cv-bulk.ts';
import * as bulkClose from '../lib/cv-bulk-close.ts';
import * as bulkExtract from '../lib/cv-bulk-extract.ts';
import * as cvOcr from '../lib/cv-ocr.ts';
import * as cvText from '../lib/cv-text.ts';

const DIR = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/';
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = { companyId: uuid(1), recruitmentId: uuid(2), batchId: uuid(3), itemId: uuid(4) };
const user = { id: uuid(6), aud: 'authenticated', email: 'rekruter@przyklad.pl' };
const RAW = 'synthetic raw auth message';
const CV = 'Doświadczenie: przygotowuję raporty sprzedaży i obsługuję klientów od pięciu lat. '.repeat(5);

function load(file, mocks) {
  const path = fileURLToPath(new URL(`../${file}`, import.meta.url));
  const mod = new Module(path); mod.filename = path;
  const local = createRequire(path);
  mod.require = id => {
    const key = id.replace(/^(\.\.\/)+lib\//, 'lib/');
    return Object.hasOwn(mocks, key) ? mocks[key] : local(id);
  };
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, path);
  return mod.exports;
}

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const now = () => Math.floor(Date.now() / 1000);
const live = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600, user });
const expired = () => ({ ...live(), expires_at: now() - 3600 });

const temporary = {
  'no connection': { reply: async () => { throw new TypeError(RAW); } },
  '500': { reply: json(500, { msg: RAW }) },
  '503': { reply: json(503, { msg: RAW }) },
  '503 without JSON': { reply: async () => new Response('<html>', { status: 503 }) },
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
};
const signedOut = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session, refresh refused': { session: expired(), reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'invalid token': { reply: json(401, { error_code: 'bad_jwt', msg: RAW }) },
  'unknown refusal': { reply: json(418, { msg: RAW }) },
  'unreadable answer': { reply: async () => new Response('<html>', { status: 404 }) },
};

// Każdy odczyt tabeli, RPC, odczyt pliku i praca w tle jest zapisywana w `calls`.
function setup({ session = live(), reply }) {
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const { auth } = createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: (...args) => reply(...args) },
  });
  const calls = [];
  const rows = { companies: { owner_id: user.id }, company_members: null, recruitments: { id: ids.recruitmentId } };
  const client = {
    auth,
    from(table) {
      calls.push(table);
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: rows[table], error: null }) };
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'cv_bulk_register_item') return { data: { status: 'queued', error_reason: null }, error: null };
      assert.equal(name, 'cv_bulk_batch_status');
      return { data: { batch: { id: ids.batchId, recruitment_id: ids.recruitmentId },
        items: [{ id: ids.itemId, position: 1, file_kind: 'txt', phase: 'awaiting_upload', error_reason: null }] }, error: null };
    },
  };
  const route = load(`${DIR}[batchId]/items/[itemId]/route.ts`, {
    'next/server': { after: () => { calls.push('after'); } }, 'lib/supabase/server': { createClient: async () => client },
    'lib/auth-read-error': authReadError, 'lib/cv-bulk': bulk, 'lib/cv-bulk-extract': bulkExtract, 'lib/cv-ocr': cvOcr,
    'lib/cv-text': cvText, 'lib/cv-bulk-server': { pumpWithSession: async () => {} },
  });
  const post = body => route.POST({ formData: async () => { calls.push('file'); return body; } }, { params: Promise.resolve({ ...ids }) });
  return { calls, post };
}
const FULL = ['companies', 'company_members', 'cv_bulk_batch_status', 'recruitments', 'file', 'cv_bulk_register_item', 'after'];
const cvForm = () => { const form = new FormData(); form.set('file', new File([CV], 'cv.txt')); return form; };

async function refused(options, status, error) {
  const s = setup(options);
  const response = await s.post(cvForm());
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error }, 'only a fixed code, never the raw error');
  assert.deepEqual(s.calls, [], 'no file and no company data is read');
}
for (const [state, options] of Object.entries(temporary)) test(`route: ${state} answers 503`, () => refused(options, 503, 'unavailable'));
for (const [state, options] of Object.entries(signedOut)) test(`route: ${state} still answers 401`, () => refused(options, 401, 'unauthorized'));

test('route: a confirmed user saves the file as before', async () => {
  const s = setup({ reply: json(200, user) });
  const response = await s.post(cvForm());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { phase: 'queued', error_reason: null });
  assert.deepEqual(s.calls, FULL);
});

// Prawdziwy uploader z jednym wybranym plikiem (pierwszy useState to lista plików); jego fetch trafia do prawdziwej trasy.
function find(node, match) {
  if (Array.isArray(node)) return node.map(child => find(child, match)).find(Boolean);
  if (!node?.props) return undefined;
  return match(node) ? node : find(node.props.children, match);
}
async function sendFrom(t, replies, opened = 1) {
  let asked = 0;
  const s = setup({ reply: (...args) => replies[Math.min(asked++, replies.length - 1)](...args) });
  const statuses = [], waits = [], pushed = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, `/dashboard/${ids.companyId}/recruitments/${ids.recruitmentId}/bulk/${ids.batchId}/items/${ids.itemId}`);
    const response = await s.post(init.body);
    statuses.push(response.status);
    return response;
  });
  // Tylko przerwy uploadera (1,5 s i więcej) są skrócone; pozostałe zegary działają zwyczajnie.
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms >= 1500 && ms <= 4500 && ms % 1500 === 0) { waits.push(ms); return timer(fn, 0, ...args); }
    return timer(fn, ms, ...args);
  });
  let states = 0;
  const files = [{ name: 'cv.txt', size: CV.length, blob: new Blob([CV]) }];
  const { BulkUploader } = load(`${DIR}uploader.tsx`, {
    react: { useState: initial => [states++ === 0 ? files : initial, () => {}], useRef: current => ({ current }) },
    'next/link': { __esModule: true, default: () => null }, 'next/navigation': { useRouter: () => ({ push: href => pushed.push(href) }) },
    'lib/cv-bulk': bulk, 'lib/cv-bulk-close': bulkClose,
    './actions': { closeBulkUpload: async () => ({}),
      createBulkBatch: async () => ({ batchId: ids.batchId, reserved: 1, overLimit: 0, items: [{ id: ids.itemId, position: 1 }] }) },
  });
  const tree = BulkUploader({ companyId: ids.companyId, recruitmentId: ids.recruitmentId, recruitmentName: 'Rekrutacja syntetyczna',
    available: 5, maxFiles: 10, maxFileBytes: 5_000_000, billingHref: '/billing' });
  await find(tree, node => node.type === 'button').props.onClick();
  // SC-005ax (#1080): a batch without the file is not closed on its own.
  assert.equal(pushed.length, opened, 'the batch is closed and its page opens only when the file arrived');
  return { statuses, waits, calls: s.calls };
}

for (const [state, { reply }] of Object.entries(temporary)) test(`uploader: ${state} once is retried and the file is saved`, async t => {
  assert.deepEqual(await sendFrom(t, [reply, json(200, user)]), { statuses: [503, 200], waits: [1500], calls: FULL });
});
test('uploader: a revoked session is not retried', async t => {
  assert.deepEqual(await sendFrom(t, [signedOut['revoked session'].reply], 0), { statuses: [401], waits: [], calls: [] });
});
