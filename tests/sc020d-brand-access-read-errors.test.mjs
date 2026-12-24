// ROADMAP R8 SC-020d (issue #890): chwilowy błąd odczytu dostępu przy wgraniu pliku marki, publikacji i przywróceniu
// wersji nie może rzucać wyjątku, bo ekran błędu zastępuje stronę i właściciel nie wie, czy coś się zmieniło.
// Prawdziwe są akcje, strona marki, companyAccess, accessForSave, walidacja plików i wyjątki next/navigation;
// atrapy dla klienta bazy i Storage, next/cache i next/link. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format } from 'node:util';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = fileURLToPath(new URL('../', import.meta.url));
const companyId = 'aaaaaaaa-1111-4222-8333-444444444444';
const versionId = 'bbbbbbbb-1111-4222-8333-444444444444';
const draftId = 'cccccccc-1111-4222-8333-444444444444';
const ownerId = '66666666-1111-4222-8333-444444444444';
const memberId = '55555555-1111-4222-8333-444444444444';
const RAW = 'synthetic raw database message';
const NOTICE = 'Z powodu chwilowego błędu nic nie zmieniono — spróbuj ponownie.';
const marka = `/dashboard/${companyId}/marka`;
const failed = { data: null, error: { code: '57014', message: RAW } };
// Akcja → komunikat sukcesu i zapisy, które wtedy wykonuje.
const ACTIONS = {
  uploadBrandAsset: ['asset_saved', ['storage.upload', 'brand_register_asset']],
  publishBrandDraft: ['published', ['brand_publish_draft']],
  rollbackBrand: ['rolled_back', ['brand_rollback']],
};

const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile();
/** Ładuje prawdziwy moduł razem z jego modułami; `mocks` to nazwa pakietu albo ścieżka pliku od katalogu repo. */
function loader(mocks) {
  const cache = {};
  return function load(file) {
    if (cache[file]) return cache[file].exports;
    const mod = cache[file] = new Module(file);
    const req = createRequire(file);
    mod.filename = file;
    mod.require = name => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (!name.startsWith('.')) return req(name);
      if (name.endsWith('.css')) return {};
      const base = join(dirname(file), name), key = base.slice(root.length);
      if (Object.hasOwn(mocks, key)) return mocks[key];
      return load(['', '.ts', '.tsx'].map(extension => base + extension).find(isFile));
    };
    mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText, file);
    return mod.exports;
  };
}

const rows = {
  companies: { id: companyId, owner_id: ownerId, name: 'Firma Testowa' },
  company_members: { role: 'recruiter' },
};

// `reads` nadpisuje wynik odczytu tabeli; `rpcError` to błąd zapisu w bazie.
function setup({ reads = {}, user = { id: ownerId }, rpcError = null } = {}) {
  const writes = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select: () => query, eq: () => query,
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    storage: { from: () => ({ upload: async () => { writes.push('storage.upload'); return { error: null }; } }) },
    async rpc(name) {
      if (name === 'brand_editor_state') return { data: { draft: null, versions: [], assets: [], events: [] }, error: null };
      writes.push(name);
      return { data: null, error: rpcError };
    },
  };
  const load = loader({
    'next/cache': { revalidatePath: (...args) => revalidated.push(args) },
    'next/link': ({ children, href }) => React.createElement('a', { href }, children),
    'lib/supabase/server': { createClient: async () => client },
  });
  const file = name => load(join(root, 'app/dashboard/[companyId]/marka', name));
  return { file, writes, revalidated, logs: [] };
}

const LOGS = ['log', 'info', 'warn', 'error', 'debug'];
async function withEnvironment(run, enabled, work) {
  const before = process.env.WHITE_LABEL_ENABLED;
  const original = Object.fromEntries(LOGS.map(name => [name, console[name]]));
  process.env.WHITE_LABEL_ENABLED = enabled;
  for (const name of LOGS) console[name] = (...args) => { run.logs.push(format(...args)); };
  try { return await work(); }
  finally {
    Object.assign(console, original);
    if (before === undefined) delete process.env.WHITE_LABEL_ENABLED; else process.env.WHITE_LABEL_ENABLED = before;
  }
}

// Wynik akcji: adres przekierowania albo inny wyjątek. Surowy błąd bazy nie może trafić do adresu ani do logu.
async function act(name, { enabled = 'true', fields = {}, ...options } = {}) {
  const run = setup(options);
  const form = new FormData();
  const values = { companyId, kind: 'logo', draftId, draftUpdatedAt: '2026-12-01T10:00:00Z', versionId,
    file: new File(['<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'], 'logo.svg'), ...fields };
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  await withEnvironment(run, enabled, async () => {
    try { await run.file('actions.ts')[name](form); } catch (error) { run.thrown = error; }
  });
  const digest = String(run.thrown?.digest);
  if (digest.startsWith('NEXT_REDIRECT;')) run.url = digest.split(';').slice(2, -2).join(';');
  for (const text of [digest, ...run.logs]) assert.ok(!text.includes(RAW), 'surowy błąd w adresie lub logu');
  return run;
}

for (const [name, [success, writes]] of Object.entries(ACTIONS)) {
  for (const table of ['companies', 'company_members'])
    test(`${name}: chwilowy błąd odczytu ${table} wraca na stronę marki z komunikatem i niczego nie zapisuje`, async () => {
      const run = await act(name, { reads: { [table]: failed } });
      assert.equal(run.url, `${marka}?status=access_retry`, String(run.thrown));
      assert.deepEqual(run.writes, []);
    });

  test(`${name}: logowanie, brak firmy, wyłączona marka i zły identyfikator działają jak dotąd`, async () => {
    const login = await act(name, { user: null });
    assert.equal(login.url, '/login');
    const missing = await act(name, { reads: { companies: { data: null, error: null } } });
    assert.equal(missing.thrown?.digest, 'NEXT_HTTP_ERROR_FALLBACK;404');
    const disabled = await act(name, { enabled: 'false' });
    assert.equal(disabled.url, '/dashboard');
    const invalid = await act(name, { fields: { companyId: 'x' } });
    assert.equal(invalid.url, '/dashboard');
    for (const run of [login, missing, disabled, invalid]) assert.deepEqual(run.writes, []);
  });

  test(`${name}: osoba, która nie jest właścicielem, dostaje dotychczasową odmowę`, async () => {
    const run = await act(name, { user: { id: memberId } });
    assert.equal(run.url, `${marka}?status=forbidden`);
    assert.deepEqual(run.writes, []);
  });

  test(`${name}: sukces i błąd zapisu mają dotychczasowe komunikaty`, async () => {
    const done = await act(name);
    assert.equal(done.url, `${marka}?status=${success}`);
    assert.deepEqual(done.writes, writes);
    assert.deepEqual(done.revalidated, [[`/dashboard/${companyId}`, 'layout']]);
    const refused = await act(name, { rpcError: { message: RAW } });
    assert.equal(refused.url, `${marka}?status=failed`);
  });
}

test('strona marki pokazuje jedno zdanie, że nic nie zmieniono', async () => {
  const run = setup();
  const html = await withEnvironment(run, 'true', async () => renderToStaticMarkup(await run.file('page.tsx').default({
    params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status: 'access_retry' }) })));
  assert.ok(html.includes(`<p class="notice" role="status">${NOTICE}</p>`));
  assert.doesNotMatch(html, /Plik zapisany|Marka opublikowana|Przywrócono wcześniejszą|pozostaje w formularzu/);
});
