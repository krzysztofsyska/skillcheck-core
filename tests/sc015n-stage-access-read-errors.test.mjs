// ROADMAP R2 SC-015n (issue #850): chwilowy błąd sprawdzenia dostępu przy dodaniu etapu, zapisie postępu etapu
// i ocenie zachowania nie może rzucać wyjątku, bo ekran błędu zastępuje wypełniony formularz.
// Prawdziwe są akcje, companyAccess, accessForSave i wyjątki next/navigation; atrapy tylko dla klienta bazy
// z sesją i next/cache. Testy w Chrome (jak w sc015o) podają prawdziwym formularzom wynik prawdziwej akcji
// i prawdziwy ekran app/error.tsx. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Module, createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import * as assessmentFields from '../lib/assessment-fields.ts';
import * as positionFields from '../lib/position-fields.ts';
import * as behaviorAssessment from '../lib/behavior-assessment.ts';
import * as writeResult from '../lib/write-result.ts';

const id = n => `${String(n).repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), stage: id('d'), position: id('e'),
  user: id('5'), owner: id('6') };
const STAMP = '2026-12-24T10:00:00.000Z', NEXT_STAMP = '2026-12-24T11:00:00.000Z';
const RAW = 'synthetic raw database message';
const SAVE = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const dir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';

const require = createRequire(import.meta.url);
const navigation = require('next/navigation');
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const compile = (file, options) => ts.transpileModule(source(file), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, ...options },
}).outputText;

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(compile(file), absolute);
  return mod.exports;
}

const rows = {
  companies: { id: ids.company, owner_id: ids.owner },
  company_members: { role: 'recruiter' },
  recruitments: { id: ids.recruitment },
  applications: { id: ids.application },
  assessment_stages: { id: ids.stage },
  candidate_assessments: null,
};

// `reads` nadpisuje wynik odczytu tabeli; `user: null` to brak sesji. Każdy zapis (insert, update, RPC) jest rejestrowany.
function setup({ reads = {}, user = { id: ids.user } } = {}) {
  const writes = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      assert.ok(Object.hasOwn(rows, table), 'unexpected table ' + table);
      const query = {
        select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null },
        insert() {
          writes.push(table);
          return Object.assign(Promise.resolve({ data: null, error: null }), {
            select: () => ({ single: async () => ({ data: { updated_at: NEXT_STAMP }, error: null }) }),
          });
        },
        update() { writes.push(table); return query; },
      };
      return query;
    },
    async rpc(name) { writes.push(name); return { data: 1, error: null }; },
  };
  const next = { 'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation };
  const mocks = {
    ...next,
    [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'company-access']: load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } }),
    [lib + 'assessment-fields']: assessmentFields,
    [lib + 'position-fields']: positionFields,
    [lib + 'behavior-assessment']: behaviorAssessment,
    [lib + 'write-result']: writeResult,
  };
  return { actions: file => load(dir + file + '.ts', mocks), writes, revalidated };
}

function form(values) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const area = positionFields.behaviorAreas[0][0];
const route = { companyId: ids.company, recruitmentId: ids.recruitment, applicationId: ids.application };
// typed/chosen: to, co rekruter wpisuje i wybiera w formularzu; te same wartości dostaje akcja.
const cases = [
  { name: 'addAssessmentStage', file: 'assessment-actions', write: 'assessment_stages', saved: { saved: true },
    typed: { name: 'Rozmowa', description: 'Syntetyczny opis etapu.' }, chosen: { sequence: '7' },
    run: (action, data) => action(ids.company, ids.recruitment, {}, data),
    component: 'StageForm', props: { companyId: ids.company, recruitmentId: ids.recruitment, nextSequence: 1 } },
  { name: 'saveAssessmentProgress', file: 'assessment-actions', write: 'candidate_assessments',
    saved: { saved: true, updatedAt: NEXT_STAMP },
    typed: { notes: 'Syntetyczna notatka z etapu.' }, chosen: { status: 'completed' },
    run: (action, data) => action(ids.company, ids.recruitment, ids.application, ids.stage, {}, data),
    component: 'AssessmentForm', props: { ...route, stageId: ids.stage } },
  { name: 'saveBehaviorAssessment', file: 'behavior-actions', write: 'save_behavior_assessment', saved: { saved: true },
    typed: { evidence: 'Syntetyczne działanie i rezultat.' }, chosen: { rating: 'meets' },
    run: (action, data) => action(ids.company, ids.recruitment, ids.application, area, 0, ids.position, STAMP, {}, data),
    component: 'BehaviorForm', props: { ...route, areaKey: area, positionId: ids.position, positionUpdatedAt: STAMP } },
];

async function perform(item, options) {
  const run = setup(options), log = console.error;
  console.error = () => {};
  try { run.result = await item.run(run.actions(item.file)[item.name], form({ ...item.typed, ...item.chosen })); }
  catch (error) { run.thrown = error; }
  finally { console.error = log; }
  return run;
}
const failing = table => ({ reads: { [table]: { data: null, error: { code: '57014', message: RAW } } } });
const untouched = run => { assert.deepEqual(run.writes, []); assert.deepEqual(run.revalidated, []); };

for (const item of cases) {
  for (const table of ['companies', 'company_members']) test(`${item.name}: chwilowy błąd odczytu ${table} nie rzuca wyjątku`, async () => {
    const run = await perform(item, failing(table));
    assert.equal(run.thrown, undefined);
    // Dokładny wynik: jedno zdanie, bez surowego błędu bazy.
    assert.deepEqual(run.result, { error: SAVE });
    untouched(run);
  });
  // SC-015q (#899): zapis statusu etapu bez sesji nie przekierowuje; notatka zostaje w formularzu.
  if (item.name === 'saveAssessmentProgress') test(`${item.name}: brak sesji zostaje w formularzu i mówi, że nic nie zapisano`, async () => {
    const run = await perform(item, { user: null });
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, { error: 'Sesja wygasła. Nic nie zapisano: notatka i wybrany status zostają w formularzu. '
      + 'Zaloguj się w innej karcie przeglądarki, wróć tutaj i kliknij „Zapisz status etapu”.' });
    untouched(run);
  });
  else test(`${item.name}: brak sesji nadal przekierowuje do logowania`, async () => {
    const run = await perform(item, { user: null });
    assert.match(String(run.thrown?.digest), /^NEXT_REDIRECT;.*\/login;/);
    untouched(run);
  });
  test(`${item.name}: brak firmy to nadal „nie znaleziono”`, async () => {
    const run = await perform(item, { reads: { companies: { data: null, error: null } } });
    assert.match(String(run.thrown?.digest), /^NEXT_HTTP_ERROR_FALLBACK;404$/);
    untouched(run);
  });
  test(`${item.name}: osoba tylko z odczytem czyta dotychczasową odmowę`, async () => {
    const run = await perform(item, { reads: { company_members: { data: { role: 'viewer' }, error: null } } });
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, { error: READ_ONLY });
    untouched(run);
  });
  test(`${item.name}: udany zapis bez zmian`, async () => {
    const run = await perform(item);
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, item.saved);
    assert.deepEqual(run.writes, [item.write]);
    assert.equal(run.revalidated.length, 1);
  });
}

function browserBundle() {
  const modules = {}, jsx = { jsx: ts.JsxEmit.ReactJSX };
  for (const [name, packageName, file] of [
    ['react', 'react', 'react.development.js'],
    ['react/jsx-runtime', 'react', 'react-jsx-runtime.development.js'],
    ['react-dom', 'react-dom', 'react-dom.development.js'],
    ['react-dom/client', 'react-dom', 'react-dom-client.development.js'],
    ['scheduler', 'scheduler', 'scheduler.development.js'],
  ]) modules[name] = readFileSync(join(dirname(require.resolve(packageName)), 'cjs', file), 'utf8');
  modules['../../../../components/submit-button'] = compile('app/components/submit-button.tsx', jsx);
  for (const name of ['assessment-fields', 'interview-decision', 'behavior-assessment', 'write-result']) modules[lib + name] = compile(`lib/${name}.ts`);
  const action = name => `exports.${name}=(...args)=>window.server(Object.fromEntries(args.at(-1)));`;
  modules['next/navigation'] = 'exports.unstable_rethrow=()=>{};';
  modules['./assessment-actions'] = action('addAssessmentStage') + action('saveAssessmentProgress');
  modules['./behavior-actions'] = action('saveBehaviorAssessment');
  // Autozapis notatki to osobna akcja (interview-actions.ts, poza zakresem): tutaj nigdy nie odpowiada.
  modules['./interview-actions'] = 'exports.autosaveInterviewNote=()=>new Promise(()=>{});';
  modules.assessment = compile(dir + 'assessment-forms.tsx', jsx);
  modules.behavior = compile(dir + 'behavior-form.tsx', jsx);
  modules.error = compile('app/error.tsx', jsx);
  return `(() => {
  const process={env:{NODE_ENV:'development'}},cache={};
  const modules={${Object.entries(modules).map(([name, code]) => JSON.stringify(name) + ':(module,exports,require)=>{' + code + '\n}').join(',')}};
  function require(name){if(!cache[name]){const module=cache[name]={exports:{}};modules[name](module,module.exports,require);}return cache[name].exports;}
  const React=require('react');
  class Boundary extends React.Component{
    state={failed:false};
    static getDerivedStateFromError(){return {failed:true};}
    render(){return this.state.failed?React.createElement(require('error').default,{reset(){}}):this.props.children;}
  }
  window.calls=[];window.replies=[];window.resets=0;
  document.addEventListener('reset',()=>window.resets++,true);
  window.mount=(name,props)=>{
    const component=require('assessment')[name]??require('behavior')[name];
    require('react-dom/client').createRoot(document.getElementById('root'))
      .render(React.createElement(Boundary,null,React.createElement(component,props)));
  };
  window.server=async sent=>{
    window.calls.push(sent);
    const reply=window.replies.shift();
    await new Promise(resolve=>setTimeout(resolve,20));
    if(!reply||reply.thrown)throw new Error('server action failed');
    return reply.result;
  };
})();`;
}

const chromePath = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/usr/bin/chromium-browser'].find(path => path && existsSync(path));

async function startChrome() {
  assert.ok(chromePath, 'Chrome is required: set SKILLCHECK_TEST_CHROME to a Chrome or Chromium binary.');
  const profile = mkdtempSync(join(tmpdir(), 'sc015n-'));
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
    for (const message of messages.map(text => JSON.parse(text))) {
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

async function open(item) {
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
  await evaluate(`window.mount(${JSON.stringify(item.component)},${JSON.stringify(item.props)})`);
  await until('!!document.querySelector("form")');
  for (const [name, text] of Object.entries(item.typed)) {
    await evaluate(`document.querySelector('[name="${name}"]').focus()`);
    await chrome.send('Input.insertText', { text }, sessionId);
  }
  // Wybór użytkownika: natywna zmiana wartości pola i zdarzenia przeglądarki.
  for (const [name, value] of Object.entries(item.chosen)) await evaluate(`(()=>{
    const field=document.querySelector('[name="${name}"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(value)});
    field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  return {
    evaluate,
    fields: () => evaluate(`Object.fromEntries(${JSON.stringify(Object.keys({ ...item.typed, ...item.chosen }))}
      .map(name=>[name,document.querySelector('[name="'+name+'"]')?.value??null]))`),
    sent: () => evaluate('window.calls'),
    // Wysyła formularz i czeka na koniec akcji razem z resetem formularza przez React albo na ekran błędu.
    async submit(reply) {
      const resets = await evaluate('window.resets');
      await evaluate(`window.replies.push(${JSON.stringify(reply)})`);
      await evaluate('document.querySelector("form").requestSubmit()');
      await until(`!!document.querySelector("h1") || (window.resets>${resets} && window.replies.length===0)`);
    },
    alert: () => evaluate('document.querySelector("[role=alert]")?.textContent ?? null'),
    text: () => evaluate('document.body.textContent'),
    close: () => chrome.send('Target.closeTarget', { targetId }),
  };
}

for (const item of cases) {
  const filled = { ...item.typed, ...item.chosen };
  test(`${item.component} w Chrome: wyjątek z akcji zastępuje formularz ekranem błędu`, { timeout: 30_000 }, async () => {
    const page = await open(item);
    assert.deepEqual(await page.fields(), filled);
    await page.submit({ thrown: true });
    assert.match(await page.text(), /Nie udało się wczytać strony/);
    assert.equal(await page.evaluate('document.querySelector("form")'), null);
    await page.close();
  });
  test(`${item.component} w Chrome: po chwilowym błędzie dostępu wpisana treść zostaje i można ponowić`, { timeout: 30_000 }, async () => {
    const run = await perform(item, failing('companies'));
    const page = await open(item);
    await page.submit(run.thrown ? { thrown: true } : { result: run.result });
    assert.equal(await page.alert(), SAVE);
    assert.deepEqual(await page.fields(), filled);
    assert.ok(!(await page.text()).includes(RAW));
    await page.submit({ result: item.saved });
    assert.equal(await page.alert(), null);
    const sent = await page.sent();
    assert.equal(sent.length, 2);
    for (const call of sent) for (const [name, value] of Object.entries(filled)) assert.equal(call[name], value);
    await page.close();
  });
}
