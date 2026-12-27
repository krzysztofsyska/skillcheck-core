// ROADMAP R0 SC-005ai (#919): „Spróbuj ponownie” na wspólnym ekranie błędu pobiera stronę z serwera jeszcze raz.
// SC-019n (#935): to samo na ekranie błędu procesu sprzedaży operatora (app/operator/sales/error.tsx).
// `reset()` z Next.js tylko czyścił błąd i rysował ten sam nieudany wynik; odświeżenie robi dopiero `retry()`.
// Prawdziwe: `next start`, oba ekrany błędu, granica błędu i router Next.js, Chrome. Atrapa: serwer Supabase. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const [company, user] = ['a', '5'].map(id);
const companyName = 'Syntetyczna Firma';
const errorScreen = 'Nie udało się wczytać strony\nSprawdź połączenie i spróbuj ponownie za chwilę.\nSpróbuj ponownie';
const salesErrorScreen = 'Nie udało się odczytać procesu sprzedaży\nSpróbuj ponownie. Jeśli problem się powtarza, skontaktuj się z administratorem.\nSpróbuj ponownie';
const lead = { id: id('d'), company_name: 'Syntetyczny Klient', first_name: 'Osoba', email: 'klient@example.invalid', phone: null, needs: 'Syntetyczna potrzeba',
  stage: 'new', note: null, version: 1, total_count: 1, created_at: '2026-12-24T10:00:00Z', closed_at: null, next_step_date: null, linked_company_name: null };
const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
const sleep = ms => new Promise(done => setTimeout(done, ms));
const chromePath = [process.env.SKILLCHECK_TEST_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/usr/bin/chromium-browser'].find(path => path && existsSync(path));
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const exp = Math.floor(Date.now() / 1000) + 3600;
const token = [{ alg: 'HS256', typ: 'JWT' }, { sub: user, exp, session_id: id('6') }, 'x'].map(encode).join('.');
const session = 'base64-' + encode({ access_token: token, refresh_token: 'synthetic', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: { id: user } });

async function startChrome(t) {
  assert.ok(chromePath, 'Chrome is required: set SKILLCHECK_TEST_CHROME to a Chrome or Chromium binary.');
  const profile = mkdtempSync(join(tmpdir(), 'sc005ai-'));
  const child = spawn(chromePath, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--no-proxy-server', '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'],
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
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    }
    rmSync(profile, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++nextId, { resolve, reject });
    child.stdio[3].write(JSON.stringify({ id: nextId, method, params, sessionId }) + '\0');
  });
}

test('ekran błędu: „Spróbuj ponownie” wczytuje stronę z serwera jeszcze raz', { timeout: 120_000 }, async t => {
  let failing = false, reads = 0;
  const supabase = createServer((request, response) => {
    const path = request.url.split('?')[0];
    const send = (status, body) => response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Range': '0-0/0' })
      .end(JSON.stringify(body));
    if (path === '/auth/v1/user') return send(200, { id: user, email: 'osoba@example.invalid', aud: 'authenticated' });
    if (path === '/rest/v1/rpc/platform_operator_status') return send(200, true);
    if (path === '/rest/v1/rpc/list_sales_pipeline') {
      reads++;
      return failing ? send(500, { code: 'XX000', message: 'SZCZEGOL-BLEDU' }) : send(200, [lead]);
    }
    if (path !== '/rest/v1/companies') return send(200, []);
    reads++;
    if (failing) return send(500, { code: 'XX000', message: 'SZCZEGOL-BLEDU' });
    const row = { id: company, name: companyName, owner_id: user };
    return send(200, request.headers.accept?.includes('vnd.pgrst.object') ? row : [row]);
  });
  const supabasePort = await listen(supabase);
  t.after(() => { supabase.closeAllConnections(); supabase.close(); });
  const reservation = createServer(), port = await listen(reservation);
  await new Promise(done => reservation.close(done));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${supabasePort}`, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-key', NEXT_PUBLIC_SITE_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { logs += data; });
  t.after(() => child.kill());
  let ready = false;
  for (let i = 0; i < 80 && !ready; i++) {
    if (child.exitCode !== null) throw new Error(logs);
    try { ready = (await fetch(base)).ok; } catch { await sleep(250); }
  }
  assert.ok(ready, 'Next server started');

  const send = await startChrome(t);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Network.setCookie', { name: 'sb-127-auth-token', value: session, url: base }, sessionId);
  const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;
  const until = async (check, what) => {
    for (const end = Date.now() + 15_000; Date.now() < end; await sleep(50)) if (await check()) return;
    assert.fail('Timed out waiting for: ' + what);
  };
  const screen = () => evaluate('document.querySelector("main")?.innerText.replace(/\\n+/g, "\\n").trim()');
  const heading = () => evaluate('document.querySelector("h1")?.textContent');
  const retry = () => evaluate('document.querySelector("main button").click()');

  // Ekran błędu jest otwarty: ponowienie przy niedziałającej usłudze, a potem przy działającej.
  const recover = async (path, title, expected = errorScreen) => {
    const assertErrorScreen = async () => {
      assert.equal(await screen(), expected);
      assert.doesNotMatch(await evaluate('document.body.innerText'), /SZCZEGOL-BLEDU|odczytać firm|wczytać firmy/);
      assert.equal(await evaluate('location.pathname'), path);
    };
    await until(async () => await screen() === expected, 'error screen');
    await assertErrorScreen();
    reads = 0;
    await retry();
    await until(() => reads > 0, 'a new server read after the click');
    await sleep(500);
    await assertErrorScreen();
    failing = false;
    await retry();
    await until(async () => await heading() === title, 'the page after the service is back');
    assert.equal(await evaluate('location.pathname'), path);
  };

  await t.test('pełne wczytanie adresu', async () => {
    failing = true;
    await send('Page.navigate', { url: `${base}/dashboard` }, sessionId);
    await recover('/dashboard', 'Twoje firmy');
  });

  const followLink = async (path, title, expected) => {
    const link = `document.querySelector('a[href="${path}"]')`;
    // Kliknięcie przed hydratacją byłoby zwykłym wczytaniem dokumentu.
    await until(() => evaluate(`Object.keys(${link} ?? {}).some(key => key.startsWith('__reactProps'))`), 'hydrated link');
    await evaluate('window.sameDocument = true');
    failing = true;
    await evaluate(`${link}.click()`);
    await recover(path, title, expected);
    assert.equal(await evaluate('window.sameDocument'), true, 'no full reload');
  };

  await t.test('przejście linkiem w aplikacji', () => followLink(`/dashboard/${company}`, companyName));

  await t.test('proces sprzedaży operatora: pełne wczytanie adresu', async () => {
    failing = true;
    await send('Page.navigate', { url: `${base}/operator/sales` }, sessionId);
    await recover('/operator/sales', 'Proces sprzedaży', salesErrorScreen);
  });

  await t.test('proces sprzedaży operatora: przejście linkiem do zgłoszenia',
    () => followLink(`/operator/sales/${lead.id}`, lead.company_name, salesErrorScreen));
});
