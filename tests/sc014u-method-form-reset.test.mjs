// ROADMAP R1 SC-014u (issue #865): profil metody stanowiska. Dwa błędy po odmownym zapisie:
// 1. React 19 resetuje formularz po każdej akcji, więc listy (poziom odpowiedzialności, metoda oceny) wracały
//    w DOM do pozycji początkowej, choć stan pamiętał wybór — ponowny zapis wysyłał niewybraną wartość.
// 2. Chwilowy błąd wczytania firmy rzucał wyjątek z akcji i ekran błędu zastępował wypełniony formularz.
// Część pierwsza: prawdziwe method-form.tsx i ReactDOM w Chrome (reset formularza istnieje tylko w
// przeglądarce), atrapa tylko dla akcji serwera. Część druga: prawdziwa akcja, companyAccess, accessForSave
// i wyjątki next/navigation; atrapy tylko dla klienta bazy i next/cache. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as method from '../lib/method-profile.ts';
import * as writeResult from '../lib/write-result.ts';

const require = createRequire(import.meta.url);
const folder = 'app/dashboard/[companyId]/positions/[positionId]/metoda/';
const compile = file => ts.transpileModule(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
const companyId = '10000000-0000-4000-8000-000000000001', positionId = '10000000-0000-4000-8000-000000000002';

// --- formularz w Chrome ------------------------------------------------------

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
  modules['./actions'] = 'exports.saveMethodProfile = (...args) => window.serverAction(args.at(-1));';
  modules['../../../../../../lib/method-profile'] = compile('lib/method-profile.ts');
  modules.form = compile(folder + 'method-form.tsx');
  return `(() => {
    const process = { env: { NODE_ENV: 'development' } }, cache = {};
    const modules = {${Object.entries(modules).map(([name, source]) => JSON.stringify(name) + ':(module,exports,require)=>{' + source + '\n}').join(',')}};
    function require(name) { if (!cache[name]) { const module = cache[name] = { exports: {} }; modules[name](module, module.exports, require); } return cache[name].exports; }
    const React = require('react');
    let root;
    window.mount = props => {
      root ??= require('react-dom/client').createRoot(document.getElementById('root'));
      root.render(React.createElement(require('form').MethodForm, props));
    };
    window.calls = []; window.resets = 0;
    document.addEventListener('reset', () => window.resets++, true);
    window.serverAction = form => new Promise(resolve => {
      window.calls.push([...form]);
      window.answer = (result, next) => { if (next) React.startTransition(() => window.mount(next)); resolve(result); };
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
  const profile = mkdtempSync(join(tmpdir(), 'sc014u-'));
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
    errors,
    mount: async props => {
      await run(props => window.mount(props), props);
      await waitFor('!!document.querySelector("form")');
    },
    // Wybór z listy i wpisanie tekstu tak, jak widzi to React: natywny setter i zdarzenie od przeglądarki.
    fill: async values => {
      for (const [name, value] of Object.entries(values)) await run((name, value) => {
        const field = document.querySelector(`[name="${name}"]`);
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
        field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      }, name, value);
    },
    alert: () => run(() => document.querySelector('[role="alert"]')?.textContent ?? ''),
    shown: names => run(names => Object.fromEntries(names.map(name => [name, document.querySelector(`[name="${name}"]`).value])), names),
    // Klika przycisk, podaje wynik akcji i czeka, aż React wykona reset i pokaże komunikat.
    async submit(intent, result, next) {
      const [calls, resets] = await run(() => [window.calls.length, window.resets]);
      await click(`button[value="${intent}"]`);
      await waitFor(`window.calls.length === ${calls + 1}`);
      await run((result, next) => window.answer(result, next), result, next ?? null);
      await waitFor(`window.resets === ${resets + 1} && !!document.querySelector('[role="${result.error ? 'alert' : 'status'}"]')
        && !document.querySelector('button[type="submit"]').disabled`);
      return Object.fromEntries(await run(() => window.calls.at(-1)));
    },
  };
}

const row = competency => ({ competency, evidence: '', method: '', justification: '', criteria: [], limits: '' });
const content = (level, first, second) => ({ goal: '', expectedOutcome: '', constraints: '', responsibilityLevel: level,
  matrix: [{ ...row('Planowanie'), method: first }, { ...row('Negocjacje'), method: second }] });
const props = (initial, revision) => ({ companyId, positionId, initial, revision, staleCompetencies: [] });
const names = ['responsibilityLevel', 'matrix.0.method', 'matrix.1.method', 'goal', 'matrix.0.evidence', 'matrix.1.criteria'];
const picked = (values) => Object.fromEntries(names.map(name => [name, values[name]]));
const choice = { responsibilityLevel: 'director', 'matrix.0.method': 'interview', 'matrix.1.method': 'case_study',
  goal: 'Cel wpisany przez rekrutera', 'matrix.0.evidence': 'Dowód wpisany', 'matrix.1.criteria': 'Pierwsze\nDrugie' };
const saved = content('director', 'interview', 'case_study');
saved.goal = choice.goal; saved.matrix[0].evidence = 'Dowód wpisany'; saved.matrix[1].criteria = ['Pierwsze', 'Drugie'];
const refused = { error: 'Nie zapisano. Spróbuj ponownie.' };
const starts = [
  ['puste listy', content('', '', '')],
  ['listy z zapisaną wcześniej treścią', content('specialist', 'competency_test', 'simulation')],
];

for (const [label, initial] of starts) for (const intent of ['save', 'approve']) {
  test(`${label}, ${intent}: po odmowie listy i teksty pokazują wybór, a ponowny zapis go wysyła`, async t => {
    const page = await openPage(t);
    await page.mount(props(initial, 3));
    await page.fill(choice);

    assert.deepEqual(picked(await page.submit(intent, refused)), choice);
    assert.deepEqual(await page.shown(names), choice, 'po odmowie w formularzu jest to, co wybrano');
    const second = await page.submit(intent, refused);
    assert.deepEqual(picked(second), choice, 'ponowny zapis wysyła wybrane wartości');
    assert.equal(second.intent, intent);
    assert.equal(second.expectedRevision, '3');
    assert.deepEqual(page.errors, []);
  });
}

for (const [label, initial] of starts) {
  test(`${label}: po zapisaniu szkicu listy pokazują wybór, a kolejny zapis wysyła go z nowym numerem`, async t => {
    const page = await openPage(t);
    await page.mount(props(initial, 3));
    await page.fill(choice);

    assert.deepEqual(picked(await page.submit('save', { saved: true, revision: 4 }, props(saved, 4))), choice);
    assert.deepEqual(await page.shown(names), choice);
    const second = await page.submit('save', { saved: true, revision: 5 }, props(saved, 5));
    assert.deepEqual(picked(second), choice);
    assert.equal(second.expectedRevision, '4');
    // Odmowne zatwierdzenie po zapisie szkicu niesie nowy numer; kolejna próba wysyła właśnie ten.
    assert.equal((await page.submit('approve', { ...refused, revision: 6 })).expectedRevision, '5');
    assert.deepEqual(await page.shown(names), choice);
    const fourth = await page.submit('approve', refused);
    assert.deepEqual(picked(fourth), choice);
    assert.equal(fourth.expectedRevision, '6');
    assert.deepEqual(page.errors, []);
  });
}

// --- akcja zapisu ------------------------------------------------------------

const RAW = 'synthetic raw database message';
const requireNext = createRequire(import.meta.url);
const navigation = requireNext('next/navigation');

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
  companies: { id: companyId, owner_id: 'owner' },
  company_members: { role: 'recruiter' },
  positions: { required_competencies: ['Planowanie'] },
};
const complete = method.proposeMethodProfile({ title: 'Specjalista', description: 'Cel', tasks: [], kpis: ['Wynik'],
  autonomy_level: 3, required_competencies: ['Planowanie'] }, 'specialist').content;

function formFor(intent) {
  const form = new FormData();
  for (const name of ['goal', 'expectedOutcome', 'constraints', 'responsibilityLevel']) form.set(name, complete[name]);
  form.set('rows', String(complete.matrix.length)); form.set('expectedRevision', '2'); form.set('intent', intent);
  complete.matrix.forEach((item, index) => {
    for (const name of ['competency', 'evidence', 'method', 'justification', 'limits']) form.set(`matrix.${index}.${name}`, item[name]);
    form.set(`matrix.${index}.criteria`, item.criteria.join('\n'));
  });
  return form;
}

// `reads` nadpisuje wynik odczytu tabeli; `user: null` to brak sesji. Każde wywołanie RPC jest zapisywane.
async function perform(intent, { reads = {}, user = { id: 'user' }, approval = { data: 'version-id', error: null }, state = {} } = {}) {
  const calls = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select() { return query; }, eq() { return query; },
        maybeSingle: async () => reads[table] ?? { data: rows[table], error: null } };
      return query;
    },
    async rpc(name) { calls.push(name); return name === 'method_profile_save_draft' ? { data: 3, error: null } : approval; },
  };
  const next = { 'next/cache': { revalidatePath: path => revalidated.push(path) }, 'next/navigation': navigation };
  const lib = '../../../../../../lib/';
  const { saveMethodProfile } = load(folder + 'actions.ts', { ...next,
    [lib + 'action-access']: load('lib/action-access.ts', next),
    [lib + 'company-access']: load('lib/company-access.ts', { ...next, './supabase/server': { createClient: async () => client } }),
    [lib + 'method-profile']: method,
    [lib + 'write-result']: writeResult });
  const run = { calls, revalidated };
  const log = console.error;
  console.error = () => {};
  try { run.result = await saveMethodProfile(companyId, positionId, state, formFor(intent)); }
  catch (error) { run.thrown = error; }
  finally { console.error = log; }
  return run;
}
const untouched = run => { assert.deepEqual(run.calls, []); assert.deepEqual(run.revalidated, []); };
const path = `/dashboard/${companyId}/positions/${positionId}/metoda`;

for (const intent of ['save', 'approve']) {
  for (const table of ['companies', 'company_members']) test(`${intent}: chwilowy błąd odczytu ${table} nie rzuca wyjątku`, async () => {
    const run = await perform(intent, { reads: { [table]: { data: null, error: { code: '57014', message: RAW } } } });
    assert.equal(run.thrown, undefined);
    assert.deepEqual(run.result, { error: 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.' });
    assert.ok(!JSON.stringify(run.result).includes(RAW));
    untouched(run);
  });
  test(`${intent}: brak sesji nadal przekierowuje do logowania`, async () => {
    const run = await perform(intent, { user: null });
    assert.match(String(run.thrown?.digest), /^NEXT_REDIRECT;.*\/login;/);
    untouched(run);
  });
  test(`${intent}: brak firmy to nadal „nie znaleziono”`, async () => {
    const run = await perform(intent, { reads: { companies: { data: null, error: null } } });
    assert.match(String(run.thrown?.digest), /^NEXT_HTTP_ERROR_FALLBACK;404$/);
    untouched(run);
  });
  test(`${intent}: osoba tylko z odczytem czyta dotychczasową odmowę`, async () => {
    const run = await perform(intent, { reads: { company_members: { data: { role: 'viewer' }, error: null } } });
    assert.deepEqual(run.result, { error: 'Masz dostęp tylko do odczytu.' });
    untouched(run);
  });
}

// SC-014z (#966): wyniki prawdziwej akcji podane prawdziwemu formularzowi.
test('po nieznanym zatwierdzeniu i chwilowym błędzie odczytu formularz pokazuje to samo i wysyła numer zapisanego szkicu', async t => {
  const first = (await perform('approve', { approval: { data: null, error: { message: RAW } } })).result;
  const retry = (await perform('approve', { state: first, reads: { companies: { data: null, error: { code: '57014', message: RAW } } } })).result;
  assert.equal(first.revision, 3);
  const page = await openPage(t);
  await page.mount(props(content('', '', ''), 2));
  assert.equal((await page.submit('approve', first)).expectedRevision, '2');
  assert.equal((await page.submit('approve', retry)).expectedRevision, '3');
  assert.equal((await page.submit('approve', retry)).expectedRevision, '3');
  assert.match(await page.alert(), /^Szkic został zapisany, ale nie wiemy/);
  assert.deepEqual(page.errors, []);
});

test('udany zapis szkicu bez zmian', async () => {
  const run = await perform('save');
  assert.deepEqual(run.result, { saved: true, revision: 3 });
  assert.deepEqual(run.calls, ['method_profile_save_draft']);
  assert.deepEqual(run.revalidated, [path]);
});

test('udane zatwierdzenie nadal przekierowuje', async () => {
  const run = await perform('approve');
  assert.ok(String(run.thrown?.digest).includes(`;${path}?zapisano=zatwierdzono;`), String(run.thrown?.digest));
  assert.deepEqual(run.calls, ['method_profile_save_draft', 'method_profile_approve']);
  assert.deepEqual(run.revalidated, [path]);
});
