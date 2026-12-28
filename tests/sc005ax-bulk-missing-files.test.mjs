// ROADMAP R0 SC-005ax (#1080): paczka CV z plikami, które nie doszły, nie zamyka się sama i nie mówi „pliki zostały wysłane”.
// Prawdziwy jest uploader z zachowanym stanem; atrapami są sieć, akcje serwera, hooki React i next. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import * as bulk from '../lib/cv-bulk.ts';
import * as bulkClose from '../lib/cv-bulk-close.ts';

const BASE = '/dashboard/firma/recruitments/rekrutacja/bulk/paczka';
const RAW = 'synthetic raw network message';
const file = fileURLToPath(new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/bulk/uploader.tsx', import.meta.url));
const down = () => { throw new TypeError(RAW); };
const reply = (status, body = {}) => () => new Response(JSON.stringify(body), { status });
const saved = reply(200, { phase: 'queued', error_reason: null });
const closedBatch = reply(200, { phase: 'error', error_reason: 'not_uploaded' });
const NAMES = ['anna.txt', 'jan.txt', 'ewa.pdf'];

/** answers[name]: kolejne odpowiedzi na wysłanie pliku (ostatnia się powtarza); closes: kolejne wyniki zamknięcia paczki. */
async function start(t, answers, closes = [{}]) {
  const cells = [], pushed = [], posts = [], created = [], closed = [];
  let at = 0;
  const cell = make => { const i = at++; if (!(i in cells)) cells[i] = make(); return i; };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const name = NAMES[Number(url.slice(`${BASE}/items/i`.length)) - 1];
    assert.equal(init.body.get('file').name, name, 'the file belongs to this item');
    const list = answers[name] ?? [saved], count = posts.filter(n => n === name).length;
    posts.push(name);
    return list[Math.min(count, list.length - 1)]();
  });
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => timer(fn, ms >= 1500 ? 0 : ms, ...args));
  const mocks = {
    react: {
      useState: initial => { const i = cell(() => initial); return [cells[i], value => { cells[i] = value; }]; },
      useRef: current => cells[cell(() => ({ current }))],
    },
    'next/link': { __esModule: true, default: () => null },
    'next/navigation': { useRouter: () => ({ push: href => pushed.push(href) }) },
    '../../../../../../lib/cv-bulk': bulk, '../../../../../../lib/cv-bulk-close': bulkClose,
    './actions': {
      createBulkBatch: async (...args) => { created.push(args[2]); return { batchId: 'paczka', reserved: 3, overLimit: 0, items: NAMES.map((_, i) => ({ id: `i${i + 1}`, position: i + 1 })) }; },
      closeBulkUpload: async (...args) => { closed.push(args); return closes[Math.min(closed.length, closes.length) - 1]; },
    },
  };
  const mod = new Module(file), real = createRequire(file);
  mod.require = id => (Object.hasOwn(mocks, id) ? mocks[id] : real(id));
  mod._compile(ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, file);
  const tree = () => { at = 0; return mod.exports.BulkUploader({ companyId: 'firma', recruitmentId: 'rekrutacja', recruitmentName: 'Syntetyczna',
    available: 5, maxFiles: 10, maxFileBytes: 1000, billingHref: '/billing' }); };
  const all = (node, match) => Array.isArray(node) ? node.flatMap(child => all(child, match))
    : !node?.props ? [] : [...(match(node) ? [node] : []), ...all(node.props.children, match)];
  const text = node => Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children)
    : typeof node === 'string' || typeof node === 'number' ? String(node) : '';
  const button = label => all(tree(), n => n.type === 'button').find(n => text(n) === label);
  await all(tree(), n => n.props.type === 'file')[0].props.onChange({ target: { files: NAMES.map(name => new File([`synthetic ${name}`], name)) } });
  await button('Rozpocznij przetwarzanie').props.onClick();
  const settle = () => new Promise(resolve => timer(resolve, 50));
  return {
    pushed, posts, created, closed,
    buttons: () => all(tree(), n => n.type === 'button').map(text),
    listed: () => all(tree(), n => n.type === 'li').map(text),
    alert: () => { const [node] = all(tree(), n => n.props.role === 'alert'); return node && text(node); },
    click: async (label, times = 1) => { const { onClick } = button(label).props; for (let i = 0; i < times; i++) onClick(); await settle(); },
  };
}
const missing = (sent, left) => `Potwierdzone pliki: ${sent} z 3. Bez potwierdzenia: ${left}. Nie zamykaj karty: wyślij brakujące pliki ponownie w ciągu 2 godzin od utworzenia paczki. Trafią do tej samej paczki i nie zajmą dodatkowych miejsc w pakiecie.`;
const RESEND = 'Wyślij brakujące pliki ponownie', WITHOUT = 'Zamknij paczkę bez nich', AGAIN = 'Ponów zamknięcie paczki';
const notClosed = 'udało się potwierdzić zamknięcia wysyłania. Analiza w tle zamknie paczkę sama; możesz też ponowić zamknięcie.';

test('all files confirmed: the batch closes on its own and its page opens', async t => {
  const page = await start(t, { 'jan.txt': [down, saved] });
  assert.deepEqual(page.pushed, [BASE]);
  assert.equal(page.closed.length, 1);
});

for (const [state, answer, tries] of [['no connection', down, 3], ['503', reply(503), 3], ['400', reply(400), 3], ['401', reply(401), 1], ['403', reply(403), 1], ['404', reply(404), 1]]) {
  test(`${state}: the missing file is counted and named, and the batch stays open`, async t => {
    const page = await start(t, { 'jan.txt': [answer] });
    assert.equal(page.posts.filter(name => name === 'jan.txt').length, tries);
    assert.equal(page.alert(), missing(2, 1));
    assert.deepEqual(page.listed(), ['jan.txt']);
    assert.deepEqual(page.buttons(), [RESEND, WITHOUT]);
    assert.deepEqual([page.closed, page.pushed], [[], []]);
  });
}

test('resending sends only the missing files to the same batch, once per double click, and then closes it', async t => {
  const page = await start(t, { 'jan.txt': [down, down, down, saved], 'ewa.pdf': [down, down, down, down, down, down, saved] });
  assert.equal(page.alert(), missing(1, 2));
  const first = page.posts.length;
  await page.click(RESEND, 2);
  assert.equal(page.alert(), missing(2, 1));
  assert.deepEqual(page.listed(), ['ewa.pdf']);
  assert.deepEqual(page.posts.slice(first).sort(), ['ewa.pdf', 'ewa.pdf', 'ewa.pdf', 'jan.txt']);
  await page.click(RESEND);
  assert.deepEqual(page.pushed, [BASE]);
  assert.equal(page.closed.length, 1);
  assert.equal(page.created.length, 1, 'no second batch');
});

test('closing without the missing files is the recruiter\'s choice; an unconfirmed close does not say that the files were sent', async t => {
  const page = await start(t, { 'jan.txt': [down] }, [{ error: RAW }, {}]);
  await page.click(WITHOUT);
  assert.equal(page.alert(), `Potwierdzone pliki: 2 z 3. Nie ${notClosed}`);
  assert.deepEqual(page.pushed, []);
  await page.click(AGAIN);
  assert.deepEqual(page.pushed, [BASE]);
  assert.equal(page.created.length, 1);
});

test('all files confirmed, close unconfirmed: today\'s text stays', async t => {
  const page = await start(t, {}, [{ error: RAW }]);
  assert.equal(page.alert(), `Pliki zostały wysłane, ale nie ${notClosed}`);
});

test('a batch closed in the meantime does not count the late file as sent and does not offer to send it again', async t => {
  const page = await start(t, { 'jan.txt': [down, down, down, closedBatch] }, [{ error: RAW }]);
  await page.click(RESEND);
  assert.equal(page.alert(), `Potwierdzone pliki: 2 z 3. Nie ${notClosed}`);
  assert.deepEqual(page.buttons(), [AGAIN]);
});
