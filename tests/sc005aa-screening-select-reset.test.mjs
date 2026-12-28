// ROADMAP R0 SC-005aa (issue #858): React 19 resetuje formularz po każdej akcji, także odmownej. Kontrolowana
// lista wyboru wracała wtedy w DOM do pierwszej pozycji, choć stan pamiętał wybór, więc ponowny zapis wysyłał
// wartość, której nikt nie wybrał. Prawdziwe matrix.tsx, controls.tsx i ReactDOM w Chrome (reset formularza
// istnieje tylko w przeglądarce); atrapy tylko dla akcji serwera, routera i stylów. Dane syntetyczne.
// Bez dodatkowych zależności: systemowy Chrome sterowany przez --remote-debugging-pipe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const screening = '../app/dashboard/[companyId]/recruitments/[recruitmentId]/applications/[applicationId]/screening/';
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;

// Każde wywołanie akcji zapisuje wysłane pola i czeka, aż test poda wynik przez window.answer. Nowe propsy
// idą w startTransition, więc trafiają na ekran razem z wynikiem akcji, jak po revalidatePath w Next.
function bundle() {
  const modules = {};
  for (const [name, packageName, file] of [
    ['react', 'react', 'react.development.js'],
    ['react/jsx-runtime', 'react', 'react-jsx-runtime.development.js'],
    ['react-dom', 'react-dom', 'react-dom.development.js'],
    ['react-dom/client', 'react-dom', 'react-dom-client.development.js'],
    ['scheduler', 'scheduler', 'scheduler.development.js'],
  ]) modules[name] = readFileSync(join(dirname(require.resolve(packageName)), 'cjs', file), 'utf8');
  modules['./actions'] = `for (const name of ['reviewEvidenceRow', 'reviewAnalysis', 'startAnalysis', 'retryAnalysis',
    'addToShortlist', 'removeFromShortlist']) exports[name] = (...args) => window.serverAction(args.at(-1));`;
  modules['next/navigation'] = 'exports.useRouter = () => ({ refresh() {} });';
  modules['next/link'] = 'exports.default = () => null;';
  modules['./screening.module.css'] = 'exports.default = {};';
  modules['../../../../../../../../lib/screening-ui'] = compile('../lib/screening-ui.ts');
  modules['../../../../../../../../lib/write-result'] = compile('../lib/write-result.ts');
  modules.matrix = compile(screening + 'matrix.tsx');
  modules.controls = compile(screening + 'controls.tsx');
  return `(() => {
    const process = { env: { NODE_ENV: 'development' } }, cache = {};
    const modules = {${Object.entries(modules).map(([name, source]) => JSON.stringify(name) + ':(module,exports,require)=>{' + source + '\n}').join(',')}};
    function require(name) { if (!cache[name]) { const module = cache[name] = { exports: {} }; modules[name](module, module.exports, require); } return cache[name].exports; }
    const React = require('react');
    let root;
    window.mount = (file, name, props) => {
      root ??= require('react-dom/client').createRoot(document.getElementById('root'));
      root.render(React.createElement(require(file)[name], props));
    };
    window.calls = []; window.resets = 0;
    document.addEventListener('reset', () => window.resets++, true);
    window.serverAction = form => new Promise(resolve => {
      window.calls.push([...form]);
      window.answer = (result, next) => { if (next) React.startTransition(() => window.mount(...next)); resolve(result); };
    });
  })();`;
}

function chromePath() {
  const candidates = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/usr/bin/chromium-browser', '/opt/pw-browsers/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const found = candidates.find(path => path && statSync(path, { throwIfNoEntry: false })?.isFile());
  // Brak przeglądarki to błąd, nie pominięcie: bez niej ten test niczego nie sprawdza.
  assert.ok(found, 'Nie znaleziono Chrome/Chromium; ustaw SKILLCHECK_TEST_CHROME.');
  return found;
}

async function openPage(t) {
  const profile = mkdtempSync(join(tmpdir(), 'sc005aa-'));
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
  const pending = new Map(), errors = [];
  let id = 0, buffer = '';
  const fail = error => { for (const { reject } of pending.values()) reject(error); pending.clear(); };
  chrome.on('error', fail);
  chrome.on('close', () => fail(new Error('Chrome zakończył działanie.')));
  chrome.stdio[3].on('error', fail);
  chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
    const parts = (buffer + chunk).split('\0');
    buffer = parts.pop();
    for (const message of parts.map(part => JSON.parse(part))) {
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description);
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
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const run = (fn, ...args) => evaluate(`(${fn})(...${JSON.stringify(args)})`);
  await run(() => { document.body.innerHTML = '<div id="root"></div>'; });
  await evaluate(bundle());
  const waitFor = async expression => {
    for (let attempt = 0; attempt < 500; attempt++) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Nie doczekano się: ' + expression + ' ' + errors.join('\n'));
  };
  return {
    errors, waitFor,
    mount: async (...args) => { await run(args => window.mount(...args), args); await waitFor('!!document.querySelector("form")'); },
    // Zmiana pola tak, jak robi to przeglądarka: natywny setter i zdarzenie, które słyszy React.
    set: (name, value, index = 0) => run((name, value, index) => {
      const field = document.getElementsByName(name)[index];
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
      field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    }, name, value, index),
    value: name => run(name => document.getElementsByName(name)[0].value, name),
    values: () => run(() => [...document.querySelectorAll('select,textarea')].map(field => [field.name, field.value])),
    checked: name => run(name => document.getElementsByName(name)[0].checked, name),
    click: selector => run(selector => document.querySelector(selector).click(), selector),
    // Wysyła formularz, podaje wynik akcji i czeka, aż React wykona reset i pokaże komunikat.
    async submit(button, result, next) {
      const [calls, resets] = await run(() => [window.calls.length, window.resets]);
      await run(selector => document.querySelector(selector).click(), button);
      await waitFor(`window.calls.length === ${calls + 1}`);
      await run((result, next) => window.answer(result, next), result, next);
      await waitFor(`window.resets === ${resets + 1} && !!document.querySelector('[role="${result.error ? 'alert' : 'status'}"]')`);
      return run(() => window.calls.at(-1));
    },
  };
}

const route = { companyId: '10000000-0000-4000-8000-000000000001', recruitmentId: '10000000-0000-4000-8000-000000000002',
  applicationId: '10000000-0000-4000-8000-000000000003' };
const criterion = { id: 'row-1', criterion_kind: 'skill', criterion_id: 'sql', criterion_text_snapshot: 'SQL',
  verdict: 'partial', rating: 'meets', explanation: 'Syntetyczne wyjaśnienie.', evidence: [{ start: 0, end: 3, quote: 'SQL' }],
  missing_info: '', suggested_question: '', human_status: 'unreviewed', human_verdict: null, human_evidence: null,
  human_missing_info: null, human_suggested_question: null, human_note: null, updated_at: null, updated_by: null };
const refused = { error: 'Nie zapisano. Spróbuj ponownie.' }, saved = { saved: true, message: 'Zapisano.' };
const sent = (entries, name) => entries.filter(([key]) => key === name).map(([, value]) => value);

test('macierz dowodów: po odmowie lista werdyktu i treść zostają, a ponowny zapis wysyła wybraną wartość', async t => {
  const page = await openPage(t);
  const props = row => ['matrix', 'EvidenceMatrix', { criteria: [row], route, analysisId: 'analysis', documentId: 'document',
    documentVersion: 1, editable: true }];
  await page.mount(...props(criterion));
  await page.set('verdict', 'contradicted');
  await page.set('note', 'Notatka testowa.');
  const chosen = await page.values();
  const edit = 'button[value="edited"]';

  const first = await page.submit(edit, refused);
  assert.deepEqual(await page.values(), chosen, 'po odmowie pola w DOM bez zmian');
  const second = await page.submit(edit, refused);
  assert.deepEqual(sent(first, 'verdict'), ['contradicted']);
  assert.deepEqual(second, first, 'ponowny zapis wysyła to samo, co wybrał człowiek');

  // Udany zapis: szkic wraca z zapisanego wiersza (serwer przyciął notatkę) i tak pokazuje go DOM.
  const row = { ...criterion, human_status: 'edited', human_verdict: 'missing', human_evidence: criterion.evidence,
    human_note: 'Notatka z serwera.', updated_at: '2026-01-02T10:00:00Z', updated_by: 'user' };
  await page.submit(edit, saved, props(row));
  await page.waitFor('document.getElementsByName("note")[0].value === "Notatka z serwera."');
  assert.equal(await page.value('verdict'), 'missing');
  assert.equal(await page.value('updatedAt'), row.updated_at);
  assert.deepEqual(page.errors, []);
});

test('przegląd rekrutera: po odmowie i po sukcesie listy zostają, potwierdzenie trzeba zaznaczyć od nowa', async t => {
  const page = await openPage(t);
  await page.mount('controls', 'ReviewControl', { route, analysisId: 'analysis', version: 0, stale: false,
    criteria: [criterion], overrides: [] });
  await page.set('disposition', 'approved_with_changes');
  await page.click('[name="change:row-1"]');
  await page.set('rating:row-1', 'above');
  await page.set('explanation:row-1', 'Uzasadnienie testowe.');
  await page.set('note', 'Notatka testowa.');
  const chosen = await page.values();
  const save = 'form button';
  const confirmAndSubmit = async result => {
    await page.click('[name="confirmed"]');
    const entries = await page.submit(save, result);
    assert.deepEqual(await page.values(), chosen, 'pola w DOM bez zmian po zapisie');
    assert.equal(await page.checked('change:row-1'), true);
    assert.equal(await page.checked('confirmed'), false, 'każdy zapis wymaga nowego potwierdzenia');
    return entries;
  };

  const first = await confirmAndSubmit(refused);
  assert.deepEqual(sent(first, 'disposition'), ['approved_with_changes']);
  assert.deepEqual(sent(first, 'rating:row-1'), ['above']);
  assert.deepEqual(sent(first, 'confirmed'), ['on']);
  assert.deepEqual(await confirmAndSubmit(refused), first, 'ponowny zapis wysyła to samo, co wybrał człowiek');
  assert.deepEqual(await confirmAndSubmit(saved), first);
  assert.deepEqual(await confirmAndSubmit(saved), first, 'kolejny zapis po sukcesie nie podmienia wyboru');
  assert.deepEqual(page.errors, []);
});
