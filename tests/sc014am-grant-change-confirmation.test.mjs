// ROADMAP R1 SC-014am (issue #1136): „Rotuj link” i „Odwołaj dostęp” działały od jednego kliknięcia, a po odwołaniu ten ekran nie
// wyda już dostępu do tej wersji testu. Teraz najpierw mówią, co się stanie. Prawdziwy competency-forms.tsx i ReactDOM w Chrome
// z prawdziwymi zdarzeniami myszy i klawiatury (fokus, podwójne kliknięcie); atrapy tylko dla akcji serwera. Dane syntetyczne.
// Systemowy Chrome sterowany przez --remote-debugging-pipe, jak w sc014aj.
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
  const profile = mkdtempSync(join(tmpdir(), 'sc014am-'));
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
  const settle = () => run(() => new Promise(resolve => setTimeout(resolve, 100)));
  const page = {
    errors, settle,
    mount: async props => {
      await run(props => window.mount(props), props);
      await waitFor(`${button('')} && !${button('')}.disabled`);
    },
    text: () => run(() => document.body.textContent),
    calls: () => run(() => window.calls),
    has: label => evaluate(`!!${button(label)}`),
    disabled: label => evaluate(`${button(label)}.disabled`),
    // Tekst przycisku z fokusem albo nazwa elementu.
    focused: () => run(() => document.activeElement.tagName === 'BUTTON' ? document.activeElement.textContent : document.activeElement.tagName),
    focus: label => evaluate(`${button(label)}.focus()`),
    // Prawdziwa mysz: `times` kliknięć w to samo miejsce, bez czekania na zmianę ekranu.
    async click(label, times = 1) {
      const { x, y } = await evaluate(`(() => { const item = ${button(label)}; item.scrollIntoView({ block: 'center' });
        const box = item.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
      for (let clickCount = 1; clickCount <= times; clickCount++) for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount }, sessionId);
      await settle();
    },
    async enter(times = 1) {
      for (let press = 0; press < times; press++) for (const type of ['keyDown', 'keyUp'])
        await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' && { text: '\r' }) }, sessionId);
      await settle();
    },
    // Wynik akcji: null = zerwane połączenie.
    async answer(result, props) {
      await run((result, props) => window.answer(result, props), result, props ?? null);
      await settle();
    },
  };
  return page;
}

const grant = { grantId: 'dostep', definitionId: 'wersja', revision: 1, state: 'in_progress', revoked: false };
const props = { route: { companyId: 'firma', recruitmentId: 'rekrutacja', applicationId: 'zgloszenie' },
  definitionId: 'wersja', canIssue: true, grant };
const ISSUE = 'Wydaj dostęp', CANCEL = 'Anuluj';
const refused = { error: 'Syntetyczna odmowa.' }, unknown = { error: 'Syntetyczny nieznany wynik.', unknown: true };
const operations = [
  { kind: 'rotate', open: 'Rotuj link i unieważnij poprzedni', confirm: 'Potwierdź wymianę linku', other: 'Odwołaj dostęp',
    says: ['Obecny link przestanie działać od razu.', 'Nowy link pokażemy tylko raz.', 'Terminy się nie zmienią.', 'zapisany szkic będzie pod nowym linkiem'],
    done: { confirmed: true, link: 'https://broker.example.test/zadanie-kompetencyjne#grant=x', linkNote: 'Syntetyczny termin.' }, after: { ...grant, revision: 2 } },
  { kind: 'revoke', open: 'Odwołaj dostęp', confirm: 'Potwierdź odwołanie dostępu', other: 'Rotuj link i unieważnij poprzedni',
    says: ['Obecny link nie będzie już działać.', 'nie dokończy go, a jego szkicu nie zobaczysz', 'Odpowiedź już wysłana zostaje.',
      'Nie można tego cofnąć: na tym ekranie nie wydasz tej osobie nowego dostępu do tej wersji testu.'],
    done: { confirmed: true, message: 'Dostęp odwołany.' }, after: { ...grant, state: 'revoked' } },
];

for (const { kind, open, confirm, other, says, done, after } of operations) {
  test(`${open}: pierwsze kliknięcie tylko mówi, co się stanie, a „Anuluj” niczego nie wysyła`, async t => {
    const page = await openPage(t);
    await page.mount(props);
    await page.click(open);
    assert.deepEqual(await page.calls(), [], 'pierwsze kliknięcie nic nie wysyła');
    const text = await page.text();
    for (const sentence of says) assert.ok(text.includes(sentence), sentence);
    assert.equal(await page.disabled(other), true, 'druga operacja czeka na decyzję');
    await page.click(CANCEL);
    assert.deepEqual(await page.calls(), []);
    assert.equal(await page.has(confirm), false);
    assert.equal(await page.focused(), open, 'fokus wraca na przycisk');
    assert.equal(await page.disabled(other), false);
    assert.deepEqual(page.errors, []);
  });

  test(`${open}: potwierdzenie, także podwójnym kliknięciem, wysyła dokładnie jedno żądanie`, async t => {
    const page = await openPage(t);
    await page.mount(props);
    await page.click(open);
    await page.click(confirm, 2);
    const calls = await page.calls();
    assert.deepEqual(calls.map(call => call.kind), [kind]);
    assert.ok(calls[0].requestKey);
    assert.equal(await page.disabled(confirm), true, 'w trakcie wysyłania nie da się potwierdzić drugi raz');
    await page.answer(done, { ...props, grant: after });
    assert.ok((await page.text()).includes(done.link ?? done.message));
    assert.equal(await page.has(confirm), false);
    assert.equal(await page.has(ISSUE), false);
    assert.equal(await page.has(open), kind === 'rotate', 'po odwołaniu ekran nie daje nowego dostępu');
    assert.equal((await page.calls()).length, 1);
    assert.deepEqual(page.errors, []);
  });

  test(`${open}: podwójne kliknięcie i podwójny Enter tylko otwierają pytanie`, async t => {
    const page = await openPage(t);
    await page.mount(props);
    await page.click(open, 2);
    assert.deepEqual(await page.calls(), []);
    assert.equal(await page.has(confirm), true);
    assert.notEqual(await page.focused(), confirm);
    await page.click(CANCEL);
    await page.focus(open);
    await page.enter(3);
    assert.deepEqual(await page.calls(), []);
    assert.equal(await page.focused(), 'SECTION', 'fokus na treści, nie na przycisku');
    assert.equal(await page.has(confirm), true);
    assert.deepEqual(page.errors, []);
  });

  for (const [name, reply] of [['nieznanym wyniku', unknown], ['zerwanym połączeniu', null]])
    test(`${open}: po ${name} ponowienie wysyła od razu tę samą operację z tym samym kluczem`, async t => {
      const page = await openPage(t);
      await page.mount(props);
      await page.click(open);
      await page.click(confirm);
      await page.answer(reply);
      assert.equal(await page.has(confirm), false);
      await page.click(open);
      let calls = await page.calls();
      assert.deepEqual(calls.map(call => call.kind), [kind, kind]);
      assert.equal(calls[1].requestKey, calls[0].requestKey);
      assert.deepEqual(calls.map(call => call.state), [{}, { unknown: true }]);
      // Potwierdzony wynik kończy ponawianie: następna wymiana znowu pyta.
      await page.answer(done, kind === 'rotate' ? { ...props, grant: after } : undefined);
      await page.click(open);
      assert.equal((await page.calls()).length, 2);
      assert.equal(await page.has(confirm), true);
      assert.deepEqual(page.errors, []);
    });

  test(`${open}: po odmowie pyta ponownie i zachowuje klucz`, async t => {
    const page = await openPage(t);
    await page.mount(props);
    await page.click(open);
    await page.click(confirm);
    await page.answer(refused);
    assert.ok((await page.text()).includes(refused.error));
    await page.click(open);
    assert.equal((await page.calls()).length, 1);
    await page.click(confirm);
    const calls = await page.calls();
    assert.equal(calls.length, 2);
    assert.equal(calls[1].requestKey, calls[0].requestKey);
    assert.deepEqual(page.errors, []);
  });
}

test('wydanie dostępu nadal działa od jednego kliknięcia, a jego ponowienie nie zmienia się w wymianę', async t => {
  const page = await openPage(t);
  await page.mount({ ...props, grant: undefined });
  await page.click(ISSUE);
  assert.deepEqual((await page.calls()).map(call => call.kind), ['issue']);
  await page.answer(unknown, props); // dostęp powstał, ale odpowiedź zginęła
  await page.click('Rotuj link');
  const calls = await page.calls();
  assert.deepEqual(calls.map(call => call.kind), ['issue', 'issue']);
  assert.equal(calls[1].requestKey, calls[0].requestKey);
  assert.deepEqual(page.errors, []);
});
