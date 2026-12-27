import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';
import { uuid } from './helpers/screening-report-fixture.mjs';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';

// SC-016t (ROADMAP R3, issue #338, audit gap L2): an Assessment Center finalist is a candidate with
// NO account and NO screen. Nothing a candidate (or anyone without a staff session) can reach may
// return AC session data or assessor sheets/keys. Two layers, synthetic data only:
//  1. static guard: no route outside the staff areas (app/dashboard, app/operator) imports an AC
//     session module or names an `ac_*` table/RPC, directly or through its local imports;
//     a negative proof shows the guard really catches a leak.
//  2. real `next start` over HTTP against a stub that WOULD serve AC data: staff gets it (positive
//     control), a candidate / no-session request gets nothing and the stub never sees an `ac_*` call.
const root = resolve(import.meta.dirname, '..');
const STAFF_AREAS = ['app/dashboard/', 'app/operator/'];
const FORBIDDEN_MODULE = /(^|\/)lib\/assessment-center-(session|pair|report|evaluation)/;
// Any `ac_*` table, RPC or column name (ac_read_pair, ac_find_pair, ac_assessor_display_names, ... included) and any
// `private.ac_*` object. `\b` keeps unrelated identifiers such as `sc_ac_x` or `back_ac_` out. A name is exempt only
// if it is listed here, with the reason; the list is empty because no candidate-facing code may name an AC object.
const AC_EXCEPTIONS = new Set([]);
const AC_TOKEN_RE = /\bprivate\.ac_\w+|\bac_\w+|assessment[-_]center[-_](session|pair|report|evaluation)/g;
const AC_TOKEN = { test: text => [...text.matchAll(AC_TOKEN_RE)].some(match => !AC_EXCEPTIONS.has(match[0])) };
// Generated DB types name every table but carry no data: ignored by the token scan only.
const TYPES_ONLY = new Set(['lib/supabase/database.types.ts']);

const walk = dir => readdirSync(dir).flatMap(name => {
  const full = join(dir, name);
  return statSync(full).isDirectory() ? (name === 'node_modules' || name === '.next' ? [] : walk(full)) : [full];
});
const posix = file => relative(root, file).split(sep).join('/');
const isStaff = path => STAFF_AREAS.some(prefix => path.startsWith(prefix));
const isCode = path => /\.(ts|tsx|js|jsx|mjs)$/.test(path);
const loadTree = () => new Map(['app', 'lib', 'components'].flatMap(dir => existsSync(join(root, dir)) ? walk(join(root, dir)) : [])
  .concat(['proxy.ts', 'middleware.ts'].map(file => join(root, file)).filter(existsSync))
  .map(file => posix(file)).filter(isCode).map(path => [path, readFileSync(join(root, path), 'utf8')]));
const specifiers = text => [...text.matchAll(/(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map(match => match[1]);
function resolveImport(files, from, spec) {
  const base = posix(resolve(root, dirname(from), spec));
  const stem = base.replace(/\.(js|mjs)$/, '');
  return [base, `${base}.ts`, `${base}.tsx`, `${stem}.ts`, `${stem}.tsx`, `${base}/index.ts`, `${base}/index.tsx`].find(path => files.has(path));
}
// Every non-staff entry file, with the first AC reference found in its local-import closure.
function findViolations(files) {
  const found = [];
  for (const entry of files.keys()) {
    if (isStaff(entry) || !(entry.startsWith('app/') || entry === 'proxy.ts' || entry === 'middleware.ts')) continue;
    const seen = new Set(), stack = [[entry, [entry]]];
    while (stack.length) {
      const [path, chain] = stack.pop();
      if (seen.has(path)) continue; seen.add(path);
      const text = files.get(path);
      if (FORBIDDEN_MODULE.test(path) || (!TYPES_ONLY.has(path) && AC_TOKEN.test(text))) { found.push({ entry, chain, hit: path }); break; }
      for (const spec of specifiers(text)) {
        const target = resolveImport(files, path, spec);
        if (target && !TYPES_ONLY.has(target)) stack.push([target, [...chain, target]]);
      }
    }
  }
  return found;
}

test('SC-016t static guard: no route outside /dashboard and /operator reaches AC session modules or ac_* data', async t => {
  const files = loadTree();
  await t.test('real tree: candidate-facing routes exist and none reaches an AC session module or table', () => {
    const entries = [...files.keys()].filter(path => path.startsWith('app/') && !isStaff(path));
    for (const expected of ['app/zadanie-kompetencyjne/route.ts', 'app/api/competency/attempt/route.ts']) assert.ok(entries.includes(expected), `${expected} is scanned`);
    assert.deepEqual(findViolations(files), []);
  });
  await t.test('the detector is not vacuous: the staff AC page and its lib closure are recognised as AC', () => {
    const staffPage = [...files.keys()].find(path => path.startsWith('app/dashboard/') && path.endsWith('/assessment-center/page.tsx'));
    assert.ok(staffPage, 'staff AC page exists');
    const asEntry = new Map(files); asEntry.set('app/zz-probe/route.ts', files.get(staffPage).replace(/'(\.\.\/)+lib\//g, "'../../lib/"));
    assert.equal(findViolations(asEntry).filter(v => v.entry === 'app/zz-probe/route.ts').length, 1);
  });
  await t.test('negative proof: an injected candidate route that leaks AC data is caught (direct, token, transitive)', () => {
    const leaks = {
      direct: ["import { parseAssessmentCenterSession } from '../../../lib/assessment-center-session.ts';", 'export const GET = () => new Response(String(parseAssessmentCenterSession));'],
      token: ["import { createClient } from '../../../lib/supabase/server';", "export async function GET() { const s = await createClient(); return Response.json((await s.rpc('ac_session_read', { session: 'x' })).data); }"],
      transitive: ["import { helper } from '../../../lib/zz-innocent-helper.ts';", 'export const GET = () => new Response(helper());'],
    };
    for (const [kind, [head, body]] of Object.entries(leaks)) {
      const injected = new Map(files);
      injected.set('app/zadanie-kompetencyjne/leak/route.ts', `${head}\n${body}\n`);
      if (kind === 'transitive') injected.set('lib/zz-innocent-helper.ts', "import { buildAssessmentCenterReport } from './assessment-center-report.ts';\nexport const helper = () => String(buildAssessmentCenterReport);\n");
      const hits = findViolations(injected);
      assert.deepEqual(hits.map(hit => hit.entry), ['app/zadanie-kompetencyjne/leak/route.ts'], kind);
    }
    // Dynamic routes are scanned like static ones, and every existing ac_* RPC name is caught, not only the session ones.
    for (const rpc of ['ac_read_pair', 'ac_find_pair', 'ac_assign_pair', 'ac_submit_sheet', 'ac_assessor_display_names', 'ac_package_required']) {
      const probe = new Map(files);
      probe.set('app/api/probe/[id]/route.ts', `import { createClient } from '../../../../lib/supabase/server';\nexport async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) { const s = await createClient(); return Response.json((await s.rpc('${rpc}', { id: (await params).id })).data); }\n`);
      assert.deepEqual(findViolations(probe).map(hit => hit.entry), ['app/api/probe/[id]/route.ts'], rpc);
    }
    // The exceptions list is explicit and empty: nothing is silently exempt.
    assert.equal(AC_EXCEPTIONS.size, 0);
    // The same routes inside the staff area are allowed: the guard is about the boundary.
    const staff = new Map(files);
    staff.set('app/dashboard/zz/route.ts', "import { parseAssessmentCenterSession } from '../../../lib/assessment-center-session.ts';\nexport const GET = () => new Response(String(parseAssessmentCenterSession));\n");
    assert.deepEqual(findViolations(staff), []);
  });
});

// --- layer 2: real HTTP -------------------------------------------------------------------
const userId = ids.owner, companyA = uuid(1), recA = ids.recruitment, posA = uuid(31), ts = '2026-11-12T08:00:00.000Z';
const AC_DATA = /AsesorPierwszy|AsesorDrugi|Sesja Assessment Center|Anna Finalistka|UzasadnienieUzgodnienia|criteria|submission_digest/;
const data = {
  companies: [{ id: companyA, name: 'Firma A', owner_id: userId }],
  company_members: [{ company_id: companyA, user_id: ids.recruiter, role: 'recruiter' }],
  recruitments: [{ id: recA, company_id: companyA, position_id: posA, status: 'open', name: 'Rekrutacja HRBP' }],
  positions: [{ id: posA, company_id: companyA, status: 'active', updated_at: ts }],
  candidates: [{ id: uuid(71), company_id: companyA, first_name: 'Anna', last_name: 'Finalistka' }, { id: uuid(72), company_id: companyA, first_name: 'Beata', last_name: 'Bezdowodu' }],
  applications: [{ id: ids.applicationA, company_id: companyA, recruitment_id: recA, candidate_id: uuid(71), status: 'in_progress' }, { id: ids.applicationB, company_id: companyA, recruitment_id: recA, candidate_id: uuid(72), status: 'in_progress' }],
  recruitment_shortlist_entries: [ids.applicationA, ids.applicationB].map(application_id => ({ company_id: companyA, recruitment_id: recA, application_id, removed_at: null })),
  latest_exercise_definitions: [],
};
// Auth is deliberately generous: whatever token arrives is "a valid staff user". So a refusal
// below can only come from the app (no staff cookie), never from the stub. AC data is served to
// ANY caller of ac_session_find/ac_session_read, so a leaking route would show it.
async function startStub(t, requests) {
  const stub = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://stub');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/auth/v1/user') return res.end(JSON.stringify({ id: userId, aud: 'authenticated', email: 'test@example.invalid' }));
    if (url.pathname === '/auth/v1/settings') return res.end('{}'); // health probe: a working backend, so no route is 5xx for lack of one
    if (!url.pathname.startsWith('/rest/v1/')) { res.statusCode = 404; return res.end('{}'); }
    const name = url.pathname.split('/').at(-1);
    requests.push({ name, auth: req.headers.authorization ?? null, path: url.pathname });
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const args = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (name === 'ac_session_find') return res.end(JSON.stringify(ids.session));
      if (name === 'ac_session_read') return res.end(JSON.stringify(sessionPayload()));
      res.statusCode = 404; return res.end(JSON.stringify({ code: 'PGRST202', message: 'unknown rpc', args }));
    }
    let rows = [...(data[name] ?? [])];
    for (const [key, value] of url.searchParams) {
      if (value.startsWith('eq.')) rows = rows.filter(row => String(row[key]) === value.slice(3));
      if (value.startsWith('gt.')) rows = rows.filter(row => String(row[key]) > value.slice(3));
    }
    res.end(JSON.stringify(req.headers.accept?.includes('application/vnd.pgrst.object+json') ? rows[0] ?? null : rows));
  });
  await new Promise(done => stub.listen(0, '127.0.0.1', done));
  t.after(() => { stub.closeAllConnections(); stub.close(); });
  return stub.address().port;
}
async function startNext(t, stubPort) {
  const reservation = createServer(); await new Promise(done => reservation.listen(0, '127.0.0.1', done));
  const port = reservation.address().port; await new Promise(done => reservation.close(done));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, VERCEL_ENV: 'preview', AC_PAIRED_SHEETS_PREVIEW: 'true', COMPETENCY_CANDIDATE_PREVIEW: 'true', COMPETENCY_BROKER_ENABLED: 'true',
      SC19_LIVE_EXTENDED_PACKAGES_ENABLED: '', SC19_PACKAGES_ENABLED: 'true', NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${stubPort}`, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-key', NEXT_PUBLIC_SITE_URL: base },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = ''; child.stdout.on('data', chunk => logs += chunk); child.stderr.on('data', chunk => logs += chunk);
  t.after(() => child.kill());
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) {
    if (child.exitCode !== null) throw new Error(logs);
    try { ready = (await fetch(base)).ok; } catch { await new Promise(done => setTimeout(done, 100)); }
  }
  assert.ok(ready, 'Next started');
  return base;
}
// Static candidate-facing GET paths: every non-dynamic page/route outside the staff areas.
const publicPaths = () => [...loadTree().keys()].filter(path => /^app\/.*(page\.tsx|route\.ts)$/.test(path) && !isStaff(path) && !path.includes('['))
  .map(path => '/' + path.replace(/^app\//, '').replace(/\/?(page\.tsx|route\.ts)$/, '')).sort();

test('SC-016t HTTP: candidate and no-session requests never get AC session data; staff does (positive control)', async t => {
  const token = [Buffer.from('{}').toString('base64url'), Buffer.from(JSON.stringify({ sub: userId, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url'), 'synthetic'].join('.');
  const staffCookie = 'sb-127-auth-token=base64-' + Buffer.from(JSON.stringify({ access_token: token, refresh_token: 'synthetic', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user: { id: userId } })).toString('base64url');
  // A competency candidate holds only the broker's opaque cookie; no Supabase session.
  const candidateCookie = '__Secure-sc014_b3_session=synthetic-candidate-session; sc014_b3_session=synthetic-candidate-session';
  const requests = [];
  const base = await startNext(t, await startStub(t, requests));
  const acPage = `/dashboard/${companyA}/recruitments/${recA}/assessment-center`;
  const call = async (path, { cookie, method = 'GET', headers = {}, body } = {}) => {
    requests.length = 0;
    const res = await fetch(base + path, { method, redirect: 'manual', body, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
    const text = (await res.text()).replaceAll('<!-- -->', '');
    return { res, text, seen: requests.slice() };
  };
  const acCalls = seen => seen.filter(request => /(^|\/)ac_|private\.ac_/.test(request.path));

  await t.test('positive control: the same stub and server serve the AC page to a staff session', async () => {
    const { res, text, seen } = await call(acPage, { cookie: staffCookie });
    assert.equal(res.status, 200);
    assert.match(text, /Sesja Assessment Center/); assert.match(text, /AsesorPierwszy/);
    assert.ok(acCalls(seen).length > 0, 'staff page reads ac_* RPCs');
  });
  await t.test('staff AC page and export without a staff session, or with only a candidate cookie, are refused with no data', async () => {
    for (const path of [acPage, `${acPage}/export`, `${acPage}/export?format=csv`]) {
      for (const cookie of [undefined, candidateCookie]) {
        const { res, text, seen } = await call(path, { cookie });
        assert.ok(res.status >= 300 && res.status !== 200, `${path} ${cookie ? 'candidate' : 'anonymous'} -> ${res.status}`);
        assert.doesNotMatch(text, AC_DATA);
        // SC-005ae: strona prowadzi do logowania, które wraca na ten sam, już znany adres; nic więcej w nim nie ma.
        assert.equal(res.headers.get('location'), path === acPage ? `/login?next=${encodeURIComponent(acPage)}` : null);
        assert.deepEqual(acCalls(seen), []);
      }
    }
  });
  await t.test('candidate competency routes answer without AC data, headers or ac_* backend calls (5xx, 503 included, fails)', async () => {
    // The broker POST handler cannot run under `next start` (pinned HTTPS origin, non-loopback gateway DSN): its
    // behaviour with a real candidate session is proved in tests/ac-candidate-boundary-broker.test.mjs. Here only
    // answers that come from a handler that demonstrably ran are accepted: 405 from the real broker route, and the pages.
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) {
      const { res, text, seen } = await call('/api/competency/attempt', { cookie: candidateCookie, method });
      assert.equal(res.status, 405, `${method} /api/competency/attempt -> ${res.status} (the route handler must have run)`);
      if (method !== 'HEAD') assert.deepEqual(JSON.parse(text), { error: 'method_not_allowed' });
      assert.doesNotMatch(text, AC_DATA); assert.doesNotMatch([...res.headers.entries()].join('\n'), AC_DATA);
      assert.deepEqual(acCalls(seen), []);
    }
    for (const path of ['/zadanie-kompetencyjne', '/zadanie-kompetencyjne?session=' + ids.session, '/zadanie-kompetencyjne?ac_session_read=1']) {
      const { res, text, seen } = await call(path, { cookie: candidateCookie });
      assert.ok(res.status < 500, `${path} -> ${res.status}`);
      assert.doesNotMatch(text, AC_DATA, path);
      assert.doesNotMatch([...res.headers.entries()].join('\n'), AC_DATA, path);
      assert.deepEqual(acCalls(seen), [], path);
    }
  });
  await t.test('every static candidate-facing page and route (found in the app tree) leaks nothing, with and without a candidate cookie', async () => {
    const paths = publicPaths();
    assert.ok(paths.includes('/zadanie-kompetencyjne') && paths.includes('/api/competency/attempt') && paths.length > 10, paths.join(','));
    for (const path of paths) {
      for (const cookie of [undefined, candidateCookie]) {
        const { res, text, seen } = await call(path, { cookie });
        assert.ok(res.status < 500, `${path} -> ${res.status} (5xx, 503 included, fails)`);
        assert.doesNotMatch(text, AC_DATA, path);
        assert.deepEqual(acCalls(seen), [], path);
      }
    }
  });
});
