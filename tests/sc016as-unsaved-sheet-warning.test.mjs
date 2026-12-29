// SC-016as (#1131): the assessor sheet and the exercise observations are kept only in the page. The browser must ask
// before a refresh or closing the tab while something is unsaved, and must not ask when nothing would be lost.
//
// Runs in real Chrome, like tests/sc016am-paired-assessor-reset.test.mjs. Only the server action is replaced.
// All data is synthetic.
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
const dir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';

function compile(path) {
  return ts.transpileModule(readFileSync(new URL(path, root), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

const criteria = [{ competency: 'Planowanie', below: 'Pomija cel', meets: 'Podaje plan', above: 'Uwzględnia ryzyka' }];
const unknown = { error: 'Nie wiemy, czy obserwacje zostały zapisane.', unknown: true };

function browserBundle() {
  const modules = {};
  for (const [name, packageName, file] of [
    ['react', 'react', 'react.development.js'],
    ['react/jsx-runtime', 'react', 'react-jsx-runtime.development.js'],
    ['react-dom', 'react-dom', 'react-dom.development.js'],
    ['react-dom/client', 'react-dom', 'react-dom-client.development.js'],
    ['scheduler', 'scheduler', 'scheduler.development.js'],
  ]) modules[name] = readFileSync(join(dirname(require.resolve(packageName)), 'cjs', file), 'utf8');
  modules[lib + 'behavior-assessment'] = "exports.behaviorRatings=[['insufficient_data','Brak danych'],['meets','Zgodnie']];";
  modules[lib + 'exercise-observation'] = `exports.observationUnknown=${JSON.stringify(unknown)};`;
  modules[lib + 'unsaved-changes'] = compile('lib/unsaved-changes.ts');
  modules['next/navigation'] = 'exports.unstable_rethrow=()=>{};';
  modules['./exercise-observation-actions'] = 'exports.saveExerciseObservations=(route,id,version,previous,form)=>window.server(form,version);';
  modules.paired = compile(dir + 'paired-assessor-form.tsx');
  modules.observation = compile(dir + 'exercise-observation-form.tsx');
  return `(() => {
  const process={env:{NODE_ENV:'development'}},cache={};
  const modules={${Object.entries(modules).map(([name, source]) => JSON.stringify(name) + ':(module,exports,require)=>{' + source + '\n}').join(',')}};
  function require(name){if(!cache[name]){const module=cache[name]={exports:{}};modules[name](module,module.exports,require);}return cache[name].exports;}
  const React=require('react'),definition={criteria:${JSON.stringify(criteria)}};
  const elements={
    paired:()=>React.createElement(require('paired').PairedAssessorForm,{action:(previous,form)=>window.server(form),definition}),
    observation:()=>React.createElement(require('observation').ExerciseObservationForm,{route:{},rubric:{id:'d',version:1,definition},
      entry:{version:2,work_sample:'Poprzednia praca',observations:[{criterionIndex:0,rating:'meets',evidence:'Poprzedni dowód'}]}}),
  };
  window.calls=[];window.errors=[];window.listeners=0;
  window.addEventListener('error',event=>window.errors.push(event.message));
  for(const [method,step] of [['addEventListener',1],['removeEventListener',-1]]){
    const original=window[method].bind(window);
    window[method]=(type,...rest)=>{if(type==='beforeunload')window.listeners+=step;return original(type,...rest);};
  }
  // The reply is held until the test calls window.reply(), so the pending state can be checked.
  window.server=(form,version)=>new Promise((resolve,reject)=>{
    window.calls.push([Object.fromEntries(form),version]);
    window.reply=result=>result?resolve(result):reject(new TypeError('network'));
  });
  let mounted;
  window.mount=name=>{mounted=require('react-dom/client').createRoot(document.getElementById('root'));mounted.render(elements[name]());};
  window.unmount=()=>mounted.unmount();
})();`;
}

const chromePath = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/usr/bin/chromium-browser'].find(path => path && existsSync(path));

async function startChrome() {
  assert.ok(chromePath, 'Chrome is required: set SKILLCHECK_TEST_CHROME to a Chrome or Chromium binary.');
  const profile = mkdtempSync(join(tmpdir(), 'sc016as-'));
  const child = spawn(chromePath, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const pending = new Map();
  const events = [];
  let buffer = '', nextId = 0;
  const fail = error => { for (const { reject } of pending.values()) reject(error); pending.clear(); };
  child.on('error', fail);
  child.on('exit', () => fail(new Error('Chrome exited')));
  child.stdio[4].setEncoding('utf8').on('data', chunk => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop();
    for (const message of messages.map(JSON.parse)) {
      if (message.method) events.push(message);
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
      // A normal exit lets the helper processes finish writing the profile before it is removed.
      const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
      send('Browser.close').catch(() => {});
      await exited;
      clearTimeout(kill);
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { send, close, events };
}

let chrome, bundle;
test.before(async () => { bundle = browserBundle(); chrome = await startChrome(); }, { timeout: 60_000 });
test.after(() => chrome?.close());

async function open(name) {
  const { targetId } = await chrome.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await chrome.send('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async expression => {
    const { result, exceptionDetails } = await chrome.send('Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId);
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
  await evaluate(`window.mount(${JSON.stringify(name)})`);
  await until('!!document.querySelector("form")');
  return {
    sessionId, evaluate, until,
    // Asks exactly when a listener is registered: nothing stays behind on a clean sheet.
    async asks(expected, label) {
      const seen = await evaluate(`(()=>{const event=new Event('beforeunload',{cancelable:true});window.dispatchEvent(event);
        return [event.defaultPrevented,window.listeners];})()`);
      assert.deepEqual(seen, [expected, expected ? 1 : 0], label);
    },
    // What a real user does: change the DOM value through the native setter and fire the native events.
    type: (field, value) => evaluate(`(()=>{const field=document.querySelector('[name="${field}"]');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(value)});
      field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));})()`),
    async submit() {
      const calls = await evaluate('window.calls.length');
      await evaluate('document.querySelector("button").click()');
      await until(`window.calls.length===${calls + 1} && document.querySelector("fieldset").disabled`);
    },
    async reply(result, done) { await evaluate(`window.reply(${JSON.stringify(result)})`); await until(done); },
    text: () => evaluate('document.querySelector("form").textContent'),
    async close() {
      assert.deepEqual(await evaluate('window.errors'), []);
      await chrome.send('Target.closeTarget', { targetId });
    },
  };
}

const alert = text => `document.querySelector('[role=alert]')?.textContent===${JSON.stringify(text)} && !document.querySelector('fieldset').disabled`;
const refused = { error: 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.' };
const forms = {
  paired: { evidence: '', saved: { saved: true }, notice: 'Arkusz nie zapisuje się sam.',
    done: 'document.querySelector("[role=status]")?.textContent.startsWith("Arkusz został oddany.")' },
  observation: { evidence: 'Poprzedni dowód', saved: { entryId: 'e' }, notice: 'Ocena nie zapisuje się sama.',
    done: 'document.querySelector("[role=status]")?.textContent.startsWith("Zapisano wersję oceny 3.")' },
};

for (const [name, form] of Object.entries(forms)) {
  test(`${name}: asks only while the sheet differs from what is saved`, { timeout: 30_000 }, async () => {
    const page = await open(name);
    assert.ok((await page.text()).includes(form.notice));
    await page.asks(false, 'untouched');
    await page.type('evidence', 'Syntetyczny dowód');
    await page.asks(true, 'changed text');
    await page.type('evidence', form.evidence);
    await page.asks(false, 'text changed back');
    const rating = await page.evaluate('document.querySelector("[name=rating]").value');
    await page.type('rating', rating === 'meets' ? 'insufficient_data' : 'meets');
    await page.asks(true, 'changed rating');
    await page.type('rating', rating);
    await page.asks(false, 'rating changed back');
    await page.type('evidence', 'Syntetyczny dowód');
    await page.evaluate('window.unmount()');
    await page.asks(false, 'form left');
    await page.close();
  });

  test(`${name}: asks during a save, after a refusal and after an unknown result, not after a confirmed save`, { timeout: 30_000 }, async () => {
    const page = await open(name);
    await page.type('evidence', 'Syntetyczny dowód');
    for (const result of [refused, unknown]) {
      await page.submit();
      await page.asks(true, 'pending');
      await page.reply(result, alert(result.error));
      await page.asks(true, result.unknown ? 'unknown result' : 'refused');
      assert.equal(await page.evaluate('document.querySelector("[name=evidence]").value'), 'Syntetyczny dowód');
      assert.ok((await page.text()).includes(form.notice));
    }
    await page.submit();
    await page.asks(true, 'pending');
    await page.reply(form.saved, form.done);
    await page.asks(false, 'saved');
    await page.close();
  });

  test(`${name}: a refresh with unsaved text opens the browser question`, { timeout: 30_000 }, async () => {
    const page = await open(name);
    await chrome.send('Page.enable', {}, page.sessionId);
    await page.type('evidence', 'Syntetyczny dowód');
    // Chrome asks only after a real interaction with the page.
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a' }, page.sessionId);
    await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA' }, page.sessionId);
    chrome.send('Page.reload', {}, page.sessionId).catch(() => {});
    const dialog = () => chrome.events.find(event => event.sessionId === page.sessionId && event.method === 'Page.javascriptDialogOpening');
    for (const end = Date.now() + 8000; !dialog() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(dialog()?.params.type, 'beforeunload');
    await chrome.send('Page.handleJavaScriptDialog', { accept: false }, page.sessionId);
    assert.equal(await page.evaluate('document.querySelector("[name=evidence]").value'), 'Syntetyczny dowód', 'staying keeps the text');
    await page.evaluate('window.unmount()');
    await page.close();
  });
}

test('paired: a submitted sheet no longer says that it is not saved', { timeout: 30_000 }, async () => {
  const page = await open('paired');
  await page.submit(); // an untouched sheet („Brak danych”) is a valid one
  await page.asks(true, 'pending');
  await page.reply(forms.paired.saved, forms.paired.done);
  await page.asks(false, 'submitted');
  assert.ok(!(await page.text()).includes(forms.paired.notice));
  await page.close();
});

test('observation: after a save the saved text is the new starting point, and a lost answer still asks', { timeout: 30_000 }, async () => {
  const page = await open('observation');
  await page.type('workSample', 'Nowa praca');
  await page.submit();
  await page.reply(forms.observation.saved, forms.observation.done);
  await page.asks(false, 'saved');
  await page.type('workSample', 'Poprzednia praca');
  await page.asks(true, 'the text from before the save is now a change');
  await page.type('workSample', 'Nowa praca');
  await page.asks(false, 'back to the saved text');
  await page.type('workSample', 'Kolejna praca');
  await page.submit();
  await page.reply(null, alert(unknown.error));
  await page.asks(true, 'no answer from the server');
  assert.deepEqual((await page.evaluate('window.calls')).map(([sent, version]) => [sent.workSample, version]), [['Nowa praca', 2], ['Kolejna praca', 3]]);
  await page.close();
});
