// SC-015o (#859): React 19 resets a <form action> after every action, also a refused one.
// The status select of a stage and the candidate's stage select must keep the chosen value,
// so that a retry never sends a value the user did not choose.
//
// The installed ReactDOM runs in real Chrome (native form reset does not exist in
// react-test-renderer). Chrome is driven over its DevTools pipe, so this needs no extra
// dependency: GitHub's ubuntu runners ship Google Chrome. Only the server actions are
// replaced. All data is synthetic.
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
  modules['../../../../components/submit-button'] = compile('app/components/submit-button.tsx');
  modules['../../../../../lib/assessment-fields'] = compile('lib/assessment-fields.ts');
  modules['../../../../../lib/interview-decision'] = compile('lib/interview-decision.ts');
  modules['../../../../../lib/write-result'] = compile('lib/write-result.ts');
  modules['next/navigation'] = 'exports.unstable_rethrow=()=>{};';
  modules['./assessment-actions'] =
    'exports.saveAssessmentProgress=(c,r,a,s,previous,form)=>window.server("status",Object.fromEntries(form));';
  modules['./interview-actions'] =
    'exports.moveCandidateStage=(c,r,a,opened,previous,form)=>(window.opened??=[]).push(opened)&&window.server("move",Object.fromEntries(form));'
    + 'exports.autosaveInterviewNote=(c,r,a,s,note,version)=>window.server("autosave",{note,version});';
  modules.forms = compile('app/dashboard/[companyId]/recruitments/[recruitmentId]/assessment-forms.tsx');
  return `(() => {
  const process={env:{NODE_ENV:'development'}},cache={};
  const modules={${Object.entries(modules).map(([name, source]) => JSON.stringify(name) + ':(module,exports,require)=>{' + source + '\n}').join(',')}};
  function require(name){if(!cache[name]){const module=cache[name]={exports:{}};modules[name](module,module.exports,require);}return cache[name].exports;}
  const React=require('react');
  let mounted,name;
  const render=props=>mounted.render(React.createElement(require('forms')[name],props));
  window.calls=[];window.replies={status:[],move:[],autosave:[]};window.resets=0;window.errors=[];
  window.addEventListener('error',event=>window.errors.push(event.message));
  window.addEventListener('unhandledrejection',event=>window.errors.push(String(event.reason)));
  document.addEventListener('reset',()=>window.resets++,true);
  window.mount=(component,props)=>{name=component;mounted=require('react-dom/client').createRoot(document.getElementById('root'));render(props);};
  window.refresh=render;
  window.server=async(kind,sent)=>{
    window.calls.push({kind,sent});
    const reply=window.replies[kind].shift();
    if(!reply)throw new Error('Unexpected server call: '+kind);
    await new Promise(resolve=>setTimeout(resolve,20));
    if(reply.fails)throw new Error('Synthetic connection error');
    // A revalidated page arrives in a transition together with the action result.
    if(reply.refresh)React.startTransition(()=>render(reply.refresh));
    return reply.result;
  };
})();`;
}

const chromePath = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/usr/bin/chromium-browser'].find(path => path && existsSync(path));

async function startChrome() {
  assert.ok(chromePath, 'Chrome is required: set SKILLCHECK_TEST_CHROME to a Chrome or Chromium binary.');
  const profile = mkdtempSync(join(tmpdir(), 'sc015o-'));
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

async function open(component, props) {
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
  await evaluate(`window.mount(${JSON.stringify(component)},${JSON.stringify(props)})`);
  await until('!!document.querySelector("form")');
  return {
    evaluate, until,
    value: name => evaluate(`document.querySelector('[name="${name}"]').value`),
    // What a real user choice does: change the DOM value and fire the native events.
    select: (name, value) => evaluate(`(()=>{const field=document.querySelector('[name="${name}"]');field.value=${JSON.stringify(value)};
      field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));})()`),
    type: async (name, text) => {
      await evaluate(`document.querySelector('[name="${name}"]').focus()`);
      await chrome.send('Input.insertText', { text }, sessionId);
    },
    reply: (kind, value) => evaluate(`window.replies[${JSON.stringify(kind)}].push(${JSON.stringify(value)})`),
    calls: kind => evaluate(`window.calls.filter(call=>call.kind===${JSON.stringify(kind)}).map(call=>call.sent)`),
    // Submit and wait until React has finished the action and reset the form.
    async submit() {
      const resets = await evaluate('window.resets');
      await until('!document.querySelector("button[type=submit]").disabled');
      await evaluate('document.querySelector("button[type=submit]").click()');
      await until(`window.resets>${resets} && !document.querySelector("button[type=submit]").disabled`);
    },
    alert: () => evaluate('document.querySelector("[role=alert]")?.textContent ?? null'),
    async close() {
      assert.deepEqual(await evaluate('window.errors'), []);
      await chrome.send('Target.closeTarget', { targetId });
    },
  };
}

const route = { companyId: 'company', recruitmentId: 'recruitment', applicationId: 'application' };
const stages = [{ id: 'stage-1', name: 'Rozmowa' }, { id: 'stage-2', name: 'Zadanie' }];
const refused = { result: { error: 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.' } };
const note = 'Syntetyczna notatka z etapu.';
const afterAutosavePause = () => new Promise(resolve => setTimeout(resolve, 1300));

test('stage status: a refused save keeps the chosen status and the retry sends it', { timeout: 30_000 }, async () => {
  const page = await open('AssessmentForm', { ...route, stageId: 'stage-1' });
  await page.type('notes', note);
  await page.select('status', 'skipped');
  await page.reply('status', refused);
  await page.reply('autosave', { result: { saved: true, updatedAt: 'version-1' } });
  await page.submit();
  assert.equal(await page.alert(), refused.result.error);
  assert.equal(await page.value('status'), 'skipped', 'the chosen status stays selected after a refusal');
  assert.equal(await page.value('notes'), note);

  // The note that the refused save did not store is still autosaved.
  await page.until('document.body.textContent.includes("Notatka zapisana.")');
  assert.deepEqual(await page.calls('autosave'), [{ note, version: null }]);

  await page.reply('status', { result: { saved: true, updatedAt: 'version-2' } });
  await page.submit();
  assert.deepEqual((await page.calls('status')).map(({ status, notes, expectedUpdatedAt }) => ({ status, notes, expectedUpdatedAt })), [
    { status: 'skipped', notes: note, expectedUpdatedAt: '' },
    { status: 'skipped', notes: note, expectedUpdatedAt: 'version-1' },
  ]);
  assert.equal(await page.value('status'), 'skipped');
  await page.close();
});

test('stage status: after a successful save the select shows the saved status', { timeout: 30_000 }, async () => {
  const page = await open('AssessmentForm', { ...route, stageId: 'stage-1',
    assessment: { status: 'in_progress', notes: null, updated_at: 'version-1' } });
  await page.type('notes', note);
  await page.select('status', 'completed');
  await page.reply('status', { result: { saved: true, updatedAt: 'version-2' } });
  await page.submit();
  assert.equal(await page.value('status'), 'completed', 'the saved status stays selected');
  assert.equal(await page.value('notes'), note);
  assert.equal(await page.value('expectedUpdatedAt'), 'version-2');
  await afterAutosavePause();
  assert.deepEqual(await page.calls('autosave'), [], 'the status save already stored the note');
  await page.close();
});

// SC-015p (#881): autosave runs in the background, so nothing else tells the user that it failed.
for (const [name, reply, sentence] of [
  ['a rejected call (connection error)', { fails: true }, 'Nie wiemy, czy notatka została zapisana. Skopiuj ją, odśwież stronę i sprawdź.'],
  ['a refusal without access', { result: { error: 'Syntetyczna odmowa.' } }, 'Syntetyczna odmowa.'],
]) {
  test(`note autosave: ${name} says so, keeps the note and the next save works`, { timeout: 30_000 }, async () => {
    const page = await open('AssessmentForm', { ...route, stageId: 'stage-1' });
    await page.reply('autosave', reply);
    await page.type('notes', note);
    const status = 'document.querySelector("form p[role=status]").textContent';
    await page.until(`${status}===${JSON.stringify(sentence)}`);
    assert.equal(await page.value('notes'), note);
    await page.until('!document.querySelector("button[type=submit]").disabled');

    await page.reply('autosave', { result: { saved: true, updatedAt: 'version-1' } });
    await page.type('notes', ' Dalej.');
    await page.until(`${status}==="Notatka zapisana."`);
    assert.deepEqual(await page.calls('autosave'), [{ note, version: null }, { note: note + ' Dalej.', version: null }]);
    await page.close();
  });
}

test('candidate stage: a refused save keeps the chosen stage and the retry sends it', { timeout: 30_000 }, async () => {
  const page = await open('CandidateStageForm', { ...route, current: { stageId: null, eventId: null }, stages });
  await page.select('stageId', 'stage-2');
  await page.reply('move', refused);
  await page.submit();
  assert.equal(await page.alert(), refused.result.error);
  assert.equal(await page.value('stageId'), 'stage-2', 'the chosen stage stays selected after a refusal');

  await page.reply('move', { result: { saved: true, savedVersion: { stageId: 'stage-2', eventId: 'event-1' } }, refresh: { ...route, current: { stageId: 'stage-2', eventId: 'event-1' }, stages } });
  await page.submit();
  assert.deepEqual(await page.calls('move'), [{ stageId: 'stage-2' }, { stageId: 'stage-2' }]);
  assert.equal(await page.value('stageId'), 'stage-2');
  assert.equal(await page.alert(), null);
  await page.close();
});

// SC-015aa (#1130): another form on the page refreshes its data after a refused move.
test('candidate stage: after a refusal a page refresh keeps the chosen stage and the retry sends the originally shown one', { timeout: 30_000 }, async () => {
  const shown = { stageId: 'stage-1', eventId: 'event-1' };
  const page = await open('CandidateStageForm', { ...route, current: shown, stages });
  await page.select('stageId', 'stage-2');
  await page.reply('move', refused);
  await page.submit();
  await page.evaluate(`window.refresh(${JSON.stringify({ ...route, current: { stageId: null, eventId: 'event-2' }, stages })})`);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await page.value('stageId'), 'stage-2', 'the chosen stage survives the refresh');
  await page.reply('move', refused);
  await page.submit();
  assert.deepEqual(await page.calls('move'), [{ stageId: 'stage-2' }, { stageId: 'stage-2' }]);
  assert.deepEqual(await page.evaluate('window.opened'), [shown, shown]);
  await page.close();
});

for (const [moment, target] of [['with', 'stage-2'], ['with', ''], ['after', 'stage-2'], ['after', '']]) {
  test(`candidate stage: saved "${target || 'unassigned'}" is shown when the page refreshes ${moment} the result`,
    { timeout: 30_000 }, async () => {
      const props = { ...route, current: { stageId: 'stage-1', eventId: 'event-1' }, stages };
      const saved = { ...props, current: { stageId: target || null, eventId: 'event-2' } };
      const page = await open('CandidateStageForm', props);
      await page.select('stageId', target);
      await page.reply('move', { result: { saved: true, savedVersion: saved.current }, ...(moment === 'with' && { refresh: saved }) });
      await page.submit();
      if (moment === 'after') await page.evaluate(`window.refresh(${JSON.stringify(saved)})`);
      await page.until(`document.querySelector('[name="stageId"]').value===${JSON.stringify(target)}`);
      // A later native reset must also lead to the saved stage, not to the previous one.
      await page.evaluate('document.querySelector("form").reset()');
      assert.equal(await page.value('stageId'), target);
      await page.close();
    });
}
