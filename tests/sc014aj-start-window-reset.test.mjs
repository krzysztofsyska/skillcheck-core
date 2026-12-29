// ROADMAP R1 SC-014aj (issue #1115): React 19 resetuje formularz po każdej akcji, także odmownej. Pole „Rozpoczęcie w ciągu
// (godzin)” wracało wtedy do 24, więc ponowienie wydawało test na inny czas, niż wpisał rekruter. Prawdziwy competency-forms.tsx
// i ReactDOM w Chrome (reset formularza istnieje tylko w przeglądarce); atrapy tylko dla akcji serwera. Dane syntetyczne.
// Systemowy Chrome sterowany przez --remote-debugging-pipe, jak w sc014t.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';


const require = createRequire(import.meta.url);
const directory = '../app/dashboard/[companyId]/recruitments/[recruitmentId]/';
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;

// Każde wywołanie akcji zapisuje wysłane pola i czeka na window.answer. Nowe propsy idą w startTransition,
// więc trafiają na ekran razem z wynikiem akcji, jak po revalidatePath w Next.
function bundle() {
  const modules = {};
  for (const [name, packageName, file] of [
    ['react', 'react', 'react.development.js'],
    ['react/jsx-runtime', 'react', 'react-jsx-runtime.development.js'],
    ['react-dom', 'react-dom', 'react-dom.development.js'],
    ['react-dom/client', 'react-dom', 'react-dom-client.development.js'],
    ['scheduler', 'scheduler', 'scheduler.development.js'],
  ]) modules[name] = readFileSync(join(dirname(require.resolve(packageName)), 'cjs', file), 'utf8');
  modules['./competency-actions'] = `
    exports.issueCompetencyGrant = (route, definitionId, state, form) => window.serverAction('issue', state, form);
    exports.rotateCompetencyGrant = (route, grantId, revision, state, form) => window.serverAction('rotate', state, form);
    exports.revokeCompetencyGrant = (route, grantId, state, form) => window.serverAction('revoke', state, form);`;
  modules['../../../../../lib/competency-access'] = compile('../lib/competency-access.ts');
  modules.forms = compile(directory + 'competency-forms.tsx');
  return `(() => {
    // about:blank nie jest bezpiecznym kontekstem, więc nie ma w nim crypto.randomUUID.
    let keys = 0;
    crypto.randomUUID ??= () => 'key-' + ++keys;
    const process = { env: { NODE_ENV: 'development' } }, cache = {};
    const modules = {${Object.entries(modules).map(([name, source]) => JSON.stringify(name) + ':(module,exports,require)=>{' + source + '\n}').join(',')}};
    function require(name) { if (!cache[name]) { const module = cache[name] = { exports: {} }; modules[name](module, module.exports, require); } return cache[name].exports; }
    const React = require('react');
    let root;
    window.mount = props => {
      root ??= require('react-dom/client').createRoot(document.getElementById('root'));
      root.render(React.createElement(require('forms').CompetencyGrantForm, props));
    };
    window.calls = []; window.resets = 0;
    document.addEventListener('reset', () => window.resets++, true);
    window.serverAction = (kind, state, form) => new Promise((resolve, reject) => {
      window.calls.push({ kind, state, ...Object.fromEntries(form) });
      window.answer = (result, props) => {
        if (!result) return reject(new Error('Syntetyczne zerwane połączenie'));
        if (props) React.startTransition(() => window.mount(props));
        resolve(result);
      };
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
  const profile = mkdtempSync(join(tmpdir(), 'sc014aj-'));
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
  const button = label => `[...document.querySelectorAll('button')].find(item => item.textContent.startsWith('${label}'))`;
  return {
    errors,
    mount: async props => {
      await run(props => window.mount(props), props);
      await waitFor(`${button('')} && !${button('')}.disabled`);
    },
    // Wartość pola godzin albo null, gdy pola nie ma.
    hours: () => run(() => document.querySelector('[name="hours"]')?.value ?? null),
    text: () => run(() => document.body.textContent),
    async type(value) {
      await run(() => document.querySelector('[name="hours"]').select());
      await send('Input.insertText', { text: value }, sessionId);
    },
    // Klika przycisk, podaje wynik akcji (null = zerwane połączenie) i czeka, aż React wykona reset i odblokuje przyciski.
    async submit(label, result, props) {
      const [calls, resets] = await run(() => [window.calls.length, window.resets]);
      await evaluate(`${button(label)}.click()`);
      // SC-014am: wymiana i odwołanie wymagają drugiego kliknięcia.
      if (label !== ISSUE) {
        await waitFor(`!!${button('Potwierdź')}`);
        await evaluate(`${button('Potwierdź')}.click()`);
      }
      await waitFor(`window.calls.length === ${calls + 1}`);
      await run((result, props) => window.answer(result, props), result, props ?? null);
      await waitFor(`window.resets === ${resets + 1} && [...document.querySelectorAll('button')].every(item => !item.disabled)`);
      return run(() => window.calls.at(-1));
    },
  };
}

const props = { route: { companyId: 'firma', recruitmentId: 'rekrutacja', applicationId: 'zgloszenie' },
  definitionId: 'wersja', canIssue: true };
const grant = { grantId: 'dostep', definitionId: 'wersja', revision: 1, state: 'issued', revoked: false };
const ISSUE = 'Wydaj dostęp', ROTATE = 'Rotuj link', REVOKE = 'Odwołaj dostęp';
const refused = { error: 'Syntetyczna odmowa.' };
const issued = { confirmed: true, link: 'https://broker.example.test/zadanie-kompetencyjne#grant=x', linkNote: 'Syntetyczny termin.' };

for (const [name, reply, message] of [
  ['odmowie', refused, refused.error],
  ['nieznanym wyniku', { error: 'Syntetyczny nieznany wynik.', unknown: true }, 'Syntetyczny nieznany wynik.'],
  ['zerwanym połączeniu', null, 'Nie znamy wyniku operacji.'],
]) {
  test(`wydanie dostępu: po ${name} wpisane godziny zostają i ponowienie wysyła je z tym samym kluczem`, async t => {
    const page = await openPage(t);
    await page.mount(props);
    assert.equal(await page.hours(), '24', 'wartość początkowa bez zmian');
    await page.type('72');

    const first = await page.submit(ISSUE, reply);
    assert.equal(first.hours, '72');
    assert.ok((await page.text()).includes(message));
    assert.equal(await page.hours(), '72', 'wpisane godziny zostają w polu');

    // Druga nieudana próba też niczego nie zmienia, a trzecia wydaje dostęp na wpisany czas.
    const second = await page.submit(ISSUE, reply);
    assert.equal(second.hours, '72', 'ponowienie wysyła wpisane godziny');
    const third = await page.submit(ISSUE, issued, { ...props, grant });
    assert.equal(third.hours, '72');
    assert.ok(first.requestKey);
    assert.deepEqual([second.requestKey, third.requestKey], [first.requestKey, first.requestKey]);
    assert.deepEqual(page.errors, []);
  });
}

test('po sukcesie pole godzin znika, link zostaje, a wymiana i odwołanie mają własne, świeże klucze', async t => {
  const page = await openPage(t);
  await page.mount(props);
  await page.type('72');
  const issue = await page.submit(ISSUE, issued, { ...props, grant });
  assert.equal(await page.hours(), null);
  assert.ok((await page.text()).includes(issued.link));

  const rotate = await page.submit(ROTATE, refused);
  const again = await page.submit(ROTATE, issued, { ...props, grant: { ...grant, revision: 2 } });
  const next = await page.submit(ROTATE, refused);
  assert.equal(again.requestKey, rotate.requestKey, 'ponowienie wymiany zachowuje klucz');
  const revoke = await page.submit(REVOKE, refused);
  const revokeAgain = await page.submit(REVOKE, refused);
  assert.equal(revokeAgain.requestKey, revoke.requestKey, 'ponowienie odwołania zachowuje klucz');
  assert.equal(new Set([issue, rotate, next, revoke].map(call => call.requestKey)).size, 4);
  assert.ok([issue, rotate, next, revoke].every(call => call.requestKey));
  assert.deepEqual([rotate, revoke].map(call => call.hours), [undefined, undefined]);
  assert.deepEqual(page.errors, []);
});
