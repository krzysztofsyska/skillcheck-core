import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { uuid } from './helpers/screening-report-fixture.mjs';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

// SC-AC-SESSION (#276): the real Next session page over HTTP, from the panel to the
// rendered result, with a synthetic Auth + PostgREST boundary. This is NOT a test of
// real RLS or of the RPC authorization (tests/ac-session-database.test.mjs is): the
// stub answers what the page asks, and the signed-in user belongs to BOTH companies,
// so the URL scoping in the page is what is tested here. Synthetic data only.
const userId = ids.owner;
const companyA = uuid(1), companyB = uuid(2);
const recA = ids.recruitment, recBroken = uuid(13), recB = uuid(12), recNone = uuid(14);
const posA = uuid(31), posB = uuid(32);
const appC = uuid(43), appForeign = uuid(44);
const ts = '2026-11-12T08:00:00.000Z';
const FOREIGN = /Kandydat Obcy|Rekrutacja Obca/;
const data = {
  companies: [{ id: companyA, name: 'Firma A', owner_id: userId }, { id: companyB, name: 'Firma B', owner_id: uuid(51) }],
  company_members: [{ company_id: companyA, user_id: ids.recruiter, role: 'recruiter' }, { company_id: companyB, user_id: userId, role: 'recruiter' }],
  recruitments: [{ id: recA, company_id: companyA, position_id: posA, status: 'open', name: 'Rekrutacja HRBP' },
    { id: recBroken, company_id: companyA, position_id: posA, status: 'open', name: 'Rekrutacja Uszkodzona' },
    { id: recB, company_id: companyB, position_id: posB, status: 'open', name: 'Rekrutacja Obca' },
    { id: recNone, company_id: companyA, position_id: posA, status: 'open', name: 'Rekrutacja Bez Sesji' }],
  positions: [{ id: posA, company_id: companyA, status: 'active', updated_at: ts }, { id: posB, company_id: companyB, status: 'active', updated_at: ts }],
  candidates: [
    { id: uuid(71), company_id: companyA, first_name: 'Anna', last_name: 'Finalistka' },
    { id: uuid(72), company_id: companyA, first_name: 'Beata', last_name: 'Bezdowodu' },
    { id: uuid(73), company_id: companyA, first_name: 'Celina', last_name: 'Dostepna' },
    { id: uuid(74), company_id: companyB, first_name: 'Kandydat', last_name: 'Obcy' },
  ],
  applications: [
    { id: ids.applicationA, company_id: companyA, recruitment_id: recA, candidate_id: uuid(71), status: 'in_progress' },
    { id: ids.applicationB, company_id: companyA, recruitment_id: recA, candidate_id: uuid(72), status: 'in_progress' },
    { id: appC, company_id: companyA, recruitment_id: recA, candidate_id: uuid(73), status: 'in_progress' },
    { id: appForeign, company_id: companyB, recruitment_id: recB, candidate_id: uuid(74), status: 'in_progress' },
  ],
  recruitment_shortlist_entries: [ids.applicationA, ids.applicationB, appC].map(application_id => ({ company_id: companyA, recruitment_id: recA, application_id, removed_at: null })),
  latest_exercise_definitions: [],
};
const sessions = { [recA]: ids.session, [recBroken]: uuid(91) };
// SC-AC-EXPORT-AUDIT: the stub's audit RPC succeeds unless the test switches it off.
const audit = { fail: false, calls: [] };
// SC-016x (#730): a closing time for one subtest (summer); undefined = the fixture as it is.
const clock = { closedAt: undefined };
const withClock = payload => { if (clock.closedAt) { payload.session.status = 'closed'; payload.session.closedAt = clock.closedAt; } return payload; };
// R3-AC-NAMES: off = the name RPC does not exist (404, as before the migration); on = it answers
// only for company A + its recruitment, like the database (42501 for anything else).
const names = { on: false, calls: [] };
// ROADMAP R3: undefined = the entitlement RPC is absent (404, page falls back to the forms);
// otherwise the rows public.sc19_catalog_entitlements returns for the company asked about.
const entitlements = { rows: undefined, calls: [] };
const broken = () => { const payload = sessionPayload(); payload.finalists[0].stages[0].pair.sheets[1].authorId = ids.owner; return payload; };

async function startStub(t, requests) {
  const stub = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stub');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/auth/v1/user') return res.end(JSON.stringify({ id: userId, aud: 'authenticated', email: 'test@example.invalid' }));
    if (!url.pathname.startsWith('/rest/v1/')) { res.statusCode = 404; return res.end('{}'); }
    const name = url.pathname.split('/').at(-1);
    requests.push({ name, method: req.method });
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const args = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (name === 'ac_session_find') return res.end(JSON.stringify(sessions[args.recruitment] ?? null));
      if (name === 'ac_session_read') return res.end(JSON.stringify(args.session === ids.session ? withClock(sessionPayload()) : broken()));
      if (name === 'record_assessment_center_session_export') {
        audit.calls.push(args);
        if (audit.fail) { res.statusCode = 503; return res.end(JSON.stringify({ code: '57P03', message: 'synthetic audit outage' })); }
        return res.end(JSON.stringify(uuid(99)));
      }
      if (name === 'ac_assessor_display_names' && names.on) {
        names.calls.push(args);
        if (args.target_company !== companyA || args.target_recruitment !== recA) { res.statusCode = 403; return res.end(JSON.stringify({ code: '42501', message: 'forbidden' })); }
        return res.end(JSON.stringify([{ user_id: ids.recruiter, display_name: 'rekruter@example.invalid' }]));
      }
      if (name === 'sc19_catalog_entitlements' && entitlements.rows !== undefined) {
        entitlements.calls.push(args);
        return res.end(JSON.stringify(args.target_company === companyA ? entitlements.rows : []));
      }
      res.statusCode = 404; return res.end(JSON.stringify({ code: 'PGRST202', message: 'unknown rpc' }));
    }
    let rows = [...(data[name] ?? [])];
    for (const [key, value] of url.searchParams) {
      if (value.startsWith('eq.')) rows = rows.filter(row => String(row[key]) === value.slice(3));
      if (value.startsWith('gt.')) rows = rows.filter(row => String(row[key]) > value.slice(3));
    }
    res.end(JSON.stringify(req.headers.accept?.includes('application/vnd.pgrst.object+json') ? rows[0] ?? null : rows));
  });
  await new Promise(resolve => stub.listen(0, '127.0.0.1', resolve));
  t.after(() => { stub.closeAllConnections(); stub.close(); });
  return stub.address().port;
}

async function startNext(t, stubPort, env) {
  const reservation = createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, VERCEL_ENV: '', AC_PAIRED_SHEETS_PREVIEW: '', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: '', ...env, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${stubPort}`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-key', NEXT_PUBLIC_SITE_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = ''; child.stdout.on('data', chunk => logs += chunk); child.stderr.on('data', chunk => logs += chunk);
  t.after(() => child.kill());
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    if (child.exitCode !== null) throw new Error(logs);
    try { ready = (await fetch(base)).ok; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  assert.ok(ready, 'Next started');
  return base;
}

test('SC-AC-SESSION HTTP: session page renders the evidence report, isolates context and fails closed', async t => {
  const token = [Buffer.from('{}').toString('base64url'), Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'synthetic'].join('.');
  const cookie = 'sb-127-auth-token=base64-' + Buffer.from(JSON.stringify({ access_token: token, refresh_token: 'synthetic', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user: { id: userId } })).toString('base64url');
  const requests = [];
  const stubPort = await startStub(t, requests);
  const base = await startNext(t, stubPort, { VERCEL_ENV: 'preview', AC_PAIRED_SHEETS_PREVIEW: 'true' });
  const get = async (origin, company, recruitment) => {
    requests.length = 0;
    const res = await fetch(`${origin}/dashboard/${company}/recruitments/${recruitment}/assessment-center`, { redirect: 'manual', headers: { Cookie: cookie } });
    return { res, html: (await res.text()).replaceAll('<!-- -->', ''), seen: requests.slice() };
  };

  await t.test('panel to result: plan, both assessors, agreed and discrepant items, first and revised attempt, expert note', async () => {
    const { res, html, seen } = await get(base, companyA, recA);
    assert.equal(res.status, 200);
    assert.match(html, /Sesja Assessment Center — Rekrutacja HRBP/);
    assert.match(html, /Plan pokrycia kompetencji/); assert.match(html, /Sesja otwarta/);
    assert.match(html, /Etap 1 — diagnoza przyczyn rotacji/); assert.match(html, /Symulacja z człowiekiem/);
    assert.match(html, /Anna Finalistka/); assert.match(html, /Beata Bezdowodu/);
    assert.match(html, /AsesorPierwszy — syntetyczna obserwacja kryterium 1\./); assert.match(html, /AsesorDrugi — syntetyczna obserwacja kryterium 1\./);
    assert.match(html, /Uzgodniono: Zgodne z wymaganiami — UzasadnienieUzgodnienia/);
    assert.match(html, /Jawna rozbieżność — obie oceny pozostają: OpisRozbieznosci/);
    assert.match(html, /Propozycja uzgodnienia \(Ty\): Zgodne z wymaganiami — UzasadnienieDrugie/);
    // ROADMAP R3: assessors by readable label, never by account id.
    assert.match(html, /Asesor 1 · Ty<\/strong>/); assert.match(html, /Asesor 2 · Członek zespołu 1<\/strong>/);
    // #338: explicit evidence gaps per finalist, with the reason and the assessor label.
    assert.match(html, /Braki dowodów/);
    assert.match(html, /Niewystarczające dane, bez dowodu: Asesor 2 \(Członek zespołu 1\)\./);
    assert.match(html, /Czeka na oddanie obu niezależnych arkuszy\./); assert.match(html, /Nie przypisano asesorów — brak arkuszy\./);
    // Ids stay only as form values and React keys; the visible text never shows one.
    const visible = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]*>/g, ' ');
    for (const id of [ids.owner, ids.recruiter]) assert.ok(!visible.includes(id), 'no assessor account id in the visible page text');
    for (const marker of ['PierwszaProba', 'InformacjaZwrotna', 'PoprawionaPraca', 'OpisZmiany', 'DowodZmiany', 'NotatkaEksperta', 'Zmiana potwierdzona dowodem']) assert.match(html, new RegExp(marker), marker);
    assert.match(html, /Oddaj swój niezależny arkusz/);
    assert.doesNotMatch(html, FOREIGN);
    // Reading the page changes nothing: its two read RPCs (plus the layout's read-only brand lookup), every other request is a GET.
    assert.deepEqual(Array.from(new Set(seen.filter(request => request.method !== 'GET' && request.name !== 'brand_published').map(request => `${request.method} ${request.name}`))).sort(), ['POST ac_assessor_display_names', 'POST ac_session_find', 'POST ac_session_read']);
  });

  await t.test('SC-016x: czas polski zimą (otwarcie, UTC+1) i latem (zamknięcie, UTC+2); dateTime zostaje surowy', async () => {
    const winter = await get(base, companyA, recA);
    assert.match(winter.html, /<time date[Tt]ime="2026-11-12T09:01:00\+00:00">12 listopada 2026 10:01 \(czasu polskiego\)<\/time>/);
    clock.closedAt = '2026-07-10T10:00:00+00:00';
    try {
      const summer = await get(base, companyA, recA);
      assert.match(summer.html, /zamknięta <time date[Tt]ime="2026-07-10T10:00:00\+00:00">10 lipca 2026 12:00 \(czasu polskiego\)<\/time>/);
      assert.doesNotMatch(summer.html, /\d{2}:\d{2}:\d{2}\+00:00<\/time>/);
    } finally { clock.closedAt = undefined; }
  });

  await t.test('missing data stays "brak danych"; no points, ranking position or hiring suggestion anywhere', async () => {
    const { html } = await get(base, companyA, recA);
    const start = html.indexOf('Beata Bezdowodu</h3>');
    assert.ok(start > 0);
    const second = html.slice(start, html.indexOf('</article>', start));
    assert.match(second, /brak danych<\/strong> — żaden asesor nie zapisał jeszcze dowodu/);
    assert.match(second, /Pierwsza próba<\/dt><dd>brak danych<\/dd>/); assert.match(second, /Dowód zmiany<\/dt><dd>brak danych<\/dd>/);
    assert.doesNotMatch(second, /Zgodne z wymaganiami|Powyżej wymagań|Poniżej wymagań/, 'no invented rating for a finalist without evidence');
    assert.match(html, /Kolejność finalistów to kolejność dodania do sesji — nie jest rankingiem/);
    assert.doesNotMatch(html, /\bpunkt(y|ów)?\b|\bwynik łączny|rekomendacj|rekomend|odrzuc|zatrudnij|miejsce \d|\d+\s*\/\s*\d+ pkt/i);
    // Finalist advice is shown, the limit is stated, and the owner can add the third shortlisted person.
    assert.match(html, /Zalecane jest 5–6 finalistów\. Obecnie: 2\./); assert.match(html, /Twardy limit: 10/);
    assert.match(html, /Celina Dostepna/);
  });

  await t.test('a foreign company, a foreign recruitment in the URL and a malformed payload never leak or half-render', async () => {
    const crossed = await get(base, companyB, recA);
    assert.equal(crossed.res.status, 404); assert.doesNotMatch(crossed.html, /Anna Finalistka|AsesorPierwszy/);
    assert.ok(crossed.seen.every(request => !request.name.startsWith('ac_session')), 'no session RPC for a recruitment outside the company in the URL');
    const other = await get(base, companyB, recB);
    assert.equal(other.res.status, 200); assert.match(other.html, /nie zaplanowano jeszcze sesji/);
    assert.doesNotMatch(other.html, /Anna Finalistka|AsesorPierwszy|Rekrutacja HRBP/);
    const bad = await get(base, companyA, recBroken);
    assert.equal(bad.res.status, 200); assert.match(bad.html, /Nie udało się zweryfikować danych sesji\. Raport nie jest wyświetlany\./);
    assert.doesNotMatch(bad.html, /AsesorPierwszy|PierwszaProba|Raport sesji/);
  });

  await t.test('CSV export: written to the audit log before the file; audit failure = 503 and no file', async () => {
    const url = `${base}/dashboard/${companyA}/recruitments/${recA}/assessment-center/export`;
    audit.fail = false; audit.calls.length = 0;
    const ok = await fetch(url, { redirect: 'manual', headers: { Cookie: cookie } });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /text\/csv/);
    assert.match(ok.headers.get('content-disposition'), /attachment; filename="skillcheck-assessment-center-/);
    assert.match(await ok.text(), /ac-session-csv-v2/);
    assert.deepEqual(audit.calls, [{ target_company: companyA, target_recruitment: recA, target_session: ids.session, export_kind: 'ac_session_csv' }]);
    audit.fail = true; audit.calls.length = 0;
    const failed = await fetch(url, { redirect: 'manual', headers: { Cookie: cookie } });
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get('content-disposition'), null);
    assert.equal(failed.headers.get('cache-control'), 'private, no-store');
    const text = await failed.text();
    assert.equal(JSON.parse(text).error, 'audit_failed');
    assert.doesNotMatch(text, /Anna Finalistka|ac-session-csv-v2|AsesorPierwszy/);
    assert.equal(audit.calls.length, 1);
    audit.fail = false;
    // A recruitment of another company in the URL never reaches the audit RPC.
    audit.calls.length = 0;
    const crossed = await fetch(`${base}/dashboard/${companyB}/recruitments/${recA}/assessment-center/export`, { redirect: 'manual', headers: { Cookie: cookie } });
    assert.equal(crossed.status, 404);
    assert.deepEqual(audit.calls, []);
  });

  await t.test('R3-AC-NAMES: the database-supplied name replaces the label on the page and in the CSV; ids never shown', async () => {
    names.on = true; names.calls.length = 0;
    try {
      const { res, html } = await get(base, companyA, recA);
      assert.equal(res.status, 200);
      assert.match(html, /Asesor 1 · Ty<\/strong>/); assert.match(html, /Asesor 2 · rekruter@example\.invalid<\/strong>/);
      assert.match(html, /Niewystarczające dane, bez dowodu: Asesor 2 \(rekruter@example\.invalid\)\./);
      assert.doesNotMatch(html, /Członek zespołu 1/);
      const visible = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]*>/g, ' ');
      for (const id of [ids.owner, ids.recruiter]) assert.ok(!visible.includes(id));
      assert.deepEqual(names.calls, [{ target_company: companyA, target_recruitment: recA }]);
      const csv = await (await fetch(`${base}/dashboard/${companyA}/recruitments/${recA}/assessment-center/export`, { redirect: 'manual', headers: { Cookie: cookie } })).text();
      assert.match(csv, /"rekruter@example\.invalid"/);
      assert.ok(!csv.includes(ids.recruiter));
      // Another company's page never asks for or shows company A's names.
      names.calls.length = 0;
      const other = await get(base, companyB, recB);
      assert.doesNotMatch(other.html, /example\.invalid/);
    } finally { names.on = false; }
  });

  await t.test('R3: without the paid ASSESSMENT CENTER package the owner sees why instead of the plan forms', async () => {
    try {
      entitlements.rows = []; entitlements.calls.length = 0;
      const none = await get(base, companyA, recNone);
      assert.equal(none.res.status, 200);
      assert.match(none.html, /dostępna dla firm z opłaconym pakietem ASSESSMENT CENTER\. Twoja firma nie ma jeszcze tego pakietu\./);
      assert.doesNotMatch(none.html, /Utwórz sesję/);
      assert.deepEqual(entitlements.calls, [{ target_company: companyA }]);
      for (const rows of [[{ code: 'package:WERYFIKACJA', available: 1, used: 0 }], [{ code: 'package:ASSESSMENT_CENTER', available: 0, used: 1 }]]) {
        entitlements.rows = rows;
        assert.match((await get(base, companyA, recNone)).html, /Twoja firma nie ma jeszcze tego pakietu/, JSON.stringify(rows));
      }
      entitlements.rows = [{ code: 'package:ASSESSMENT_CENTER', available: 1, used: 0 }];
      const paid = await get(base, companyA, recNone);
      assert.match(paid.html, /Utwórz sesję/); assert.doesNotMatch(paid.html, /nie ma jeszcze tego pakietu/);
      // A malformed answer never blocks the page: the database still decides (PT402).
      entitlements.rows = { unexpected: true };
      assert.match((await get(base, companyA, recNone)).html, /Utwórz sesję/);
      // An open session does not ask about the package at all.
      entitlements.rows = []; entitlements.calls.length = 0;
      assert.doesNotMatch((await get(base, companyA, recA)).html, /nie ma jeszcze tego pakietu/);
      assert.deepEqual(entitlements.calls, []);
    } finally { entitlements.rows = undefined; }
  });

  await t.test('without the Preview flag the page does not exist', async () => {
    const plain = await startNext(t, stubPort, { VERCEL_ENV: 'preview', AC_PAIRED_SHEETS_PREVIEW: '' });
    const off = await get(plain, companyA, recA);
    assert.equal(off.res.status, 404); assert.doesNotMatch(off.html, /Anna Finalistka|Plan pokrycia/);
    assert.deepEqual(off.seen.filter(request => request.name.startsWith('ac_session')), []);
    const production = await startNext(t, stubPort, { VERCEL_ENV: 'production', AC_PAIRED_SHEETS_PREVIEW: 'true' });
    assert.equal((await get(production, companyA, recA)).res.status, 404);
    // SC-016f: production with the live-sales flag OFF stays closed, even with a paid package.
    try {
      entitlements.rows = [{ code: 'package:ASSESSMENT_CENTER', available: 1, used: 0 }];
      assert.equal((await get(production, companyA, recA)).res.status, 404);
      assert.equal((await fetch(`${production}/dashboard/${companyA}/recruitments/${recA}/assessment-center/export`, { redirect: 'manual', headers: { Cookie: cookie } })).status, 404);
    } finally { entitlements.rows = undefined; }
  });

  await t.test('SC-016f: production with live sales ON opens the session only for a company with the paid package', async () => {
    const live = await startNext(t, stubPort, { VERCEL_ENV: 'production', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' });
    const exportOf = (company, recruitment) => fetch(`${live}/dashboard/${company}/recruitments/${recruitment}/assessment-center/export`, { redirect: 'manual', headers: { Cookie: cookie } });
    try {
      // Paid ASSESSMENT CENTER package: the full session page and the CSV export work.
      entitlements.rows = [{ code: 'package:ASSESSMENT_CENTER', available: 1, used: 0 }]; entitlements.calls.length = 0;
      const paid = await get(live, companyA, recA);
      assert.equal(paid.res.status, 200);
      assert.match(paid.html, /Plan pokrycia kompetencji/); assert.match(paid.html, /Anna Finalistka/);
      assert.deepEqual(entitlements.calls, [{ target_company: companyA }]);
      audit.calls.length = 0;
      const csv = await exportOf(companyA, recA);
      assert.equal(csv.status, 200); assert.match(await csv.text(), /ac-session-csv-v2/);
      assert.equal(audit.calls.length, 1);
      // No package (missing, another package, used up) or an unreadable answer: polite refusal, no session read, no file.
      for (const rows of [[], [{ code: 'package:WERYFIKACJA', available: 1, used: 0 }], [{ code: 'package:ASSESSMENT_CENTER', available: 0, used: 1 }], { unexpected: true }]) {
        entitlements.rows = rows;
        const refused = await get(live, companyA, recA);
        assert.equal(refused.res.status, 200, JSON.stringify(rows));
        assert.match(refused.html, Array.isArray(rows) ? /Twoja firma nie ma jeszcze tego pakietu/ : /Nie udało się teraz sprawdzić pakietu firmy/, JSON.stringify(rows));
        assert.doesNotMatch(refused.html, /Anna Finalistka|Plan pokrycia|Utwórz sesję/);
        assert.ok(refused.seen.every(request => !request.name.startsWith('ac_session')), 'no session RPC without the package');
        audit.calls.length = 0;
        const file = await exportOf(companyA, recA);
        assert.equal(file.status, Array.isArray(rows) ? 402 : 503);
        assert.equal(file.headers.get('content-disposition'), null);
        assert.doesNotMatch(await file.text(), /Anna Finalistka|ac-session-csv-v2/);
        assert.deepEqual(audit.calls, []);
      }
      // Tenant isolation first: a foreign recruitment in the URL is 404 before any package read.
      entitlements.rows = [{ code: 'package:ASSESSMENT_CENTER', available: 1, used: 0 }]; entitlements.calls.length = 0;
      const crossed = await get(live, companyB, recA);
      assert.equal(crossed.res.status, 404); assert.doesNotMatch(crossed.html, /Anna Finalistka|AsesorPierwszy/);
      assert.equal((await exportOf(companyB, recA)).status, 404);
      assert.deepEqual(entitlements.calls, []);
    } finally { entitlements.rows = undefined; }
  });
});
