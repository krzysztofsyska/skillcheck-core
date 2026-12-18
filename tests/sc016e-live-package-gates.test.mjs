// R3/R7 SC-016e: CHARACTERIZATION test (offline audit, docs/checks/sc016e-live-package-gates-2026-12-18.md).
//
// It records what the code does TODAY; it does not change behaviour. Question: after the owner
// switches on SC19_LIVE_EXTENDED_PACKAGES_ENABLED (R7 SC-019c, default off), what can a production
// customer who paid for WERYFIKACJA or ASSESSMENT CENTER actually use?
//
// Offline only: synthetic environments (no real key, URL password or token), no network, no
// database. Where a gate is an inline condition in a Next.js page or server action that cannot be
// imported without the Next runtime, the test pins the condition in the source text instead.
//
// R3/R7 SC-016f (issue #669) closed the gap: the assertions that were marked GAP are flipped on
// purpose below (marked SC-016f). With the live flag OFF the behaviour is pinned as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assessmentCenterPreviewEnabled } from '../lib/assessment-center-preview.ts';
import { competencyReportEnabled, competencyPackageState } from '../lib/candidate-report-competency.ts';
import { exerciseAiAutoAccessEnabled, exerciseAiAutoAccessPackageState } from '../lib/exercise-ai-auto-access.ts';
import { acPackageState } from '../lib/assessment-center-package.ts';
import { sc19StripeGate } from '../lib/sc19-stripe-config.ts';
import { stripeLiveApproved } from '../lib/sc19-stripe-invoices.ts';
import { STRIPE_PACKAGE_OFFERS, liveExtendedPackagesEnabled, stripeLivePackageExtension, stripePackageExtension, stripeStoreExtension } from '../lib/sc19-stripe-packages.ts';
import { GET as candidateTestPage } from '../app/zadanie-kompetencyjne/route.ts';
import {
  livePaidPackagesOnSale, paidPackageRefusal, paidPackageScreenAllowed, paidPackageScreensEnabled, paidPackageScreensMode,
  resolvePaidPackageScreen, PAID_PACKAGE_CHECK_FAILED_TEXT,
} from '../lib/paid-package-screens.ts';
import { AC_PACKAGE_MISSING_TEXT } from '../lib/assessment-center-session.ts';
import { COMPETENCY_PACKAGE_MISSING_TEXT } from '../lib/competency-package.ts';

const src = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const R = 'app/dashboard/[companyId]/recruitments/[recruitmentId]/';

// Synthetic production deployment of https://skillcheck.pl. Every value is made up for the
// test; the shapes only satisfy the format checks in lib/sc19-stripe-config.ts.
const PRODUCTION = Object.freeze({
  VERCEL: '1', VERCEL_ENV: 'production', NODE_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main',
  NEXT_PUBLIC_SUPABASE_URL: 'https://wsvjawuikxfzjyivxgsu.supabase.co', NEXT_PUBLIC_SITE_URL: 'https://skillcheck.pl',
  STRIPE_SECRET_KEY: 'sk_live_' + 'x'.repeat(24), STRIPE_WEBHOOK_SECRET: 'whsec_' + 'y'.repeat(32),
  SC19_P24_CHECKOUT_DATABASE_URL: 'postgresql://sc19_p24_checkout.wsvjawuikxfzjyivxgsu:synthetic@aws-0-eu-west-1.pooler.supabase.com:6543/postgres',
  SC19_PACKAGES_ENABLED: 'true',
});
// Every feature flag that today opens a competency test or an Assessment Center screen, all ON.
const ALL_FEATURE_FLAGS_ON = Object.freeze({
  AC_PAIRED_SHEETS_PREVIEW: 'true', COMPETENCY_CANDIDATE_PREVIEW: 'true', COMPETENCY_BROKER_ENABLED: 'true',
  EXERCISE_AI_ENABLED: 'true', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true',
});
const PREVIEW = Object.freeze({ VERCEL: '1', VERCEL_ENV: 'preview', NODE_ENV: 'production' });

/** Runs fn with process.env replaced by exactly `env` (helpers that read process.env directly). */
async function withEnv(env, fn) {
  const saved = { ...process.env };
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, env);
  try { return await fn(); } finally {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test('SC-016e: with the live flag ON, production really sells WERYFIKACJA and ASSESSMENT CENTER', async () => {
  const env = { ...PRODUCTION, ...ALL_FEATURE_FLAGS_ON };
  const gate = sc19StripeGate(env, 'https://skillcheck.pl');
  assert.equal(gate.ok, true, gate.reason);
  assert.equal(gate.config.deployment, 'production');
  assert.equal(gate.config.mode, 'live');
  assert.equal(stripeLiveApproved(gate.config, true), true, 'live checkout opens on production (with Fakturownia)');
  assert.equal(liveExtendedPackagesEnabled(env), true);
  assert.equal(stripeStoreExtension('live', env), stripePackageExtension, 'both package offers are listed for real money');
  const client = { async query(sql) { return { rows: /to_regclass/.test(sql) ? [{ ok: true }] : [] }; } };
  assert.deepEqual((await stripePackageExtension.offers(client)).map(o => o.plan).sort(), ['ASSESSMENT_CENTER', 'WERYFIKACJA']);
  // Flag OFF (default): live keeps both „wkrótce” — nothing can be bought, so no gap today.
  const off = { ...PRODUCTION };
  assert.equal(stripeStoreExtension('live', off), stripeLivePackageExtension);
  assert.deepEqual(await stripeLivePackageExtension.offers(client), []);
});

test('SC-016e: what the buyer is promised at checkout (offer terms text)', () => {
  const byPlan = Object.fromEntries(STRIPE_PACKAGE_OFFERS.map(o => [o.plan, o.termsText]));
  assert.match(byPlan.WERYFIKACJA, /60 analiz CV, testy kompetencji dla kandydatów z shortlisty i rozszerzony raport/);
  assert.match(byPlan.ASSESSMENT_CENTER, /50 analiz CV, testy kompetencji, zadania praktyczne i sesja Assessment Center/);
  assert.match(byPlan.ASSESSMENT_CENTER, /Pakiet przyznajemy automatycznie po potwierdzeniu płatności/);
});

test('SC-016e: the paid package reaches the database entitlement the gates read (DB layer is consistent)', () => {
  const live = src('supabase/migrations/20261218090000_r7_live_extended_packages.sql');
  assert.match(live, /o\.mode not in \('test','live'\)/, 'grant_package accepts a paid LIVE order');
  assert.match(live, /insert into sc19_commerce\.entitlements\(company_id, code, available\) values \(o\.company_id, 'package:'\|\|o\.package_code, 1\)/);
  const ac = src('supabase/migrations/20261121090000_r3_ac_package_gate.sql');
  assert.match(ac, /code='package:ASSESSMENT_CENTER' and available>0 for share/);
  assert.match(ac, /perform private\.ac_package_required\(r\.company_id\)/, 'ac_session_create');
  assert.match(ac, /next_status='open' and s\.status='draft'[\s\S]*?perform private\.ac_package_required\(s\.company_id\)/, 'draft -> open');
  const test = src('supabase/migrations/20261127170000_r7_competency_test_package_gate.sql');
  assert.match(test, /code in \('package:WERYFIKACJA','package:ASSESSMENT_CENTER'\) and available>0/);
  // The page-side readers agree with the database.
  assert.equal(acPackageState([{ code: 'package:ASSESSMENT_CENTER', available: 1, used: 0 }]), 'active');
  assert.equal(acPackageState([{ code: 'package:WERYFIKACJA', available: 1, used: 0 }]), 'missing');
  assert.equal(competencyPackageState([{ code: 'package:WERYFIKACJA', available: 1, used: 0 }]), 'active');
  assert.equal(competencyPackageState([{ code: 'package:ASSESSMENT_CENTER', available: 1, used: 0 }]), 'active');
});

test('SC-016f: on production the Assessment Center screens follow the live flag; each checks the package after access', async () => {
  const LIVE_ONLY = { SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' };
  // Flag OFF: closed on production as before SC-016f, whatever the Preview flags.
  for (const flags of [{}, { ...ALL_FEATURE_FLAGS_ON, SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'false' }]) {
    await withEnv({ ...PRODUCTION, ...flags }, () => assert.equal(assessmentCenterPreviewEnabled(), false));
  }
  // Flag ON: open in 'live' mode (the Preview flag is not needed on production).
  for (const flags of [LIVE_ONLY, ALL_FEATURE_FLAGS_ON]) {
    await withEnv({ ...PRODUCTION, ...flags }, () => assert.equal(assessmentCenterPreviewEnabled(), true));
    assert.equal(paidPackageScreensMode('assessment_center', { ...PRODUCTION, ...flags }), 'live');
  }
  // Preview: unchanged ('preview' mode, no app-side package pre-check).
  await withEnv({ ...PREVIEW, AC_PAIRED_SHEETS_PREVIEW: 'true' }, () => assert.equal(assessmentCenterPreviewEnabled(), true));
  assert.equal(paidPackageScreensMode('assessment_center', { ...PREVIEW, AC_PAIRED_SHEETS_PREVIEW: 'true', ...LIVE_ONLY }), 'preview');
  // The live flag alone never opens Preview.
  await withEnv({ ...PREVIEW, ...LIVE_ONLY }, () => assert.equal(assessmentCenterPreviewEnabled(), false));
  // Every AC entry point keeps the environment gate first, and in 'live' mode checks the paid
  // ASSESSMENT CENTER package AFTER its company access check.
  const ac = R + 'assessment-center/';
  const page = src(ac + 'page.tsx');
  assert.match(page, /if \(!assessmentCenterPreviewEnabled\(\)\) notFound\(\);/);
  assert.ok(page.indexOf('if (!canEdit) notFound();') < page.indexOf('resolvePaidPackageScreen(assessmentCenterScreensMode(), () => loadAcPackageState(client, companyId))'));
  assert.ok(page.indexOf('resolvePaidPackageScreen(') < page.indexOf('await readAcSession('), 'package before the session read');
  const actions = src(ac + 'actions.ts');
  assert.match(actions, /if \(!assessmentCenterPreviewEnabled\(\)\) return \{ error: 'Sesje Assessment Center są niedostępne\.' \};/);
  assert.ok(actions.indexOf("return { error: 'Brak dostępu do tej czynności.' }") < actions.indexOf('resolvePaidPackageScreen(assessmentCenterScreensMode()'));
  assert.match(src(ac + 'export/route.ts'), /enabled: assessmentCenterPreviewEnabled\(\), packageRequired: assessmentCenterScreensMode\(\) === 'live'/);
  const exporter = src('lib/assessment-center-session-export.ts');
  assert.ok(exporter.indexOf('await accessContext(client, companyId, recruitmentId)') < exporter.indexOf('if (packageRequired)'), 'export: access before package');
  assert.match(src(R + 'page.tsx'), /canEdit&&assessmentCenterPreviewEnabled\(\)&&<p><Link href=\{`\/dashboard\/\$\{companyId\}\/recruitments\/\$\{recruitmentId\}\/assessment-center`\}>/);
  const sheets = src(R + 'paired-assessor-sheets.tsx');
  assert.match(sheets, /if \(!assessmentCenterPreviewEnabled\(\) \|\| definition\.kind !== 'assessment_center'\) return null;/);
  assert.ok(sheets.indexOf('if (!canEdit) return null;') < sheets.indexOf('resolvePaidPackageScreen('));
  const pair = src(R + 'paired-assessor-actions.ts');
  assert.equal((pair.match(/if \(!assessmentCenterPreviewEnabled\(\)\) return \{ error: 'Arkusze są niedostępne\.' \};/g) ?? []).length, 2);
  assert.equal((pair.match(/const refusal = await packageRefusal\(client, /g) ?? []).length, 2);
  assert.ok(pair.indexOf("'Brak dostępu do przypisania asesorów.'") < pair.indexOf('const refusal = await packageRefusal(client, company.id)'));
  assert.ok(pair.indexOf("'Brak dostępu do oceny.'") < pair.indexOf('const refusal = await packageRefusal(client, route.companyId)'));
});

test('SC-016f: on production the competency test (WERYFIKACJA layer) follows the live flag', async () => {
  // Flag OFF: closed on production as before, whatever the other flags.
  for (const flags of [{}, { ...ALL_FEATURE_FLAGS_ON, SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'false' }]) {
    const env = { ...PRODUCTION, ...flags };
    assert.equal(competencyReportEnabled(env), false, 'competency section of the candidate report');
    assert.equal(exerciseAiAutoAccessEnabled(env), false, 'automatic access for the shortlist');
    const page = await withEnv(env, () => candidateTestPage(new Request('https://skillcheck.pl/zadanie-kompetencyjne')));
    assert.equal(page.status, 404, 'candidate test page');
    assert.equal(await page.text(), 'Zadanie niedostępne.');
  }
  // Flag ON: report section and the recruiter screens open (package checked per company); the
  // automatic issue still needs EXERCISE_AI_ENABLED; the candidate page needs the broker switch.
  const live = { ...PRODUCTION, SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' };
  assert.equal(competencyReportEnabled(live), true);
  assert.equal(exerciseAiAutoAccessEnabled(live), false, 'no AI proposals without EXERCISE_AI_ENABLED');
  assert.equal(exerciseAiAutoAccessEnabled({ ...live, EXERCISE_AI_ENABLED: 'true' }), true);
  assert.equal((await withEnv(live, () => candidateTestPage(new Request('https://skillcheck.pl/zadanie-kompetencyjne')))).status, 404, 'broker off');
  const open = await withEnv({ ...live, COMPETENCY_BROKER_ENABLED: 'true' }, () => candidateTestPage(new Request('https://skillcheck.pl/zadanie-kompetencyjne')));
  assert.equal(open.status, 200, 'candidate page with the broker on');
  assert.equal(open.headers.get('cache-control'), 'private, no-store');
  // A token never travels in the query string: the page refuses any query (the token is in the fragment).
  const withQuery = await withEnv({ ...live, COMPETENCY_BROKER_ENABLED: 'true' }, () => candidateTestPage(new Request('https://skillcheck.pl/zadanie-kompetencyjne?grant=abc')));
  assert.equal(withQuery.status, 404);
  // Automatic issue: on production the package is read first (no database issue call without it); Preview reads nothing.
  const calls = [];
  const client = rows => ({ rpc: async (name, args) => { calls.push([name, args]); return { data: rows, error: null }; } });
  const company = '11111111-1111-4111-8111-111111111111';
  assert.equal(await exerciseAiAutoAccessPackageState(client([]), company, live), 'missing');
  assert.equal(await exerciseAiAutoAccessPackageState(client([{ code: 'package:WERYFIKACJA', available: 1, used: 0 }]), company, live), 'active');
  assert.deepEqual(calls.map(([name, args]) => [name, args.target_company]), [['sc19_catalog_entitlements', company], ['sc19_catalog_entitlements', company]]);
  calls.length = 0;
  assert.equal(await exerciseAiAutoAccessPackageState(client([]), company, { ...PREVIEW, COMPETENCY_CANDIDATE_PREVIEW: 'true' }), 'active');
  assert.deepEqual(calls, []);
  // On Preview with the flags: open, unchanged.
  const preview = { ...PREVIEW, COMPETENCY_CANDIDATE_PREVIEW: 'true', COMPETENCY_BROKER_ENABLED: 'true', EXERCISE_AI_ENABLED: 'true' };
  assert.equal(competencyReportEnabled(preview), true);
  assert.equal(exerciseAiAutoAccessEnabled(preview), true);
  assert.equal((await withEnv(preview, () => candidateTestPage(new Request('https://x.vercel.app/zadanie-kompetencyjne')))).status, 200);
  // Manual issue by the recruiter and the staff view: the shared helper, package after the access check.
  const actions = src(R + 'competency-actions.ts');
  assert.match(actions, /function mode\(\)\{return paidPackageScreensMode\('competency_test'\);\}/);
  assert.match(actions, /const current=mode\(\);if\(!current\)return null;/);
  assert.ok(actions.indexOf('if(!context.canEdit)return null;') < actions.indexOf('resolvePaidPackageScreen(current,()=>loadCompetencyPackageState(context.client,r.companyId))'));
  assert.equal((actions.match(/if\('refusal' in context\)return \{error:context\.refusal\};/g) ?? []).length, 2, 'issue/rotate/revoke and review');
  const exercises = src(R + 'applications/[applicationId]/exercises/page.tsx');
  assert.match(exercises, /const mode = canEdit \? paidPackageScreensMode\('competency_test'\) : null;/);
  assert.match(exercises, /const staffPreview = canEdit && screen\.allowed;/);
  assert.ok(exercises.indexOf('await loadBehaviorContext(route)') < exercises.indexOf('resolvePaidPackageScreen('));
  // The automatic issue checks the package before calling the database in 'live' mode.
  const auto = src(R + 'exercise-ai-auto-release-section.tsx');
  assert.match(auto, /if \(current === true && exerciseAiAutoAccessEnabled\(\)\) \{/);
  assert.ok(auto.indexOf('await exerciseAiAutoAccessPackageState(client, companyId)') < auto.indexOf("client.rpc('issue_exercise_ai_auto_access'"));
});

test('SC-016f: matrix production × live flag × package — usable exactly when sold AND paid', async () => {
  const packages = {
    none: [], preselekcja: [{ code: 'package:PRESELEKCJA', available: 1, used: 0 }],
    weryfikacja: [{ code: 'package:WERYFIKACJA', available: 1, used: 0 }], ac: [{ code: 'package:ASSESSMENT_CENTER', available: 1, used: 0 }],
    used_up: [{ code: 'package:ASSESSMENT_CENTER', available: 0, used: 1 }, { code: 'package:WERYFIKACJA', available: 0, used: 1 }],
  };
  const names = Object.keys(ALL_FEATURE_FLAGS_ON);
  for (let mask = 0; mask < 1 << names.length; mask++) {
    const env = { ...PRODUCTION };
    names.forEach((n, i) => { if (mask & (1 << i)) env[n] = 'true'; });
    const flagOn = env.SC19_LIVE_EXTENDED_PACKAGES_ENABLED === 'true';
    const sellsExtended = sc19StripeGate(env, 'https://skillcheck.pl').ok && liveExtendedPackagesEnabled(env);
    assert.equal(sellsExtended, flagOn, `sold live, mask ${mask}`);
    assert.equal(livePaidPackagesOnSale(env), flagOn);
    for (const feature of ['assessment_center', 'competency_test']) {
      const mode = paidPackageScreensMode(feature, env);
      assert.equal(mode, flagOn ? 'live' : null, `${feature}, mask ${mask}`);
      for (const [name, rows] of Object.entries(packages)) {
        const state = feature === 'assessment_center' ? acPackageState(rows) : competencyPackageState(rows);
        const paid = feature === 'assessment_center' ? name === 'ac' : name === 'ac' || name === 'weryfikacja';
        assert.equal(paidPackageScreenAllowed(mode, state), flagOn && paid, `${feature} × ${name}, mask ${mask}`);
      }
      // Unknown package state on production fails closed.
      assert.equal(paidPackageScreenAllowed(mode, 'unknown'), false);
    }
    // The env helpers used by the screens agree with the mode.
    assert.equal(await withEnv(env, () => assessmentCenterPreviewEnabled()), flagOn);
    assert.equal(competencyReportEnabled(env), flagOn);
    // Candidate page: environment only (company unknown before the token exchange) + the broker switch.
    const page = await withEnv(env, () => candidateTestPage(new Request('https://skillcheck.pl/zadanie-kompetencyjne')));
    assert.equal(page.status, flagOn && env.COMPETENCY_BROKER_ENABLED === 'true' ? 200 : 404, `candidate page, mask ${mask}`);
  }
  // A live key is still refused on Preview.
  const preview = sc19StripeGate({ ...PREVIEW, VERCEL_GIT_COMMIT_REF: 'integration', STRIPE_SECRET_KEY: PRODUCTION.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: PRODUCTION.STRIPE_WEBHOOK_SECRET, NEXT_PUBLIC_SUPABASE_URL: 'https://orbyscrupgnupifzlqxp.supabase.co' });
  assert.deepEqual([preview.ok, preview.reason], [false, 'stripe_mode']);
});

test('SC-016f: preview/dev unchanged; other environments never open on the live flag', () => {
  for (const feature of ['assessment_center', 'competency_test']) {
    const flag = feature === 'assessment_center' ? 'AC_PAIRED_SHEETS_PREVIEW' : 'COMPETENCY_CANDIDATE_PREVIEW';
    assert.equal(paidPackageScreensMode(feature, { VERCEL_ENV: 'preview', [flag]: 'true' }), 'preview');
    assert.equal(paidPackageScreensMode(feature, { NODE_ENV: 'development', [flag]: 'true' }), 'preview');
    assert.equal(paidPackageScreensMode(feature, { VERCEL_ENV: 'preview' }), null);
    // The live flag opens only a real production deployment, never Preview, dev or an unknown environment.
    for (const env of [{ VERCEL_ENV: 'preview' }, { NODE_ENV: 'development' }, {}, { VERCEL_ENV: 'Production' }, { NODE_ENV: 'production' }]) {
      assert.equal(paidPackageScreensEnabled(feature, { ...env, SC19_LIVE_EXTENDED_PACKAGES_ENABLED: 'true' }), false, JSON.stringify(env));
    }
    for (const value of ['1', 'TRUE', 'yes', ' true', '']) {
      assert.equal(paidPackageScreensEnabled(feature, { VERCEL_ENV: 'production', SC19_LIVE_EXTENDED_PACKAGES_ENABLED: value }), false, value);
    }
    // Preview: the app never pre-checks the package (the database decides, as before).
    assert.equal(paidPackageScreenAllowed('preview', null), true);
    assert.equal(paidPackageScreenAllowed(null, 'active'), false);
  }
});

test('SC-016f: the package is read only in live mode, after access; refusals are polite Polish text', async () => {
  let reads = 0;
  const load = state => async () => { reads++; return state; };
  assert.deepEqual(await resolvePaidPackageScreen(null, load('active')), { allowed: false, state: null });
  assert.deepEqual(await resolvePaidPackageScreen('preview', load('missing')), { allowed: true, state: null });
  assert.equal(reads, 0, 'no package read outside live mode');
  assert.deepEqual(await resolvePaidPackageScreen('live', load('active')), { allowed: true, state: 'active' });
  assert.deepEqual(await resolvePaidPackageScreen('live', load('missing')), { allowed: false, state: 'missing' });
  assert.deepEqual(await resolvePaidPackageScreen('live', async () => { throw new Error('rpc down'); }), { allowed: false, state: 'unknown' });
  assert.equal(paidPackageRefusal('missing', AC_PACKAGE_MISSING_TEXT), AC_PACKAGE_MISSING_TEXT);
  assert.equal(paidPackageRefusal('missing', COMPETENCY_PACKAGE_MISSING_TEXT), COMPETENCY_PACKAGE_MISSING_TEXT);
  assert.equal(paidPackageRefusal('unknown', AC_PACKAGE_MISSING_TEXT), PAID_PACKAGE_CHECK_FAILED_TEXT);
  assert.match(PAID_PACKAGE_CHECK_FAILED_TEXT, /^Nie udało się teraz sprawdzić pakietu firmy\./);
});

test('SC-016f: public comparison copy follows the live flag; Stripe product description is still a known gap', () => {
  // Public offer section: „nie można jeszcze kupić” only while live sales are off.
  const comparison = src('app/components/marketing/package-comparison.tsx');
  assert.match(comparison, /Nie można ich jeszcze kupić/);
  assert.match(comparison, /extendedOnSale \? "Cena zatwierdzona · do kupienia w panelu firmy" : "Cena zatwierdzona · w przygotowaniu — nie można jeszcze kupić"/);
  assert.match(src('app/components/marketing/home-page.tsx'), /extendedOnSale=\{livePaidPackagesOnSale\(\)\}/);
  // KNOWN ISSUE (not in SC-016f: billing core goes to production only through a promotion): the one-off
  // Stripe setup still labels both products „wkrótce” in live mode regardless of the flag.
  const ops = src('lib/billing-stripe-ops.ts');
  assert.match(ops, /code === 'PRESELEKCJA' \|\| !live \? \(STRIPE_CATALOG\[code\]\.available \? 'available' : 'wkrotce'\) : 'wkrotce'/);
  assert.doesNotMatch(ops, /SC19_LIVE_EXTENDED_PACKAGES_ENABLED/);
});
