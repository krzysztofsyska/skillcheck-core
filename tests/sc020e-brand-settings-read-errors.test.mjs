// ROADMAP R8 SC-020e (issue #904): chwilowy błąd odczytu ustawień marki nie może pokazywać
// „nie jest jeszcze dostępna w tym środowisku”. Tak mówi tylko brak funkcji w bazie (PGRST202, 42883).
// Prawdziwe są strona marki, companyAccess i wyjątki next/navigation; atrapy dla klienta bazy,
// next/cache i next/link. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = fileURLToPath(new URL('../', import.meta.url));
const companyId = 'aaaaaaaa-1111-4222-8333-444444444444';
const ownerId = '66666666-1111-4222-8333-444444444444';
const memberId = '55555555-1111-4222-8333-444444444444';
const RAW = 'synthetic raw database message';
const MISSING = 'Konfiguracja marki nie jest jeszcze dostępna w tym środowisku.';
const READ_FAILED = `<p role="alert">Nie udało się wczytać ustawień marki. <a href="/dashboard/${companyId}/marka">Spróbuj ponownie</a></p>`;
const PUBLISHED = 'Marka opublikowana. Panel firmy wyświetla teraz tę wersję.';
const FORM_MARKER = 'name="brandName"';
const EMPTY_STATE = { draft: null, versions: [], assets: [], events: [] };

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

// `editor` to odpowiedź RPC brand_editor_state; pozostałe RPC (np. brand_published) zwracają pusty wynik.
function setup({ editor = { data: EMPTY_STATE, error: null }, user = { id: ownerId } } = {}) {
  const calls = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: rows[table], error: null }) };
      return query;
    },
    async rpc(name) {
      calls.push(name);
      if (name === 'brand_editor_state') return editor;
      return { data: [], error: null };
    },
  };
  const load = loader({
    'next/cache': { revalidatePath: () => {} },
    'next/link': ({ children, href }) => React.createElement('a', { href }, children),
    'lib/supabase/server': { createClient: async () => client },
  });
  return { page: load(join(root, 'app/dashboard/[companyId]/marka/page.tsx')), calls };
}

// Strona renderowana z prawdziwego modułu; surowy błąd bazy nigdy nie może trafić do HTML.
async function render({ status, ...options } = {}) {
  const run = setup(options);
  const before = process.env.WHITE_LABEL_ENABLED;
  process.env.WHITE_LABEL_ENABLED = 'true';
  try {
    const searchParams = Promise.resolve(status ? { status } : {});
    const html = renderToStaticMarkup(await run.page.default({ params: Promise.resolve({ companyId }), searchParams }));
    assert.ok(!html.includes(RAW), 'surowy błąd na stronie');
    return { html, calls: run.calls };
  } finally {
    if (before === undefined) delete process.env.WHITE_LABEL_ENABLED; else process.env.WHITE_LABEL_ENABLED = before;
  }
}

for (const code of ['PGRST202', '42883']) {
  test(`brak funkcji (${code}) zachowuje dotychczasowe zdanie o niedostępności marki`, async () => {
    const { html } = await render({ editor: { data: null, error: { code, message: RAW } } });
    assert.ok(html.includes(`<p class="notice">${MISSING}</p>`));
    assert.ok(!html.includes('role="alert"'));
    assert.ok(!html.includes(FORM_MARKER));
  });
}

for (const [label, error] of [['timeout (57014)', { code: '57014', message: RAW }], ['błąd bez kodu', { message: RAW }]]) {
  test(`${label} pokazuje, że ustawień nie udało się wczytać, z linkiem do ponowienia`, async () => {
    const { html } = await render({ editor: { data: null, error } });
    assert.ok(html.includes(READ_FAILED));
    assert.ok(!html.includes(MISSING));
    assert.ok(!html.includes(FORM_MARKER));
    assert.ok(!html.includes('Historia wersji'));
  });
}

test('pusta odpowiedź bez błędu pokazuje to samo zdanie o nieudanym wczytaniu, bez formularza', async () => {
  const { html } = await render({ editor: { data: null, error: null } });
  assert.ok(html.includes(READ_FAILED));
  assert.ok(!html.includes(MISSING));
  assert.ok(!html.includes(FORM_MARKER));
});

test('udany odczyt pokazuje ekran marki z formularzem i bez zdania o błędzie', async () => {
  const { html } = await render({ editor: { data: EMPTY_STATE, error: null } });
  assert.ok(html.includes(FORM_MARKER));
  assert.ok(!html.includes('role="alert"'));
  assert.ok(!html.includes(MISSING));
});

test('osoba, która nie jest właścicielem, widzi dotychczasowy widok i nie czyta ustawień', async () => {
  const { html, calls } = await render({ user: { id: memberId } });
  assert.ok(html.includes('Wygląd panelu ustawia właściciel konta firmy.'));
  assert.ok(!html.includes('role="alert"'));
  assert.ok(!html.includes(MISSING));
  assert.ok(!calls.includes('brand_editor_state'));
});

for (const code of ['57014', 'PGRST202']) {
  test(`wynik akcji z adresu (status=published, błąd ${code}) jest pokazany, bo ustawienia się nie wczytały`, async () => {
    const { html } = await render({ status: 'published', editor: { data: null, error: { code, message: RAW } } });
    assert.ok(html.includes(`<p class="notice" role="status">${PUBLISHED}</p>`));
    assert.ok(!html.includes(FORM_MARKER));
  });
}
