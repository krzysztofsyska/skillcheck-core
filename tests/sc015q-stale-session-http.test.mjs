// ROADMAP R2 SC-015q (#899): przeglądarka ma jeszcze ciasteczka martwej sesji (token wygasł i nie da się go odświeżyć
// albo sesję unieważniono). Zapis statusu etapu i autozapis notatki mają wtedy zwrócić komunikat bez zmiany ciasteczek:
// inaczej Next.js renderuje stronę jeszcze raz, strona przekierowuje do logowania i notatka przepada.
// Prawdziwe: `next start`, proxy.ts, akcje, companyAccess i klient Supabase. Atrapa: serwer Supabase. Dane syntetyczne.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

const id = letter => `${letter.repeat(8)}-1111-4222-8333-444444444444`;
const [company, recruitment, application, stage, user] = ['a', 'b', 'c', 'd', '5'].map(id);
const page = `/dashboard/${company}/recruitments/${recruitment}/applications/${application}/assessments`;
const listen = server => new Promise(done => server.listen(0, '127.0.0.1', () => done(server.address().port)));
const jwt = exp => [{ alg: 'HS256', typ: 'JWT' }, { sub: user, exp, session_id: id('6') }, 'x']
  .map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
const cookie = seconds => {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const session = { access_token: jwt(exp), refresh_token: 'synthetic', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: { id: user } };
  return `sb-127-auth-token=base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`;
};

test('martwa sesja w ciasteczkach: akcja z formularza etapu nie przeładowuje strony', async t => {
  const calls = [];
  const supabase = createServer((request, response) => {
    calls.push(`${request.method} ${request.url.split('?')[0]}`);
    const [status, body] = request.url.startsWith('/auth/v1/token') ? [400, { code: 'refresh_token_not_found', message: 'Invalid Refresh Token' }]
      : request.url.startsWith('/auth/v1/user') ? [403, { code: 'session_not_found', message: 'Session not found' }] : [500, {}];
    response.writeHead(status, { 'Content-Type': 'application/json', 'X-Supabase-Api-Version': '2024-01-01' }).end(JSON.stringify(body));
  });
  const supabasePort = await listen(supabase);
  t.after(() => supabase.close());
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
    try { ready = (await fetch(base)).ok; } catch { await new Promise(done => setTimeout(done, 250)); }
  }
  assert.ok(ready, 'Next server started');

  const manifest = JSON.parse(readFileSync('.next/server/server-reference-manifest.json', 'utf8')).node;
  const actionId = name => Object.keys(manifest).find(key => manifest[key].exportedName === name);
  const post = (path, action, args, headers) => {
    const form = new FormData();
    form.set('0', JSON.stringify(args));
    return fetch(base + path, { method: 'POST', redirect: 'manual', headers: { 'Next-Action': action, Origin: base, ...headers }, body: form });
  };
  const saves = {
    saveAssessmentProgress: [[company, recruitment, application, stage, {}, '$K1'], /Nic nie zapisano: notatka i wybrany status zostają/],
    autosaveInterviewNote: [[company, recruitment, application, stage, 'Syntetyczna notatka', null], /Notatka nie jest zapisana, ale zostaje/],
  };
  const dead = { 'token wygasł, odświeżenie odrzucone': cookie(-3600), 'sesja unieważniona': cookie(3600) };
  for (const [state, value] of Object.entries(dead)) {
    for (const [name, [args, sentence]] of Object.entries(saves)) await t.test(`${name}: ${state}`, async () => {
      calls.length = 0;
      const response = await post(page, actionId(name), args, { Cookie: value });
      const body = await response.text();
      assert.equal(response.status, 200);
      assert.match(body, sentence);
      assert.doesNotMatch(body, /NEXT_REDIRECT/, 'the page is not rendered again');
      for (const header of ['set-cookie', 'x-action-redirect', 'x-action-revalidated']) assert.equal(response.headers.get(header), null, header);
      assert.ok(calls.some(call => call.includes('/auth/v1/')), 'the dead session was checked');
      assert.deepEqual(calls.filter(call => call.includes('/rest/')), [], 'nothing read or written');
    });
    await t.test(`strona i formularz logowania nadal usuwają stare ciasteczka: ${state}`, async () => {
      const opened = await fetch(base + page, { redirect: 'manual', headers: { Cookie: value } });
      assert.equal(opened.headers.get('location'), `/login?next=${encodeURIComponent(page)}`);
      assert.match(opened.headers.get('set-cookie'), /sb-127-auth-token=;.*Max-Age=0/i);
      const login = await post('/login', actionId('saveAssessmentProgress'), saves.saveAssessmentProgress[0], { Cookie: value });
      assert.match(login.headers.get('set-cookie'), /sb-127-auth-token=;/);
    });
  }
});
