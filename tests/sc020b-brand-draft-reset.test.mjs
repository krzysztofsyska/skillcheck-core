// ROADMAP R8 SC-020b (issue #876): szkic marki po odmownym zapisie. Każda odmowa przekierowywała na stronę,
// która pokazuje ostatni zapisany szkic, więc wpisane teksty, kolory i wybory znikały. Chwilowy błąd wczytania
// firmy zastępował wypełniony formularz ekranem błędu.
// W Chrome działają prawdziwe: page.tsx, actions.ts, companyAccess, walidacja marki, next/navigation i ReactDOM.
// Atrapy: klient bazy, next/cache, next/link i przekierowania Next: po zapisie szkicu strona montuje się od nowa,
// a po publikacji, wgraniu pliku i przywróceniu dostaje nową treść bez montowania (sprawdzone na `next start`).
// Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const companyId = '10000000-0000-4000-8000-000000000001', draftId = '20000000-0000-4000-8000-000000000001';
const logos = ['30000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000002'];
const favicon = '30000000-0000-4000-8000-000000000003';
const RAW = 'synthetic raw database message';

const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile();
const mocks = {
  'next/link': 'exports.__esModule = true; exports.default = "a";',
  'next/cache': 'exports.revalidatePath = (...args) => window.revalidated.push(args);',
  [join(root, 'lib/supabase/server')]: 'exports.createClient = async () => window.client;',
};
function resolve(name, from) {
  if (name === 'next/navigation') return require.resolve('next/dist/client/components/navigation.react-server.js');
  if (!name.startsWith('.')) return isBuiltin(name) ? null : createRequire(from).resolve(name);
  const base = join(dirname(from), name);
  return ['', '.ts', '.tsx', '.js'].map(extension => base + extension).find(isFile) ?? createRequire(from).resolve(name);
}
function bundle() {
  const modules = {};
  const add = file => {
    if (modules[file]) return;
    const source = readFileSync(file, 'utf8');
    const code = /\.tsx?$/.test(file) ? ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText : source;
    const links = {};
    modules[file] = { code, links };
    for (const [, name] of code.matchAll(/\brequire\(["']([^"']+)["']\)/g)) {
      const key = mocks[name] ? name : join(dirname(file), name);
      if (mocks[key]) { modules[key] = { code: mocks[key], links: {} }; links[name] = key; }
      else if (name.endsWith('.css')) { modules[name] = { code: 'exports.__esModule = true; exports.default = {};', links: {} }; links[name] = name; }
      else { links[name] = resolve(name, file); if (links[name]) add(links[name]); }
    }
  };
  const entry = join(root, 'tests/harness.js');
  const names = { page: join(root, 'app/dashboard/[companyId]/marka/page.tsx'),
    actions: join(root, 'app/dashboard/[companyId]/marka/actions.ts'), react: require.resolve('react'), dom: require.resolve('react-dom/client') };
  Object.values(names).forEach(add);
  modules[entry] = { links: names, code: `
    const React = require('react'), BrandPage = require('page').default;
    const load = async url => {
      const searchParams = Promise.resolve(Object.fromEntries(new URL(url, 'https://x.test').searchParams));
      return BrandPage({ params: Promise.resolve({ companyId: '${companyId}' }), searchParams });
    };
    const target = error => {
      const [kind, , ...rest] = String(error.digest ?? '').split(';');
      const url = kind === 'NEXT_REDIRECT' ? rest.slice(0, -2).join(';') : '';
      if (url.includes('/marka')) { window.redirects.push(url); return url; }
    };
    const actions = require('actions');
    let boundary;
    for (const name of ['uploadBrandAsset', 'publishBrandDraft', 'rollbackBrand']) {
      const action = actions[name];
      actions[name] = form => action(form).catch(error => { const url = target(error); if (!url) throw error; return boundary.go(url, 0); });
    }
    class Boundary extends React.Component {
      state = { page: null, key: 0 };
      static getDerivedStateFromError() { return { page: null }; }
      componentDidMount() { boundary = this; this.go('/start'); }
      componentDidCatch(error) {
        const url = target(error);
        if (url) this.go(url);
        else window.outcome = error.digest ?? 'ERROR_SCREEN ' + error.message;
      }
      async go(url, remount = 1) {
        try { const page = await load(url); this.setState(old => ({ page, key: old.key + remount })); }
        catch (error) { window.outcome = error.stack; }
      }
      render() { return React.createElement(React.Fragment, { key: this.state.key }, this.state.page); }
    }
    require('dom').createRoot(document.getElementById('root')).render(React.createElement(Boundary));` };
  return `(() => {
    const process = { env: { NODE_ENV: 'development', WHITE_LABEL_ENABLED: 'true' } }, cache = {};
    const modules = {${Object.entries(modules).map(([file, { code, links }]) =>
    `${JSON.stringify(file)}:[${JSON.stringify(links)},(module,exports,require)=>{${code}\n}]`).join(',')}};
    const load = file => {
      if (!file) return {};
      if (!cache[file]) { const module = cache[file] = { exports: {} }, [links, run] = modules[file]; run(module, module.exports, name => load(links[name])); }
      return cache[file].exports;
    };
    window.start = () => load(${JSON.stringify(entry)});
  })();`;
}

// Baza w przeglądarce: jeden szkic, który udany zapis podmienia. `window.fail` psuje następne odczyty lub zapisy.
function database(ids) {
  const config = { brandName: 'Zapisana marka', colors: { primary: '#1f3a5f', onPrimary: '#ffffff', background: '#ffffff', text: '#1b2433', accent: '#8a4b08' },
    recruiterPanel: { headerStyle: 'primary' }, candidatePanel: { headline: 'Zapisany nagłówek', intro: 'Zapisany wstęp' } };
  const asset = (id, kind) => ({ id, kind, mime: 'image/png', byte_size: 1024, created_at: '2026-12-01T10:00:00Z' });
  const state = { versions: [], events: [], assets: [...ids.logos.map(id => asset(id, 'logo')), asset(ids.favicon, 'favicon')],
    draft: { id: ids.draftId, status: 'draft', version_no: null, config, logo_asset_id: ids.logos[0], favicon_asset_id: null,
      rolled_back_from: null, published_at: null, updated_at: 'stamp-1' } };
  Object.assign(window, { fail: {}, user: { id: 'owner' }, auths: 0, writes: [], revalidated: [], redirects: [], outcome: null });
  window.client = {
    auth: { getUser: async () => { window.auths++; return { data: { user: window.user } }; } },
    from(table) {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => window.fail[table]
        ?? { data: table === 'companies' ? { id: ids.companyId, owner_id: 'owner', name: 'Firma testowa' } : { role: 'recruiter' }, error: null } };
      return query;
    },
    async rpc(name, args) {
      if (name === 'brand_editor_state') return { data: structuredClone(state), error: null };
      if (name === 'brand_published') return { data: [], error: null };
      window.writes.push([name, args]);
      if (window.fail.write) return { data: null, error: { code: window.fail.code ?? '57014', message: window.fail.write } };
      if (name === 'brand_save_draft') Object.assign(state.draft, { config: args.draft_config, logo_asset_id: args.logo,
        favicon_asset_id: args.favicon, updated_at: `stamp-${window.writes.length + 1}` });
      return { data: null, error: null };
    },
  };
}

function chromePath() {
  const found = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/opt/pw-browsers/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && isFile(path));
  // Brak przeglądarki to błąd, nie pominięcie: bez niej ten test niczego nie sprawdza.
  assert.ok(found, 'Nie znaleziono Chrome/Chromium; ustaw SKILLCHECK_TEST_CHROME.');
  return found;
}

async function openPage(t) {
  const profile = mkdtempSync(join(tmpdir(), 'sc020b-'));
  const chrome = spawn(chromePath(), ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'],
  { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => chrome.once('close', resolve));
  // Cała grupa procesów: procesy potomne Chrome inaczej dopisują do profilu w trakcie jego usuwania.
  t.after(async () => {
    try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* już zakończony */ }
    await exited;
    rmSync(profile, { recursive: true, force: true, maxRetries: 10 });
  });
  const pending = new Map();
  let id = 0, buffer = '';
  const fail = error => { for (const { reject } of pending.values()) reject(error); pending.clear(); };
  chrome.on('error', fail);
  chrome.on('close', () => fail(new Error('Chrome zakończył działanie.')));
  chrome.stdio[3].on('error', fail);
  chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
    const parts = (buffer + chunk).split('\0');
    buffer = parts.pop();
    for (const message of parts.map(part => JSON.parse(part))) {
      const waiting = pending.get(message.id);
      if (!waiting) continue;
      pending.delete(message.id);
      if (message.error) waiting.reject(new Error(message.error.message));
      else waiting.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
  // Nie about:blank: podgląd wiadomości to ramka srcdoc, a na pustej stronie Chrome kończy wtedy działanie.
  const { targetId } = await send('Target.createTarget', { url: 'data:text/html,<!doctype html><body><div id="root"></div></body>' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const run = (fn, ...args) => evaluate(`(${fn})(...${JSON.stringify(args)})`);
  const waitFor = async expression => {
    for (let attempt = 0; attempt < 500; attempt++) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`Nie doczekano się: ${expression} ${await evaluate('window.outcome')}`);
  };
  await waitFor('!!document.getElementById("root")');
  await run(database, { companyId, draftId, logos, favicon });
  await evaluate(bundle());
  await evaluate('window.start(), null');
  await waitFor('!!document.querySelector(\'[name="brandName"]\')');
  return {
    run, evaluate, waitFor,
    set: values => run(values => { Object.assign(window, values); }, values),
    // Wartość wpisana tak, jak robi to człowiek: natywny setter i zdarzenie od przeglądarki.
    fill: values => run(values => {
      for (const [name, value] of Object.entries(values)) {
        const field = document.querySelector(`[name="${name}"]`);
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
        field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      }
    }, values),
    shown: () => run(names => Object.fromEntries(names.map(name => [name, document.querySelector(`[name="${name}"]`)?.value ?? null])), Object.keys(typed)),
    text: () => evaluate('document.body.innerText'),
    // Klika przycisk i czeka na koniec akcji: formularz znów gotowy albo inny ekran.
    async submit(label = 'Zapisz szkic') {
      const auths = await evaluate('window.auths');
      await run(label => [...document.querySelectorAll('button')].find(button => button.textContent === label).click(), label);
      await waitFor(`window.auths > ${auths} && (window.outcome !== null
        || !!document.querySelector('[name="brandName"]') && ![...document.querySelectorAll('button')].some(button => button.disabled))`);
      return evaluate('window.outcome');
    },
  };
}

const typed = { brandName: 'Wpisana marka', logo: logos[1], favicon, primary: '#0b3d2e', onPrimary: '#fefefe', background: '#fdfdfd',
  text: '#101010', accent: '#7a1f1f', headerStyle: 'light', headline: 'Wpisany nagłówek', intro: 'Wpisany wstęp\nw dwóch liniach' };
const saved = { ...typed, intro: 'Wpisany wstęp' };
const rpcArgs = { target_company: companyId, logo: typed.logo, favicon: typed.favicon, draft_config: {
  brandName: saved.brandName, colors: { primary: saved.primary, onPrimary: saved.onPrimary, background: saved.background, text: saved.text, accent: saved.accent },
  recruiterPanel: { headerStyle: 'light' }, candidatePanel: { headline: saved.headline, intro: saved.intro } } };
const write = ['brand_save_draft', rpcArgs];
const databaseError = { data: null, error: { code: '57014', message: RAW } };

const refusals = [
  // Baza nie przyjmuje znaków sterujących, więc wstęp w dwóch liniach odrzuca walidacja.
  ['błąd walidacji', typed, {}, /Nie zapisano szkicu\. Wstęp panelu kandydata: niedozwolone znaki/, []],
  ['za słaby kontrast', { ...saved, text: '#eeeeee' }, {}, /Nie zapisano szkicu\. Za słaby kontrast: Tekst na tle/, []],
  ['błąd bazy', saved, { write: RAW }, /Nie udało się zapisać zmian\. Spróbuj ponownie\./, [write]],
  // SC-020g (#1045): błąd bez kodu odmowy to wynik nieznany.
  ['nieznany wynik zapisu', saved, { write: RAW, code: '' }, /Nie wiemy, czy szkic został zapisany\./, [write]],
  ['odmowa bazy', saved, { write: 'brand_asset_invalid' }, /Nie przyjęto pliku\./, [write]],
  ['błąd odczytu firmy', saved, { companies: databaseError }, /Nie zapisano z powodu chwilowego błędu/, []],
  ['błąd odczytu uprawnień', saved, { company_members: databaseError }, /Nie zapisano z powodu chwilowego błędu/, []],
];
for (const [label, values, fail, message, writes] of refusals) {
  test(`${label}: wpisane teksty, kolory i wybory zostają, a ponowny zapis je wysyła`, { timeout: 30_000 }, async t => {
    const page = await openPage(t);
    await page.fill(values);
    for (let attempt = 1; attempt <= 2; attempt++) {
      await page.set({ fail });
      assert.equal(await page.submit(), null, 'formularz zostaje na ekranie');
      assert.deepEqual(await page.shown(), values, 'po odmowie w formularzu jest to, co wpisano');
      const text = await page.text();
      assert.match(text, message);
      assert.ok(!text.includes(RAW), 'surowy błąd nie trafia na ekran');
      assert.deepEqual(await page.evaluate('window.writes'), Array(attempt).fill(writes).flat());
    }
    await page.set({ fail: {} });
    await page.fill({ intro: saved.intro, text: saved.text });
    await page.submit();
    assert.deepEqual((await page.evaluate('window.writes')).at(-1), write, 'ponowny zapis wysyła wpisane wartości');
    assert.deepEqual(await page.shown(), saved);
    assert.match(await page.text(), /Szkic zapisany\. Sprawdź podgląd/);
    assert.doesNotMatch(await page.text(), message);
  });
}

test('udany zapis: strona pokazuje nowy szkic i podgląd, a publikacja wysyła nowy znacznik', { timeout: 30_000 }, async t => {
  const page = await openPage(t);
  await page.fill({ ...saved, brandName: '  Wpisana marka  ' });
  await page.submit();
  assert.deepEqual(await page.evaluate('window.writes'), [write]);
  assert.deepEqual(await page.evaluate('window.redirects'), [`/dashboard/${companyId}/marka?status=draft_saved`]);
  assert.deepEqual(await page.evaluate('window.revalidated'), [[`/dashboard/${companyId}`, 'layout']]);
  assert.deepEqual(await page.shown(), saved, 'pola pokazują zapisany szkic');
  assert.match(await page.evaluate('document.querySelector("[data-recruiter-preview]").innerText'), /Wpisana marka/);
  assert.equal(await page.evaluate('document.querySelector(\'[name="draftUpdatedAt"]\').value'), 'stamp-2');
  await page.submit('Opublikuj tę wersję');
  assert.deepEqual((await page.evaluate('window.writes')).at(-1),
    ['brand_publish_draft', { target_company: companyId, expected_draft: draftId, expected_updated_at: 'stamp-2' }]);
  assert.match(await page.text(), /Marka opublikowana/);
});

test('odmowa po udanym zapisie: na stronie nie ma już komunikatu „Szkic zapisany”', { timeout: 30_000 }, async t => {
  const page = await openPage(t);
  await page.submit();
  assert.match(await page.text(), /Szkic zapisany\. Sprawdź podgląd/);
  await page.fill(saved);
  await page.set({ fail: { write: RAW } });
  await page.submit();
  assert.deepEqual(await page.shown(), saved);
  assert.match(await page.text(), /Nie udało się zapisać zmian/);
  assert.doesNotMatch(await page.text(), /Szkic zapisany\. Sprawdź podgląd/);
});

test('publikacja po odmownym zapisie: jej wynik widać, a wpisane wartości zostają', { timeout: 30_000 }, async t => {
  const page = await openPage(t);
  await page.fill({ ...saved, text: '#eeeeee' });
  await page.submit();
  await page.submit('Opublikuj tę wersję');
  assert.match(await page.text(), /Marka opublikowana/);
  assert.match(await page.text(), /Za słaby kontrast/, 'szkic nadal nie jest zapisany');
  assert.deepEqual(await page.shown(), { ...saved, text: '#eeeeee' });
});

test('bez zmian: logowanie, brak firmy i osoba, która nie jest właścicielem', { timeout: 60_000 }, async t => {
  for (const [values, outcome] of [
    [{ user: null }, /^NEXT_REDIRECT;.*;\/login;/],
    [{ fail: { companies: { data: null, error: null } } }, /^NEXT_HTTP_ERROR_FALLBACK;404$/],
  ]) {
    const page = await openPage(t);
    await page.set(values);
    assert.match(await page.submit(), outcome);
    assert.deepEqual(await page.evaluate('window.writes'), []);
  }
  const page = await openPage(t);
  await page.set({ user: { id: 'recruiter' } });
  await page.run(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Zapisz szkic').click());
  await page.waitFor('document.body.innerText.includes("Wygląd panelu ustawia właściciel konta firmy")');
  assert.deepEqual(await page.evaluate('window.redirects'), [`/dashboard/${companyId}/marka?status=forbidden`]);
  assert.deepEqual(await page.evaluate('window.writes'), []);
});
