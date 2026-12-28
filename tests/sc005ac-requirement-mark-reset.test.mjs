// ROADMAP R0 SC-005ac (issue #863): React 19 resetuje formularz po każdej akcji, także odmownej. Lista
// oznaczenia wymagania wracała wtedy do starego oznaczenia i ponowny zapis wysyłał wartość, której nikt nie
// wybrał; setRequirementFlag przy nieudanym odczycie dostępu pokazywał ekran błędu.
// Część 1: prawdziwe requirement-marks.tsx i ReactDOM w Chrome (atrapa tylko dla akcji serwera).
// Część 2: prawdziwe actions.ts, company-access.ts, action-access.ts i next/navigation (atrapy tylko dla
// klienta bazy i next/cache). Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { Module, createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as positionFields from '../lib/position-fields.ts';
import * as requirementFlags from '../lib/requirement-flags.ts';
import * as writeResult from '../lib/write-result.ts';

const require = createRequire(import.meta.url);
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
  modules['../../actions'] = 'exports.setRequirementFlag = (...args) => window.serverAction(args.at(-1));';
  modules['../../../../../lib/requirement-flags'] = compile('../lib/requirement-flags.ts');
  modules.marks = compile('../app/dashboard/[companyId]/positions/[positionId]/requirement-marks.tsx');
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
  const profile = mkdtempSync(join(tmpdir(), 'sc005ac-'));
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

const company = 'aaaaaaaa-1111-4222-8333-444444444444', id = 'bbbbbbbb-1111-4222-8333-444444444444';
const requirement = { id: 'task:1', kind: 'task', text: 'Analiza raportów', order: 0 };
const props = mark => ['marks', 'RequirementMarks', { companyId: company, positionId: id, requirements: [requirement],
  marks: { [requirement.id]: mark }, canEdit: true }];
const refused = { error: 'Nie udało się zapisać oznaczenia.' }, saved = { saved: true };
const sent = entries => Object.fromEntries(entries).flag;
const shownIs = mark => `document.querySelector('td strong').textContent === '${requirementFlags.requirementMarkLabels[mark]}'`;

test('oznaczenie: po odmowie lista trzyma wybór i ponowny zapis wysyła tę samą wartość', async t => {
  const page = await openPage(t);
  await page.mount(...props('unmarked'));
  await page.set('flag', 'additional');

  const first = await page.submit('form button', refused);
  assert.equal(await page.value('flag'), 'additional', 'po odmowie wybór zostaje');
  const second = await page.submit('form button', refused);
  assert.equal(sent(first), 'additional');
  assert.deepEqual(second, first, 'ponowny zapis wysyła to samo, co wybrał człowiek');
  assert.deepEqual(page.errors, []);
});

test('oznaczenie: po udanym zapisie lista pokazuje zapisane oznaczenie z odświeżonej strony', async t => {
  const page = await openPage(t);
  await page.mount(...props('unmarked'));
  await page.set('flag', 'required');
  await page.submit('form button', refused);

  assert.equal(sent(await page.submit('form button', saved, props('required'))), 'required');
  await page.waitFor(shownIs('required'));
  assert.equal(await page.value('flag'), 'required');

  // Ktoś inny zmienił oznaczenie, zanim strona się odświeżyła: liczy się to, co przyszło z serwera.
  await page.set('flag', 'additional');
  await page.submit('form button', saved, props('unmarked'));
  await page.waitFor(shownIs('unmarked'));
  assert.equal(await page.value('flag'), 'unmarked');
  assert.deepEqual(page.errors, []);
});

test('oznaczenie zmienione z zewnątrz: lista pokazuje nowe, także po wcześniejszej odmowie', async t => {
  const page = await openPage(t);
  await page.mount(...props('unmarked'));
  await page.mount(...props('required'));
  await page.waitFor(shownIs('required'));
  assert.equal(await page.value('flag'), 'required');

  await page.set('flag', 'unmarked');
  await page.submit('form button', refused);
  await page.mount(...props('additional'));
  await page.waitFor(shownIs('additional'));
  assert.equal(await page.value('flag'), 'additional');
  assert.deepEqual(page.errors, []);
});

const TEMPORARY = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
const READ_ONLY = 'Masz dostęp tylko do odczytu.';
const CHANGED = 'Treść wymagania zmieniła się. Odśwież stronę i oznacz je ponownie.';
const ok = data => ({ data, error: null });
const rows = { companies: { id: company, owner_id: 'owner' }, company_members: { role: 'recruiter' } };

function load(file, mocks) {
  const absolute = fileURLToPath(new URL('../' + file, import.meta.url));
  const mod = new Module(absolute);
  const req = createRequire(absolute);
  mod.filename = absolute;
  mod.require = name => (Object.hasOwn(mocks, name) ? mocks[name] : req(name));
  mod._compile(compile('../' + file), absolute);
  return mod.exports;
}

// `reads` nadpisuje odczyt tabeli (funkcja może rzucić); każde RPC jest rejestrowane.
function setup({ reads = {}, user = { id: 'user' }, rpcError = null } = {}) {
  const writes = [], revalidated = [];
  const client = {
    auth: { getUser: async () => ({ data: { user } }) },
    from(table) {
      const query = { select: () => query, eq: () => query,
        maybeSingle: async () => (reads[table] ? reads[table]() : ok(rows[table])) };
      return query;
    },
    async rpc(name) { writes.push(name); return { data: rpcError ? null : 'required', error: rpcError }; },
  };
  const actions = load('app/dashboard/[companyId]/actions.ts', {
    'next/cache': { revalidatePath: path => revalidated.push(path) },
    '../../../lib/action-access': load('lib/action-access.ts', {}),
    '../../../lib/company-access': load('lib/company-access.ts', { './supabase/server': { createClient: async () => client } }),
    '../../../lib/position-fields': positionFields, '../../../lib/requirement-flags': requirementFlags,
    '../../../lib/write-result': writeResult,
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ criterionId: requirement.id, expectedText: requirement.text, flag: 'required' })) form.set(key, value);
  return { save: () => actions.setRequirementFlag(company, id, {}, form), writes, revalidated };
}

const failed = () => ({ data: null, error: { code: '57014', message: 'synthetic raw database message' } });
for (const [label, reads] of [
  ['odczyt firmy', { companies: failed }],
  ['odczyt uprawnień', { company_members: failed }],
  ['zerwane połączenie', { companies: () => { throw new TypeError('fetch failed'); } }],
]) test(`setRequirementFlag: ${label} — zdanie zamiast wyjątku, nic nie zapisano`, async t => {
  const log = t.mock.method(console, 'error', () => {});
  const run = setup({ reads });
  assert.deepEqual(await run.save(), { error: TEMPORARY });
  assert.deepEqual(run.writes, []);
  assert.deepEqual(run.revalidated, []);
  assert.equal(log.mock.callCount(), 1, 'błąd zostaje w logu serwera');
});

test('setRequirementFlag: bez sesji nadal przekierowuje do logowania', async () => {
  const run = setup({ user: null });
  await assert.rejects(run.save(), error => /^NEXT_REDIRECT;.*;\/login;/.test(error.digest));
  assert.deepEqual(run.writes, []);
});

test('setRequirementFlag: cudza lub nieistniejąca firma nadal daje „nie znaleziono”', async () => {
  const run = setup({ reads: { companies: () => ok(null) } });
  await assert.rejects(run.save(), error => /^NEXT_HTTP_ERROR_FALLBACK;404$/.test(error.digest));
  assert.deepEqual(run.writes, []);
});

test('setRequirementFlag: odmowy tylko do odczytu i zmienionej treści bez zmian', async () => {
  const viewer = setup({ reads: { company_members: () => ok({ role: 'viewer' }) } });
  assert.deepEqual(await viewer.save(), { error: READ_ONLY });
  assert.deepEqual(viewer.writes, []);
  assert.deepEqual(await setup({ rpcError: { code: '42501' } }).save(), { error: READ_ONLY });
  assert.deepEqual(await setup({ rpcError: { code: 'PT409' } }).save(), { error: CHANGED });
});

test('setRequirementFlag: udany zapis bez zmian', async () => {
  const run = setup();
  assert.deepEqual(await run.save(), { saved: true });
  assert.deepEqual(run.writes, ['set_position_requirement_flag']);
  assert.deepEqual(run.revalidated, [`/dashboard/${company}/positions/${id}`]);
});
