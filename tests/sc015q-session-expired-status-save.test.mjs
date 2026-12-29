// ROADMAP R2 SC-015q (issue #899): bez sesji zapis statusu etapu nie przekierowuje do logowania. Zostaje
// w formularzu z notatką i wybranym statusem, a odpowiedź mówi, że nic nie zapisano i żeby zalogować się
// w innej karcie (jak autozapis notatki, SC-015p). Przekierowanie działa tak samo dla /login i /login?next=...
// (PR #903). Nic nie jest zapisane ani odczytane bez sesji. Pozostałe przypadki bez zmian.
// Prawdziwe są saveAssessmentProgress, companyAccess, accessForSave, lib/action-access i wyjątki next/navigation;
// atrapy tylko dla klienta bazy z sesją i next/cache. W Chrome: prawdziwy AssessmentForm, a akcja zastąpiona
// jak w sc015o. Dane syntetyczne.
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

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const ids = { company: id('a'), recruitment: id('b'), application: id('c'), stage: id('d'), user: id('5'), owner: id('6') };
const NEXT_STAMP = '2026-12-24T11:00:00.000Z';
const RAW = 'synthetic raw database message';
const SESSION = 'Sesja wygasła. Nic nie zapisano: notatka i wybrany status zostają w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, wróć tutaj i kliknij „Zapisz status etapu”.';
const SAVE = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const note = 'Syntetyczna notatka z rozmowy.';
const LOGIN_PATHS = ['/login', '/login?next=%2Fdashboard%2Fsynthetic%2Frecruitments%2Fx'];
const dir = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/', lib = '../../../../../lib/';

const require = createRequire(import.meta.url);
const navigation = require('next/navigation');
const source = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(ts.transpileModule(source(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, absolute);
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

// `reads` nadpisuje wynik odczytu tabeli; `user: null` to brak sesji. `queries` zlicza każdy odczyt, `writes` każdy zapis.
async function perform(call, { reads = {}, user = { id: ids.user }, login = '/login' } = {}) {
  const run = { writes: [], queries: [], revalidated: [] };
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      assert.ok(Object.hasOwn(rows, table), 'unexpected table ' + table);
      run.queries.push(table);
      let written = false;
      const write = kind => () => { written = true; run.writes.push(`${kind} ${table}`); return query; };
      const query = {
        select() { return query; }, eq() { return query; },
        insert: write('insert'), update: write('update'), delete: write('delete'),
        maybeSingle: async () => written
          ? { data: { id: ids.stage, updated_at: NEXT_STAMP }, error: null }
          : reads[table] ?? { data: rows[table], error: null },
        single: async () => ({ data: { updated_at: NEXT_STAMP }, error: null }),
      };
      return query;
    },
    async rpc(name) { run.writes.push('rpc ' + name); return { data: null, error: null }; },
  };
  const next = { 'next/cache': { revalidatePath: path => run.revalidated.push(path) }, 'next/navigation': navigation };
  // companyAccess dostaje prawdziwy wyjątek przekierowania na badany adres logowania, niezależnie od tego, jak go buduje.
  const access = { ...navigation, redirect: path => {
    assert.match(path, /^\/login(\?|$)/, 'companyAccess leads to login');
    navigation.redirect(login);
  } };
  const actions = load(dir + 'assessment-actions.ts', {
    ...next,
    [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'company-access']: load('lib/company-access.ts', { ...next, 'next/navigation': access, './supabase/server': { createClient: async () => client } }),
    [lib + 'assessment-fields']: assessmentFields,
  });
  const log = console.error;
  console.error = () => {};
  try { run.result = await call(actions); }
  catch (error) { run.thrown = error; }
  finally { console.error = log; }
  return run;
}

function form(values = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const { company, recruitment, application, stage } = ids;
// Te same wartości, które rekruter wpisał i wybrał w formularzu.
const save = a => a.saveAssessmentProgress(company, recruitment, application, stage, {},
  form({ notes: note, status: 'completed', expectedUpdatedAt: '' }));
const noWrite = run => { assert.deepEqual(run.writes, []); assert.deepEqual(run.revalidated, []); };
const refused = (run, sentence) => {
  assert.equal(run.thrown, undefined);
  assert.deepEqual(run.result, { error: sentence });
  noWrite(run);
};

for (const login of LOGIN_PATHS) {
  const variant = login === '/login' ? 'zwykłe logowanie' : 'logowanie z ?next=';
  test(`saveAssessmentProgress (${variant}): brak sesji zostawia formularz i mówi, że nic nie zapisano`, async () => {
    const run = await perform(save, { user: null, login });
    refused(run, SESSION);
    assert.deepEqual(run.queries, [], 'no data read without a session');
  });
}

test('saveAssessmentProgress: brak firmy to nadal „nie znaleziono”', async () => {
  const run = await perform(save, { reads: { companies: { data: null, error: null } } });
  assert.match(String(run.thrown?.digest), /^NEXT_HTTP_ERROR_FALLBACK;404$/);
  noWrite(run);
});

for (const table of ['companies', 'company_members']) test(`saveAssessmentProgress: chwilowy błąd odczytu ${table} mówi, że nic nie zapisano`, async () => {
  for (const code of ['57014', '', undefined])
    refused(await perform(save, { reads: { [table]: { data: null, error: { code, message: RAW } } } }), SAVE);
});

test('saveAssessmentProgress: osoba tylko z odczytem czyta dotychczasową odmowę', async () => {
  refused(await perform(save, { reads: { company_members: { data: { role: 'viewer' }, error: null } } }), READ_ONLY);
});

test('saveAssessmentProgress: udany zapis bez zmian', async () => {
  const run = await perform(save);
  assert.equal(run.thrown, undefined);
  assert.deepEqual(run.result, { saved: true, updatedAt: NEXT_STAMP });
  assert.deepEqual(run.writes, ['insert candidate_assessments']);
  assert.equal(run.revalidated.length, 1);
});

test('isLoginRedirect: /login i /login?next=... tak, notFound i inne wyjątki nie', () => {
  const actionAccess = load('lib/action-access.ts', { 'next/navigation': navigation });
  for (const digest of ['NEXT_REDIRECT;replace;/login;307;', 'NEXT_REDIRECT;push;/login?next=%2Fdashboard%2Fx;307;'])
    assert.equal(actionAccess.isLoginRedirect({ digest }), true, digest);
  for (const error of [{ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' }, { digest: 'NEXT_REDIRECT;replace;/dashboard;307;' }, new Error('x'), null])
    assert.equal(actionAccess.isLoginRedirect(error), false);
});

// Chrome: prawdziwy AssessmentForm; akcja zastąpiona atrapą, która zwraca zaplanowaną odpowiedź (jak w sc015o).
const chromePath = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/usr/bin/chromium-browser'].find(path => path && existsSync(path));

function compile(path) {
  return ts.transpileModule(source(path), {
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
  modules['./assessment-actions'] = 'exports.saveAssessmentProgress=(c,r,a,s,previous,form)=>window.server("status",Object.fromEntries(form));'
    + 'exports.addAssessmentStage=()=>({});';
  // Autozapis notatki działa w tle; w tym teście jego odpowiedź nie jest przedmiotem sprawdzenia.
  modules['./interview-actions'] = 'exports.autosaveInterviewNote=(c,r,a,s,note,version)=>window.server("autosave",{note,version});'
    + 'exports.moveCandidateStage=()=>({});exports.saveHumanDecision=()=>({});exports.renameRecruitmentStage=()=>({});'
    + 'exports.reorderRecruitmentStage=()=>({});exports.removeUnusedRecruitmentStage=()=>({});';
  modules.forms = compile(dir + 'assessment-forms.tsx');
  return `(() => {
  const process={env:{NODE_ENV:'development'}},cache={};
  const modules={${Object.entries(modules).map(([name, text]) => JSON.stringify(name) + ':(module,exports,require)=>{' + text + '\n}').join(',')}};
  function require(name){if(!cache[name]){const module=cache[name]={exports:{}};modules[name](module,module.exports,require);}return cache[name].exports;}
  const React=require('react');
  window.calls=[];window.replies={status:[],autosave:[]};
  window.mount=props=>require('react-dom/client').createRoot(document.getElementById('root'))
    .render(React.createElement(require('forms').AssessmentForm,props));
  window.server=async(kind,sent)=>{
    window.calls.push({kind,sent});
    const reply=window.replies[kind].shift();
    await new Promise(resolve=>setTimeout(resolve,20));
    if(!reply)return {error:'Syntetyczna odpowiedź: brak zaplanowanej odpowiedzi.'};
    return reply.result;
  };
})();`;
}

async function startChrome() {
  assert.ok(chromePath, 'Chrome is required: set SKILLCHECK_TEST_CHROME to a Chrome or Chromium binary.');
  const profile = mkdtempSync(join(tmpdir(), 'sc015q-'));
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
    rmSync(profile, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  };
  return { send, close };
}

let chrome, bundle;
test.before(async () => { bundle = browserBundle(); chrome = await startChrome(); }, { timeout: 60_000 });
test.after(() => chrome?.close());

async function open() {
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
  await evaluate(`window.mount(${JSON.stringify({ companyId: ids.company, recruitmentId: ids.recruitment,
    applicationId: ids.application, stageId: ids.stage })})`);
  await until('!!document.querySelector("form")');
  return {
    evaluate, until,
    async type(text) {
      await evaluate('document.querySelector(\'[name="notes"]\').focus()');
      await chrome.send('Input.insertText', { text }, sessionId);
    },
    // Wybór użytkownika: natywna zmiana wartości pola i zdarzenia przeglądarki.
    async select(value) {
      await evaluate(`(()=>{
        const field=document.querySelector('[name="status"]');
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,${JSON.stringify(value)});
        field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    },
    fields: () => evaluate(`({
      status: document.querySelector('[name="status"]').value,
      notes: document.querySelector('[name="notes"]').value })`),
    // Odpowiedź akcji i czekanie, aż React pokaże wynik (komunikat błędu albo brak komunikatu).
    async submit(reply, calls) {
      await evaluate(`window.replies.status.push(${JSON.stringify(reply)})`);
      await evaluate('document.querySelector("form").requestSubmit()');
      await until(`window.calls.filter(call=>call.kind==="status").length===${calls} && window.replies.status.length===0`);
      await new Promise(resolve => setTimeout(resolve, 150));
    },
    alert: () => evaluate('document.querySelector("[role=alert]")?.textContent ?? null'),
    statusCalls: () => evaluate('window.calls.filter(call=>call.kind==="status").map(call=>call.sent)'),
    close: () => chrome.send('Target.closeTarget', { targetId }),
  };
}

test('AssessmentForm w Chrome: brak sesji zostawia notatkę i status, mówi, że nic nie zapisano, a kolejny zapis działa',
  { timeout: 30_000 }, async () => {
    const page = await open();
    await page.type(note);
    await page.select('completed');
    await page.submit({ result: { error: SESSION } }, 1);
    assert.equal(await page.alert(), SESSION);
    assert.deepEqual(await page.fields(), { status: 'completed', notes: note });

    await page.submit({ result: { saved: true, updatedAt: NEXT_STAMP } }, 2);
    assert.equal(await page.alert(), null);
    assert.deepEqual(await page.fields(), { status: 'completed', notes: note });
    const sent = await page.statusCalls();
    assert.equal(sent.length, 2);
    for (const call of sent) {
      assert.equal(call.notes, note);
      assert.equal(call.status, 'completed');
    }
    await page.close();
  });
