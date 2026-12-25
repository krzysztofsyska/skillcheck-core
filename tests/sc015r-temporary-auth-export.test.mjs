// ROADMAP R2 SC-015r (#908): chwilowy błąd usługi logowania przy pobieraniu raportu to nieudane pobranie, nie brak
// logowania. Prawdziwe są klient logowania Supabase (jego błędy powstają z odpowiedzi HTTP), trzy eksporty CSV i strona
// raportu preselekcji; atrapą jest sieć i odczyt tabel. Dane syntetyczne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { exportCandidateReport } from '../lib/candidate-report-export.ts';
import { summariseCandidateReport } from '../lib/candidate-report.ts';
import { exportAcSession } from '../lib/assessment-center-session-export.ts';
import { exportScreeningReport } from '../lib/screening-report-export.ts';
import * as reportSource from '../lib/screening-report-source.ts';
import * as screeningReport from '../lib/screening-report.ts';
import { ids, sessionPayload } from './helpers/ac-session-payload.mjs';
import { uuid, company, recruitment, application, fixture } from './helpers/screening-report-fixture.mjs';

const user = { id: ids.owner, aud: 'authenticated', email: 'rekruter@przyklad.pl' };
const RAW = 'synthetic raw auth message';

const json = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const now = () => Math.floor(Date.now() / 1000);
const live = () => ({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now() + 3600, user });
const expired = () => ({ ...live(), expires_at: now() - 3600 });

const temporary = {
  'no connection': { reply: async () => { throw new TypeError(RAW); } },
  '503': { reply: json(503, { msg: RAW }) },
  '429': { reply: json(429, { error_code: 'over_request_rate_limit', msg: RAW }) },
};
const signedOut = {
  'no session': { session: null, reply: json(500, {}) },
  'expired session, refresh refused': { session: expired(), reply: json(400, { error_code: 'refresh_token_not_found', msg: RAW }) },
  'revoked session': { reply: json(403, { error_code: 'session_not_found', msg: RAW }) },
  'unknown error': { reply: json(418, { msg: RAW }) },
};

// Klient z prawdziwym `auth`; każdy odczyt tabeli i każde RPC (także wpis o pobraniu) jest rejestrowane.
function setup({ session = live(), reply }, data = {}) {
  const stored = new Map(session ? [['session', JSON.stringify(session)]] : []);
  const { auth } = createClient('http://auth.invalid', 'test-only-public-key', {
    auth: { storageKey: 'session', persistSession: true, autoRefreshToken: false, detectSessionInUrl: false,
      storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); }, removeItem: key => { stored.delete(key); } } },
    global: { fetch: reply },
  });
  const calls = [];
  const query = name => {
    calls.push(name);
    const filters = []; let range = [0, Infinity], single = false;
    const result = () => {
      if (name.startsWith('record_')) return uuid(777);
      if (!Array.isArray(data[name])) return data[name] ?? [];
      const rows = data[name].filter(row => filters.every(([key, values]) => values.includes(row[key])));
      return single ? rows[0] ?? null : rows.slice(range[0], range[1] + 1);
    };
    const builder = { select: () => builder, order: () => builder,
      eq: (key, value) => { filters.push([key, [value]]); return builder; }, in: (key, values) => { filters.push([key, values]); return builder; },
      range: (from, to) => { range = [from, to]; return builder; }, maybeSingle: () => { single = true; return builder; },
      then: (resolve, reject) => Promise.resolve({ data: result(), error: null }).then(resolve, reject) };
    return builder;
  };
  return { calls, client: { auth, from: query, rpc: query } };
}

const candidateReport = {
  recruitmentName: 'Rekrutacja testowa', positionTitle: 'Kurier', applicationId: application, analysisVersion: 1, documentVersion: 1,
  stale: false, reanalysisRequested: false, legacyAnalysis: false, analysisStatus: 'completed', requirements: [],
  summary: summariseCandidateReport([]), generatedAt: '2026-11-16T10:00:00.000Z',
};
const acData = {
  companies: [{ id: company, owner_id: ids.owner }], company_members: [],
  recruitments: [{ id: ids.recruitment, company_id: company, position_id: uuid(60), name: 'Rekrutacja testowa' }],
  positions: [{ id: uuid(60), company_id: company }],
  applications: [ids.applicationA, ids.applicationB].map((id, i) => ({ id, company_id: company, recruitment_id: ids.recruitment, candidate_id: uuid(70 + i) })),
  candidates: [0, 1].map(i => ({ id: uuid(70 + i), company_id: company, first_name: 'Osoba', last_name: `Testowa ${i}` })),
  ac_session_find: ids.session, ac_session_read: sessionPayload(),
};

const exportsUnderTest = {
  'candidate report': { audit: 'record_candidate_report_export', data: {}, message: 'Nie udało się przygotować raportu. Spróbuj ponownie.',
    run: s => exportCandidateReport(s.client, { companyId: company, recruitmentId: recruitment, applicationId: application },
      { load: async () => { s.calls.push('report'); return candidateReport; } }) },
  'Assessment Center session': { audit: 'record_assessment_center_session_export', data: acData,
    run: s => exportAcSession(s.client, { companyId: company, recruitmentId: ids.recruitment }, { enabled: true }) },
  'preselection report': { audit: 'record_screening_report_export', data: fixture(), message: 'Nie udało się przygotować raportu. Spróbuj ponownie.',
    run: s => exportScreeningReport(s.client, company, recruitment) },
};

async function refused(response, status, code, message) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.equal(response.headers.get('content-disposition'), null, 'no file');
  assert.equal(response.headers.get('location'), null, 'no redirect');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.ok(!text.includes(RAW), 'the raw error is never shown');
  const body = JSON.parse(text);
  assert.equal(body.error, code);
  if (message) assert.equal(body.message, message);
  else assert.match(body.message, code === 'failed' ? /Spróbuj ponownie\.$/ : /^Zaloguj się/);
}

for (const [name, { run, audit, data, message }] of Object.entries(exportsUnderTest)) {
  for (const [state, options] of Object.entries(temporary)) test(`${name}: ${state} is a failed export, not a missing login`, async () => {
    const s = setup(options, data);
    await refused(await run(s), 500, 'failed', message);
    assert.deepEqual(s.calls, [], 'no data read, no export entry');
  });
  for (const [state, options] of Object.entries(signedOut)) test(`${name}: ${state} still asks for a login`, async () => {
    const s = setup(options, data);
    await refused(await run(s), 401, 'unauthenticated');
    assert.deepEqual(s.calls, [], 'no data read, no export entry');
  });
  test(`${name}: a confirmed user gets the file after one export entry`, async () => {
    const s = setup({ reply: json(200, user) }, data);
    const response = await run(s);
    assert.equal(response.status, 200, response.ok ? '' : await response.text());
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="skillcheck-.+\.csv"$/);
    assert.deepEqual(s.calls.filter(call => call.startsWith('record_')), [audit]);
    assert.equal(s.calls.at(-1), audit, 'the entry is the last step before the file');
  });
}

// Strona raportu preselekcji czyta ten sam loadScreeningReport i przy braku logowania przekierowuje.
function openReportPage(s) {
  const root = '../../../../../../';
  const path = fileURLToPath(new URL('../app/dashboard/[companyId]/recruitments/[recruitmentId]/report/page.tsx', import.meta.url));
  const mocks = {
    [`${root}lib/company-access`]: { redirectToLogin: async () => { throw new Error('LOGIN'); } },
    [`${root}lib/supabase/server`]: { createClient: async () => s.client }, [`${root}lib/brand-server`]: {},
    [`${root}lib/screening-report-source`]: reportSource, [`${root}lib/screening-report`]: screeningReport,
    './report-view': { ScreeningReportView: () => null }, './print-button': { PrintReportButton: () => null }, './report.module.css': { default: {} },
  };
  const mod = new Module(path); mod.filename = path;
  const local = createRequire(path);
  mod.require = id => Object.hasOwn(mocks, id) ? mocks[id] : local(id);
  mod._compile(ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, path);
  return mod.exports.default({ params: Promise.resolve({ companyId: company, recruitmentId: recruitment }), searchParams: Promise.resolve({}) });
}
for (const [state, options] of Object.entries(temporary)) test(`preselection report page: ${state} shows a retry, not a login`, async () => {
  const s = setup(options, fixture());
  const html = renderToStaticMarkup(await openReportPage(s));
  assert.match(html, /role="status"[^>]*>Nie udało się przygotować raportu\. Spróbuj ponownie\./);
  assert.match(html, /\/report">Odśwież raport</);
  assert.ok(!html.includes(RAW) && !html.includes('Pobierz CSV'));
  assert.deepEqual(s.calls, []);
});
for (const [state, options] of Object.entries(signedOut)) test(`preselection report page: ${state} still leads to login`, async () => {
  const s = setup(options, fixture());
  await assert.rejects(openReportPage(s), /^Error: LOGIN$/);
  assert.deepEqual(s.calls, []);
});
test('preselection report page: a confirmed user sees the report', async () => {
  assert.match(renderToStaticMarkup(await openReportPage(setup({ reply: json(200, user) }, fixture()))), /Pobierz CSV/);
});
