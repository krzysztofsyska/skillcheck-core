// ROADMAP R8 SC-020g (issue #1045): po nieznanym wyniku zapisu szkicu, pliku, publikacji albo przywrócenia marki ekran
// nie mówi, że nic nie zapisano, tylko co sprawdzić przed ponowieniem. Odmowy zachowują dotychczasowe teksty.
// Prawdziwe są akcje, formularz, strona, companyAccess i klient Supabase; atrapa to odpowiedzi sieci. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const companyId = id('a'), versionId = id('b'), draftId = id('c'), ownerId = id('d'), assetId = id('e');
const STAMP = '2026-12-01T10:00:00Z', RAW = 'synthetic raw database message';
const marka = `/dashboard/${companyId}/marka`;
const navigation = createRequire(import.meta.url)('next/navigation');

const FAILED = 'Nie udało się zapisać zmian. Spróbuj ponownie.';
const ACCESS_FAILED = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const DRAFT = 'Nie wiemy, czy szkic został zapisany. Wpisane dane pozostały w formularzu. Zanim spróbujesz ponownie, otwórz tę stronę w nowej karcie i sprawdź w części „Podgląd szkicu” godzinę przy „Szkic zapisany” i treść podglądu.';
const NOTICES = {
  asset_unknown: 'Nie wiemy, czy plik został zapisany. Zanim wgrasz go ponownie, sprawdź, czy jest już na liście „Logo” albo „Favicon” w części „Szkic”. Drugie wgranie doda ten sam plik jeszcze raz i zajmie miejsce w limicie.',
  publish_unknown: 'Nie wiemy, czy marka została opublikowana. Zanim spróbujesz ponownie, sprawdź numer i godzinę przy „Opublikowana wersja” oraz „Historia wersji”. Jeśli kolejna próba powie, że szkic się zmienił, publikacja mogła już się udać.',
  rollback_unknown: 'Nie wiemy, czy wersja została przywrócona. Zanim spróbujesz ponownie, sprawdź numer i godzinę przy „Opublikowana wersja” oraz „Historia wersji”. Ponowienie udanej próby opublikuje jeszcze jedną wersję.',
};
const later = text => `${text} Wcześniejsza próba mogła się jednak udać. ${DRAFT}`;
const RETRY_REFUSED = 'Ta ponowna próba została odrzucona i nic nie zapisała.';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refuse = (code, status = 400, message = RAW) => json(status, { code, message, details: RAW, hint: null });
const throws = async () => { throw new TypeError(RAW); };
const unknownReplies = {
  'zerwane połączenie': throws,
  '503 bez kodu': json(503, { message: RAW }),
  '503 bez JSON': async () => new Response(`<html>${RAW}</html>`, { status: 503 }),
  '08006': refuse('08006', 503), '40003': refuse('40003', 500), XX000: refuse('XX000', 500), PGRST003: refuse('PGRST003', 504),
};
const refusals = [['42501', 403], ['23514', 400], ['22P02', 400], ['55000', 500], ['P0001', 400], ['57014', 500], ['PGRST202', 404],
  ['PT409', 409], ['40001', 500], ['40P01', 500]];
// Komunikat bazy → kod, status na stronie i tekst.
const known = [
  ['brand_contrast_insufficient', '22023', 'contrast_insufficient', 'Za słaby kontrast kolorów — popraw kolory.'],
  ['brand_config_invalid', '22023', 'config_invalid', 'Nieprawidłowa konfiguracja.'],
  ['brand_asset_invalid', '22023', 'asset_invalid', 'Nie przyjęto pliku.'],
  ['brand_asset_limit', '54000', 'asset_limit'],
  ['brand_draft_changed', 'PT409', 'draft_changed'],
  ['brand_version_unavailable', '22023', 'version_unavailable'],
  ['brand_forbidden', '42501', 'forbidden', 'Markę może zmieniać tylko właściciel konta firmy.'],
];
const COMMANDS = {
  uploadBrandAsset: ['brand_register_asset', 'asset_saved', 'asset_unknown'],
  publishBrandDraft: ['brand_publish_draft', 'published', 'publish_unknown'],
  rollbackBrand: ['brand_rollback', 'rolled_back', 'rollback_unknown'],
};

const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile();
function loader(mocks) {
  const cache = {};
  return function load(file) {
    if (cache[file]) return cache[file].exports;
    const mod = cache[file] = new Module(file), req = createRequire(file);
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
const asset = kind => ({ id: assetId, kind, mime: 'image/png', byte_size: 1024, created_at: STAMP });
function setup({ reply = json(200, id('f')), user = { id: ownerId }, readError = false, editor = {}, mocks = {} } = {}) {
  const sent = [];
  const client = createClient('http://supabase.invalid', 'test-only-public-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/brand_editor_state')) return json(200, { draft: null, versions: [], assets: [asset('logo')], events: [], ...editor })();
      if (pathname.startsWith('/storage/')) return json(200, { Id: 'x', Key: 'x' })();
      if (pathname.startsWith('/rest/v1/rpc/')) { sent.push([pathname.slice(13), JSON.parse(init.body)]); return reply(); }
      if (readError) return refuse('57014', 500)();
      return json(200, [pathname.endsWith('/companies') ? { id: companyId, owner_id: ownerId, name: 'Firma Testowa' } : { role: 'recruiter' }])();
    } },
  });
  client.auth.getUser = async () => ({ data: { user }, error: null });
  const load = loader({
    'next/cache': { revalidatePath: () => {} },
    'next/link': ({ children, href }) => React.createElement('a', { href }, children),
    'lib/supabase/server': { createClient: async () => client },
    ...mocks,
  });
  return { sent, file: name => load(join(root, 'app/dashboard/[companyId]/marka', name)) };
}
async function enabled(work) {
  const before = process.env.WHITE_LABEL_ENABLED, log = console.error;
  process.env.WHITE_LABEL_ENABLED = 'true';
  console.error = () => {};
  try { return await work(); }
  finally {
    console.error = log;
    if (before === undefined) delete process.env.WHITE_LABEL_ENABLED; else process.env.WHITE_LABEL_ENABLED = before;
  }
}
const VALID = { companyId, brandName: 'Marka testowa', primary: '#1f3a5f', onPrimary: '#ffffff', background: '#ffffff', text: '#1b2433',
  accent: '#8a4b08', headerStyle: 'primary', headline: 'Nagłówek', intro: '', logo: assetId, favicon: '', kind: 'logo', draftId,
  draftUpdatedAt: STAMP, versionId };
function formOf(values = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ ...VALID, ...values })) form.set(key, value);
  form.set('file', new File(['<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'], 'logo.svg'));
  return form;
}
const redirectOf = error => String(error?.digest).startsWith('NEXT_REDIRECT;') ? error.digest.split(';').slice(2, -2).join(';') : `${error}`;
async function act(name, options = {}) {
  const run = setup(options), { [name]: action } = run.file('actions.ts');
  try { run.result = await enabled(() => (name === 'saveBrandDraft' ? action(options.state ?? {}, formOf(options.form)) : action(formOf()))); }
  catch (error) { run.url = redirectOf(error); }
  return run;
}
const names = run => run.sent.map(([name]) => name);

for (const [name, [rpc, success, unknown]] of Object.entries(COMMANDS)) {
  for (const [label, reply] of Object.entries(unknownReplies))
    test(`${name}: ${label} to wynik nieznany, jeden zapis`, async () => {
      const run = await act(name, { reply });
      assert.equal(run.url, `${marka}?status=${unknown}`);
      assert.deepEqual(names(run), [rpc]);
    });
  for (const [code, status] of refusals)
    test(`${name}: odmowa ${code} ma dotychczasowy status`, async () => {
      const run = await act(name, { reply: refuse(code, status) });
      assert.equal(run.url, `${marka}?status=failed`);
      assert.deepEqual(names(run), [rpc]);
    });
  test(`${name}: znane odmowy marki i sukces bez zmian`, async () => {
    for (const [message, code, status] of known)
      assert.equal((await act(name, { reply: refuse(code, 400, message) })).url, `${marka}?status=${status}`);
    assert.equal((await act(name)).url, `${marka}?status=${success}`);
  });
}

const fresh = [{}, { error: FAILED }], remembered = [{ error: DRAFT, unknown: true }, { error: later(RETRY_REFUSED), unknown: true }];
async function draft(options, error, unknown, writes = ['brand_save_draft']) {
  const run = await act('saveBrandDraft', options);
  assert.equal(run.url, undefined);
  assert.deepEqual(run.result, unknown ? { error, unknown: true } : { error });
  assert.deepEqual(names(run), writes);
}
for (const [label, reply] of Object.entries(unknownReplies))
  test(`szkic: ${label} to wynik nieznany, jeden zapis`, async () => {
    for (const state of [...fresh, ...remembered]) await draft({ state, reply }, DRAFT, true);
  });
for (const [code, status] of refusals)
  test(`szkic: odmowa ${code} bez zmian, a po wyniku nieznanym przypomina o wcześniejszej próbie`, async () => {
    for (const state of fresh) await draft({ state, reply: refuse(code, status) }, FAILED, false);
    for (const state of remembered) await draft({ state, reply: refuse(code, status) }, later(RETRY_REFUSED), true);
  });
for (const [message, code, , text] of known.filter(([, , , text]) => text))
  test(`szkic: ${message} zachowuje swój tekst`, async () => {
    for (const state of fresh) await draft({ state, reply: refuse(code, 400, message) }, text, false);
    for (const state of remembered) await draft({ state, reply: refuse(code, 400, message) }, later(text), true);
  });
test('szkic: błąd odczytu dostępu i błąd w polach nie kasują pamięci i niczego nie wysyłają', async () => {
  const contrast = { form: { text: '#eeeeee' } };
  const refused = (await act('saveBrandDraft', contrast)).result.error;
  assert.match(refused, /^Nie zapisano szkicu\. Za słaby kontrast/);
  for (const state of fresh) {
    await draft({ state, readError: true }, ACCESS_FAILED, false, []);
    await draft({ state, ...contrast }, refused, false, []);
  }
  for (const state of remembered) {
    await draft({ state, readError: true }, DRAFT, true, []);
    await draft({ state, ...contrast }, later(refused), true, []);
  }
});
test('szkic: udany zapis, także po wyniku nieznanym, przekierowuje; wygasła sesja prowadzi do logowania', async () => {
  for (const state of [...fresh, ...remembered]) {
    const run = await act('saveBrandDraft', { state });
    assert.equal(run.url, `${marka}?status=draft_saved`);
    assert.deepEqual(names(run), ['brand_save_draft']);
    assert.equal((await act('saveBrandDraft', { state, user: null })).url, '/login');
  }
});

// Funkcja, którą prawdziwy formularz podaje Reactowi.
function reducer(saveBrandDraft) {
  let submit;
  const { BrandDraftForm } = setup({ mocks: {
    react: { ...React, useActionState: action => { submit = action; return [{}, () => {}, false]; } },
    'app/dashboard/[companyId]/marka/actions': { saveBrandDraft },
    'app/components/submit-button': { SubmitButton: 'button' },
  } }).file('draft-form.tsx');
  renderToStaticMarkup(React.createElement(BrandDraftForm, { companyId, notice: null, before: null }));
  return submit;
}
test('formularz szkicu: brak odpowiedzi serwera to wynik nieznany, bez ponawiania i bez ekranu błędu', async () => {
  let calls = 0;
  const submit = reducer(async () => { calls++; throw new TypeError(RAW); });
  assert.deepEqual(await submit({}, formOf()), { error: DRAFT, unknown: true });
  assert.equal(calls, 1);
});
test('formularz szkicu: przepuszcza przekierowanie i „nie znaleziono”, a stan przekazuje akcji', async () => {
  for (const go of [() => navigation.redirect(`${marka}?status=draft_saved`), () => navigation.notFound()])
    await assert.rejects(reducer(async () => go())({}, formOf()), error => /^NEXT_(REDIRECT|HTTP_ERROR)/.test(error.digest));
  assert.deepEqual(await reducer(async state => state)(remembered[0], formOf()), remembered[0]);
});

test('strona pokazuje komunikat i to, co każe sprawdzić', async () => {
  const config = { brandName: 'Marka testowa', colors: { primary: '#1f3a5f', onPrimary: '#ffffff', background: '#ffffff', text: '#1b2433', accent: '#8a4b08' },
    recruiterPanel: { headerStyle: 'primary' }, candidatePanel: { headline: 'Nagłówek', intro: '' } };
  const version = { id: versionId, version_no: 1, status: 'published', config, logo_asset_id: null, favicon_asset_id: null, rolled_back_from: null, published_at: STAMP, updated_at: STAMP };
  const editor = { versions: [version], draft: { ...version, id: draftId, status: 'draft', version_no: null, published_at: null } };
  for (const [status, text] of Object.entries(NOTICES)) {
    const run = setup({ editor });
    const html = await enabled(async () => renderToStaticMarkup(await run.file('page.tsx').default({
      params: Promise.resolve({ companyId }), searchParams: Promise.resolve({ status }) })));
    assert.ok(html.includes(`<p class="notice" role="status">${text}</p>`), status);
    for (const shown of ['Opublikowana wersja: 1 (', 'Historia wersji</h2>', 'Podgląd szkicu</h2>', 'Szkic zapisany: ', 'Szkic</h2>', '<label>Logo<select', '<label>Favicon<select'])
      assert.ok(html.includes(shown), shown);
    assert.ok(!html.includes(FAILED));
  }
});
