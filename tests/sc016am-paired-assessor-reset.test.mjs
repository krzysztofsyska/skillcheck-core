// SC-016am (#860): React 19 resets a <form action> after every action, also a refused one.
// The two assessor selects of the paired assignment form must keep the chosen people after a
// refusal, so that a retry never assigns people the user did not choose. A successful
// assignment keeps working as before.
//
// Runs in real Chrome, like tests/sc015o-stage-select-reset.test.mjs. Only the server action
// is replaced. All data is synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const component = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/paired-assessor-form.tsx';

function compile(path) {
  return ts.transpileModule(readFileSync(new URL(path, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

function browserBundle() {
  const modules = {};
  for (const [name, packageName, file] of [
    ['react', 'react', 'react.development.js'],
    ['react/jsx-runtime', 'react', 'react-jsx-runtime.development.js'],
    ['react-dom', 'react-dom', 'react-dom.development.js'],
    ['react-dom/client', 'react-dom', 'react-dom-client.development.js'],
    ['scheduler', 'scheduler', 'scheduler.development.js'],
  ]) modules[name] = readFileSync(join(dirname(require.resolve(packageName)), 'cjs', file), 'utf8');
  modules['../../../../../lib/behavior-assessment'] = 'exports.behaviorRatings=[];';
  modules['../../../../../lib/unsaved-changes'] = compile('lib/unsaved-changes.ts');
  modules.form = compile(component);
  return `(() => {
  const process={env:{NODE_ENV:'development'}},cache={};
  const modules={${Object.entries(modules).map(([name, source]) => JSON.stringify(name) + ':(module,exports,require)=>{' + source + '\n}').join(',')}};
  function require(name){if(!cache[name]){const module=cache[name]={exports:{}};modules[name](module,module.exports,require);}return cache[name].exports;}
  const React=require('react');
  let mounted;
  // The server action is replaced by the page: it reports what was sent and returns the next reply.
  const action=async(previous,form)=>window.server(Object.fromEntries(form));
  const render=props=>mounted.render(React.createElement(require('form').PairedAssessorAssignmentForm,{action,options:props.options}));
  window.calls=[];window.replies=[];window.resets=0;window.errors=[];
  window.addEventListener('error',event=>window.errors.push(event.message));
  document.addEventListener('reset',()=>window.resets++,true);
  window.mount=props=>{mounted=require('react-dom/client').createRoot(document.getElementById('root'));render(props);};
  window.server=async sent=>{
    window.calls.push(sent);
    const reply=window.replies.shift();
    if(!reply)throw new Error('Unexpected server call');
    await new Promise(resolve=>setTimeout(resolve,20));
    return reply;
  };
})();`;
}

const chromePath = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/usr/bin/chromium-browser'].find(path => path && existsSync(path));

async function startChrome() {
  assert.ok(chromePath, 'Chrome is required: set SKILLCHECK_TEST_CHROME to a Chrome or Chromium binary.');
  const profile = mkdtempSync(join(tmpdir(), 'sc016am-'));
  const child = spawn(chromePath, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const pending = new Map();
  let buffer = '', nextId = 0;
  const fail = error => { for (const { reject } of pending.values()) reject(error); pending.clear(); };
  child.on('error', fail);
  child.on('exit', () => fail(new Error('Chrome exited')));
  child.stdio[4].setEncoding('utf8').on('data', chunk => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop();
    for (const message of messages.map(JSON.parse)) {
      const call = pending.get(message.id);
      if (!call) continue;
      pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message));
      else call.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++nextId, { resolve, reject });
    child.stdio[3].write(JSON.stringify({ id: nextId, method, params, sessionId }) + '\0');
  });
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { send, close };
}

let chrome, bundle;
test.before(async () => { bundle = browserBundle(); chrome = await startChrome(); }, { timeout: 60_000 });
test.after(() => chrome?.close());

async function open(props) {
  const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await chrome.send('Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const until = async expression => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 20)))
      if (await evaluate(expression)) return;
    assert.fail('Timed out waiting for: ' + expression);
  };
  await evaluate('document.body.innerHTML=\'<div id="root"></div>\'');
  await evaluate(bundle);
  await evaluate(`window.mount(${JSON.stringify(props)})`);
  await until('!!document.querySelector("form")');
  return {
    evaluate, until,
    value: name => evaluate(`document.querySelector('[name="${name}"]').value`),
    // What a real user choice does: change the DOM value and fire the native events.
    select: (name, value) => evaluate(`(()=>{const field=document.querySelector('[name="${name}"]');field.value=${JSON.stringify(value)};
      field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));})()`),
    reply: result => evaluate(`window.replies.push(${JSON.stringify(result)})`),
    calls: () => evaluate('window.calls'),
    // Submit and wait until React has finished the action and reset the form.
    async submit() {
      const resets = await evaluate('window.resets');
      await until('!document.querySelector("button").disabled');
      await evaluate('document.querySelector("button").click()');
      await until(`window.resets>${resets} && !document.querySelector("button").disabled`);
    },
    // After a saved assignment the fieldset stays disabled, so wait for that instead.
    async submitSaved() {
      const resets = await evaluate('window.resets');
      await evaluate('document.querySelector("button").click()');
      await until(`window.resets>${resets} && document.querySelector("fieldset").disabled`);
    },
    alert: () => evaluate('document.querySelector("[role=alert]")?.textContent ?? null'),
    disabled: () => evaluate('document.querySelector("fieldset").disabled'),
    async close() {
      assert.deepEqual(await evaluate('window.errors'), []);
      await chrome.send('Target.closeTarget', { targetId });
    },
  };
}

const options = [{ id: 'assessor-a', label: 'Osoba A' }, { id: 'assessor-b', label: 'Osoba B' }, { id: 'assessor-c', label: 'Osoba C' }];
const refused = { error: 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.' };

test('paired assignment: a refused assignment keeps the chosen assessors and the retry sends them', { timeout: 30_000 }, async () => {
  const page = await open({ options });
  await page.select('first', 'assessor-c');
  await page.select('second', 'assessor-b');
  await page.reply(refused);
  await page.submit();
  assert.equal(await page.alert(), refused.error);
  assert.equal(await page.value('first'), 'assessor-c', 'the first chosen assessor stays selected after a refusal');
  assert.equal(await page.value('second'), 'assessor-b', 'the second chosen assessor stays selected after a refusal');

  await page.reply({ saved: true });
  await page.submitSaved();
  assert.deepEqual(await page.calls(), [
    { first: 'assessor-c', second: 'assessor-b' },
    { first: 'assessor-c', second: 'assessor-b' },
  ]);
  await page.close();
});

test('paired assignment: after a successful assignment the form works as before', { timeout: 30_000 }, async () => {
  const page = await open({ options });
  await page.select('first', 'assessor-c');
  await page.select('second', 'assessor-b');
  await page.reply({ saved: true });
  await page.submitSaved();
  assert.deepEqual(await page.calls(), [{ first: 'assessor-c', second: 'assessor-b' }]);
  assert.equal(await page.alert(), null);
  assert.equal(await page.disabled(), true, 'the saved form is disabled as before');
  // The reset after a successful save still brings back the default selection, as it did before.
  assert.equal(await page.value('first'), 'assessor-a');
  assert.equal(await page.value('second'), 'assessor-b');
  await page.close();
});
