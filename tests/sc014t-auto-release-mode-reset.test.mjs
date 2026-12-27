// ROADMAP R1 SC-014t (issue #864): React 19 resetuje formularz po każdej akcji, także odmownej. Kontrolowane
// przyciski wyboru trybu zatwierdzania wracały wtedy w DOM do pozycji początkowej, choć stan pamiętał wybór,
// więc ponowny zapis mógł zapisać drugi tryb. Prawdziwy exercise-ai-auto-release.tsx i ReactDOM w Chrome
// (reset formularza istnieje tylko w przeglądarce), kliknięcia myszą; atrapa tylko dla akcji serwera.
// Dane syntetyczne. Systemowy Chrome sterowany przez --remote-debugging-pipe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const component = '../app/dashboard/[companyId]/recruitments/[recruitmentId]/exercise-ai-auto-release.tsx';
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
  modules['./exercise-ai-auto-release-action'] = 'exports.setExerciseAiAutoRelease = (...args) => window.serverAction(args.at(-1));';
  modules.switch = compile(component);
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
  const profile = mkdtempSync(join(tmpdir(), 'sc014t-'));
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
  // Prawdziwe kliknięcie myszą w środek elementu, tak jak robi to człowiek.
  const click = async selector => {
    const { x, y } = await run(selector => {
      const element = document.querySelector(selector);
      element.scrollIntoView({ block: 'center' });
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }, selector);
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId);
  };
  return {
    errors, click,
    mount: async props => {
      await run(props => window.mount('switch', 'ExerciseAiAutoReleaseSwitch', props), props);
      await waitFor('!!document.querySelector("form")');
    },
    checked: () => run(() => [...document.querySelectorAll('input[name="mode"]:checked')].map(field => field.value)),
    shown: () => run(() => document.querySelector('form > p strong')?.textContent ?? null),
    // Wysyła formularz, podaje wynik akcji i czeka, aż React wykona reset i pokaże komunikat.
    async submit(result, props) {
      const [calls, resets] = await run(() => [window.calls.length, window.resets]);
      await click('button[type="submit"]');
      await waitFor(`window.calls.length === ${calls + 1}`);
      await run((result, next) => window.answer(result, next), result,
        props ? ['switch', 'ExerciseAiAutoReleaseSwitch', props] : null);
      await waitFor(`window.resets === ${resets + 1} && !!document.querySelector('[role="${result.error ? 'alert' : 'status'}"]')
        && !document.querySelector('fieldset').disabled`);
      return run(() => window.calls.at(-1));
    },
  };
}

const props = current => ({ companyId: '10000000-0000-4000-8000-000000000001',
  recruitmentId: '10000000-0000-4000-8000-000000000002', current, editable: true });
const radio = mode => `input[name="mode"][value="${mode}"]`;
const refused = { error: 'Nie zapisano. Spróbuj ponownie.' };
const label = { manual: 'Zatwierdzam zadania sam', auto: 'Automatycznie' };
const cases = [['manual', 'auto'], ['auto', 'manual']];

for (const [from, to] of cases) {
  test(`tryb zatwierdzania ${from} -> ${to}: po odmowie wybór zostaje w DOM i ponowny zapis wysyła go`, async t => {
    const page = await openPage(t);
    await page.mount(props(from === 'auto'));
    assert.deepEqual(await page.checked(), [from]);
    await page.click(radio(to));

    assert.deepEqual(await page.submit(refused), [['mode', to]]);
    assert.deepEqual(await page.checked(), [to], 'po odmowie zaznaczony jest wybrany tryb');
    assert.equal(await page.shown(), label[from], 'obecny tryb bez zmian');
    assert.deepEqual(await page.submit(refused), [['mode', to]], 'ponowny zapis wysyła wybrany tryb');
    assert.deepEqual(await page.checked(), [to]);
    assert.deepEqual(page.errors, []);
  });

  test(`tryb zatwierdzania ${from} -> ${to}: po sukcesie ekran i przycisk pokazują zapisany tryb`, async t => {
    const page = await openPage(t);
    await page.mount(props(from === 'auto'));
    await page.click(radio(to));
    const saved = { autoRelease: to === 'auto' };

    assert.deepEqual(await page.submit(saved, props(saved.autoRelease)), [['mode', to]]);
    assert.equal(await page.shown(), label[to]);
    assert.deepEqual(await page.checked(), [to], 'po sukcesie zaznaczony jest zapisany tryb');
    assert.deepEqual(await page.submit(saved, props(saved.autoRelease)), [['mode', to]], 'kolejny zapis wysyła zapisany tryb');
    assert.deepEqual(await page.checked(), [to]);
    assert.deepEqual(page.errors, []);
  });
}

for (const [, to] of cases) {
  test(`nieodczytany tryb, wybór ${to}: nic nie jest zaznaczone z góry, po odmowie wybór zostaje`, async t => {
    const page = await openPage(t);
    await page.mount(props(null));
    assert.deepEqual(await page.checked(), []);
    await page.click(radio(to));

    assert.deepEqual(await page.submit(refused), [['mode', to]]);
    assert.deepEqual(await page.checked(), [to], 'po odmowie zaznaczony jest wybrany tryb');
    assert.deepEqual(await page.submit(refused), [['mode', to]], 'ponowny zapis wysyła wybrany tryb');
    assert.deepEqual(page.errors, []);
  });
}
