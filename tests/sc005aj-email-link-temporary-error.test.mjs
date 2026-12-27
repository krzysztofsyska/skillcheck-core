// ROADMAP R0 SC-005aj (#920): chwilowy błąd usługi logowania po otwarciu linku z wiadomości i przy zamawianiu
// wiadomości ma własny komunikat. Prawdziwe są klient Supabase z ciasteczkami (@supabase/ssr), trasa powrotu, akcje,
// strony i next/server; atrapą jest sieć i ciasteczka przeglądarki. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server.js';
import ts from 'typescript';

const ORIGIN = 'https://skillcheck.example';
Object.assign(process.env, {
  NEXT_PUBLIC_SITE_URL: ORIGIN, NEXT_PUBLIC_SUPABASE_URL: 'http://auth.invalid',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-only-public-key', SC19_TRIAL_AUTO_SECRET: 'o'.repeat(32),
});
delete process.env.VERCEL_ENV;
const root = fileURLToPath(new URL('../', import.meta.url));
const RAW = 'synthetic raw auth message';
const CODE = 'synthetic-link-code';
const EMAIL = 'rekruter@przyklad.pl';
const NEXT = '/kup/preselekcja';
const user = { id: '00000000-0000-0000-0000-000000000001', aud: 'authenticated', email: EMAIL, user_metadata: {} };

// Ładuje plik aplikacji razem z jego plikami lokalnymi; `mocks` podmienia moduły po ścieżce od katalogu repo albo nazwie.
function load(file, mocks) {
  const cache = new Map();
  const open = path => {
    if (cache.has(path)) return cache.get(path).exports;
    const mod = new Module(path); mod.filename = path; cache.set(path, mod);
    const local = createRequire(path);
    mod.require = id => {
      if (!id.startsWith('.')) return Object.hasOwn(mocks, id) ? mocks[id] : local(id);
      const target = resolve(dirname(path), id);
      const found = [target, `${target}.ts`, `${target}.tsx`].find(name => /\.tsx?$/.test(name) && existsSync(name));
      const key = (found ?? target).slice(root.length);
      return Object.hasOwn(mocks, key) ? mocks[key] : found ? open(found) : local(id);
    };
    mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText, path);
    return mod.exports;
  };
  return open(resolve(root, file));
}

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const temporary = {
  'connection error': async () => { throw new TypeError(RAW); },
  '500': json(500, { error_code: 'unexpected_failure', msg: RAW }),
  '503': json(503, { msg: RAW }),
  '503 without JSON': async () => new Response(RAW, { status: 503 }),
  '429': json(429, { error_code: 'over_request_rate_limit', msg: RAW }),
};
const session = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user });
const exchanged = () => json(200, session())();

// `jar` to ciasteczka przeglądarki: zmienia je tylko to, co klient naprawdę zapisze do odpowiedzi.
function setup(t) {
  const jar = new Map();
  const requests = [];
  const logged = [];
  const net = { reply: json(200, {}) };
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, level, (...args) => { logged.push(args.map(String).join(' ')); });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    return net.reply();
  });
  const mocks = {
    'server-only': {}, 'next/link': { __esModule: true, default: 'a' },
    'next/headers': {
      headers: async () => new Headers({ origin: ORIGIN }),
      cookies: async () => ({
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        set: (name, value, options) => { if (options?.maxAge === 0) jar.delete(name); else jar.set(name, value); },
      }),
    },
  };
  const actions = load('app/auth/actions.ts', mocks);
  const callback = load('app/auth/callback/route.ts', mocks);
  const submit = async (action, fields) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const error = await actions[action](form).then(() => assert.fail('no redirect'), e => e);
    const address = /^NEXT_REDIRECT;\w+;(.*);\d+;$/.exec(String(error?.digest))?.[1];
    assert.ok(address, `a redirect, not: ${error}`);
    assert.ok(!address.includes(RAW) && !address.includes(EMAIL));
    return address;
  };
  const open = async params => {
    const response = await callback.GET(new NextRequest(`${ORIGIN}/auth/callback?${new URLSearchParams(params)}`));
    assert.equal(response.status, 307);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin, ORIGIN);
    assert.ok(!url.href.includes(CODE) && !url.href.includes('synthetic'), 'no code or raw error in the address');
    assert.ok(!logged.some(line => line.includes(CODE)));
    return url.pathname + url.search;
  };
  const notice = async address => {
    const url = new URL(address, ORIGIN);
    const file = { '/login': 'app/login/page.tsx', '/forgot-password': 'app/forgot-password/page.tsx' }[url.pathname];
    const html = renderToStaticMarkup(await load(file, {
      ...mocks, 'app/auth/actions.ts': { login: '/', requestPasswordReset: '/' },
      'app/components/marketing/site-footer.tsx': { SiteFooter: () => null },
      'app/components/submit-button.tsx': { SubmitButton: 'button' },
      'app/components/login-password.tsx': { LoginPassword: () => null },
    }).default({ searchParams: Promise.resolve(Object.fromEntries(url.searchParams)) }));
    assert.ok(!html.includes(RAW) && !html.includes(CODE));
    return /class="notice">([^<]*)</.exec(html)?.[1];
  };
  const verifier = () => [...jar].filter(([name]) => name.includes('code-verifier'));
  const signedIn = () => [...jar.keys()].some(name => /auth-token(\.\d+)?$/.test(name));
  return { net, requests, submit, open, notice, verifier, signedIn };
}

const flows = {
  'sign-up': {
    start: s => s.submit('register', { email: EMAIL, password: 'synthetic-Password-920', legal_acceptance: 'v1.0+r4', next: NEXT }),
    link: { next: NEXT }, started: `/login?message=confirm&next=${encodeURIComponent(NEXT)}`, done: `/dashboard?next=${encodeURIComponent(NEXT)}`,
    failed: `/login?message=link-temporary&next=${encodeURIComponent(NEXT)}`, // cel zakupu nie ginie po zalogowaniu hasłem
  },
  recovery: {
    start: s => s.submit('requestPasswordReset', { email: EMAIL }),
    link: { flow: 'recovery', next: NEXT }, started: '/forgot-password?message=sent', done: '/reset-password',
    failed: '/forgot-password?message=link-temporary',
  },
};
async function begin(t, flow) {
  const s = setup(t);
  if (flow === flows['sign-up']) s.net.reply = json(200, user);
  assert.equal(await flow.start(s), flow.started);
  assert.ok(s.verifier().length > 0, 'the browser holds the PKCE verifier');
  return s;
}
const OLD_CALLBACK = /^Nie udało się potwierdzić linku\. Otwórz go w przeglądarce, w której rozpoczęto operację\./;
const ACCOUNT = /konto (nie )?istnieje|nie ma konta/i;

for (const [name, flow] of Object.entries(flows)) {
  for (const [state, reply] of Object.entries(temporary)) {
    test(`${name} link: ${state} says the service did not answer`, async t => {
      const s = await begin(t, flow);
      s.net.reply = reply;
      const address = await s.open({ code: CODE, ...flow.link });
      assert.equal(s.requests.at(-1).path, '/auth/v1/token');
      assert.equal(address, flow.failed);
      assert.equal(s.signedIn(), false);
      const text = await s.notice(address);
      assert.match(text, /^Usługa logowania chwilowo nie odpowiada/);
      // Link z wiadomości działa raz (zużywa go Supabase przed powrotem do aplikacji), więc nie każemy go otwierać drugi raz.
      assert.doesNotMatch(text, /przeglądar|otwórz|wygas/i);
      assert.doesNotMatch(text, ACCOUNT);
      if (name === 'sign-up') assert.match(text, /zalogować się hasłem.*Jeśli link służył do zmiany hasła, zamów nową wiadomość/);
      else assert.match(text, /zamów nową wiadomość/);
    });
    test(`${name} link: ${state} leaves the PKCE verifier in the browser`, async t => {
      const s = await begin(t, flow);
      const before = s.verifier();
      s.net.reply = reply;
      await s.open({ code: CODE, ...flow.link });
      assert.deepEqual(s.verifier(), before);
      const sent = s.requests.at(-1).body.code_verifier;
      assert.ok(sent);
      // Ten sam adres powrotu z kodem kończy się powodzeniem, gdy usługa wróci, a kod nie został zużyty.
      s.net.reply = exchanged;
      assert.equal(await s.open({ code: CODE, ...flow.link }), flow.done);
      assert.equal(s.requests.at(-1).body.code_verifier, sent);
      assert.equal(s.signedIn(), true);
    });
  }
  for (const [state, reply] of Object.entries({
    'expired code': json(422, { error_code: 'flow_state_expired', msg: RAW }),
    'used code': json(404, { error_code: 'flow_state_not_found', msg: RAW }),
    'wrong verifier': json(400, { error_code: 'bad_code_verifier', msg: RAW }),
    'unknown error': json(418, { msg: RAW }),
  })) test(`${name} link: ${state} keeps today's message`, async t => {
    const s = await begin(t, flow);
    s.net.reply = reply;
    const address = await s.open({ code: CODE, ...flow.link });
    assert.equal(address, '/login?message=callback');
    assert.equal(s.signedIn(), false);
    assert.match(await s.notice(address), OLD_CALLBACK);
  });
  test(`${name} link: a missing code or another browser keeps today's message`, async t => {
    const s = setup(t);
    s.net.reply = temporary['503'];
    assert.equal(await s.open(flow.link), '/login?message=callback');
    assert.equal(await s.open({ code: CODE, ...flow.link }), '/login?message=callback');
    assert.deepEqual(s.requests, []);
  });
  test(`${name} link: success signs in and uses up the verifier`, async t => {
    const s = await begin(t, flow);
    s.net.reply = exchanged;
    assert.equal(await s.open({ code: CODE, ...flow.link }), flow.done);
    assert.equal(s.signedIn(), true);
    // Bez identyfikatora przepływu w linku biblioteka czyta i usuwa tylko główny klucz weryfikatora.
    assert.ok(!s.verifier().some(([key]) => key.endsWith('-auth-token-code-verifier')));
  });
}

// Adres zastępczy (strona główna) przekazuje sam kod, więc rodzaj linku jest nieznany.
test('recovery link through the home page: 503 still says how to get a new e-mail', async t => {
  const s = await begin(t, flows.recovery);
  s.net.reply = temporary['503'];
  const address = await s.open({ code: CODE });
  assert.equal(address, '/login?message=link-temporary');
  assert.match(await s.notice(address), /Jeśli link służył do zmiany hasła, zamów nową wiadomość/);
});

for (const [state, reply] of Object.entries(temporary)) {
  test(`password reset request: ${state} asks to try again, not to check the address`, async t => {
    const s = setup(t);
    s.net.reply = reply;
    const address = await s.submit('requestPasswordReset', { email: EMAIL });
    assert.equal(address, '/forgot-password?message=temporary');
    const text = await s.notice(address);
    assert.match(text, /^Usługa logowania chwilowo nie odpowiada\. Spróbuj ponownie za chwilę\.$/);
    assert.doesNotMatch(text, ACCOUNT);
  });
}
test('password reset request: the e-mail limit, an unknown error, a bad address and success stay as they were', async t => {
  const s = setup(t);
  const reset = async reply => { s.net.reply = reply; return s.submit('requestPasswordReset', { email: EMAIL }); };
  const limit = await reset(json(429, { error_code: 'over_email_send_rate_limit', msg: RAW }));
  assert.equal(limit, '/forgot-password?message=rate-limit');
  assert.match(await s.notice(limit), /^Osiągnięto limit wysyłki wiadomości aplikacji\./);
  const unknown = await reset(json(418, { msg: RAW }));
  assert.equal(unknown, '/forgot-password?message=unavailable');
  assert.match(await s.notice(unknown), /^Nie udało się wysłać instrukcji\. Sprawdź adres/);
  const sent = await reset(json(200, {}));
  assert.equal(sent, '/forgot-password?message=sent');
  assert.match(await s.notice(sent), /^Jeśli konto istnieje/);
  const before = s.requests.length;
  assert.equal(await s.submit('requestPasswordReset', { email: 'nie-adres' }), '/forgot-password?message=invalid');
  assert.equal(s.requests.length, before);
});
