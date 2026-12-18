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
// When the follow-up fix (SC-016f, proposal) lands, the assertions marked GAP must be updated on
// purpose: they are expected to fail then.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assessmentCenterPreviewEnabled } from '../lib/assessment-center-preview.ts';
import { competencyReportEnabled, competencyPackageState } from '../lib/candidate-report-competency.ts';
import { exerciseAiAutoAccessEnabled } from '../lib/exercise-ai-auto-access.ts';
import { acPackageState } from '../lib/assessment-center-package.ts';
import { sc19StripeGate } from '../lib/sc19-stripe-config.ts';
import { stripeLiveApproved } from '../lib/sc19-stripe-invoices.ts';
import { STRIPE_PACKAGE_OFFERS, liveExtendedPackagesEnabled, stripeLivePackageExtension, stripePackageExtension, stripeStoreExtension } from '../lib/sc19-stripe-packages.ts';
import { GET as candidateTestPage } from '../app/zadanie-kompetencyjne/route.ts';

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

test('SC-016e GAP: on production every Assessment Center screen is closed, whatever the flags or the package', async () => {
  for (const flags of [{}, ALL_FEATURE_FLAGS_ON]) {
    await withEnv({ ...PRODUCTION, ...flags }, () => assert.equal(assessmentCenterPreviewEnabled(), false));
  }
  // Same flags on Preview: open (this is where SC-016d walked the whole session).
  await withEnv({ ...PREVIEW, AC_PAIRED_SHEETS_PREVIEW: 'true' }, () => assert.equal(assessmentCenterPreviewEnabled(), true));
  // Every AC entry point consults only this environment helper, before any package check.
  const ac = R + 'assessment-center/';
  assert.match(src(ac + 'page.tsx'), /if \(!assessmentCenterPreviewEnabled\(\)\) notFound\(\);/);
  assert.match(src(ac + 'actions.ts'), /if \(!assessmentCenterPreviewEnabled\(\)\) return \{ error: 'Sesje Assessment Center są niedostępne\.' \};/);
  assert.match(src(ac + 'export/route.ts'), /\{ enabled: assessmentCenterPreviewEnabled\(\) \}/);
  assert.match(src(R + 'page.tsx'), /canEdit&&assessmentCenterPreviewEnabled\(\)&&<p><Link href=\{`\/dashboard\/\$\{companyId\}\/recruitments\/\$\{recruitmentId\}\/assessment-center`\}>/);
  assert.match(src(R + 'paired-assessor-sheets.tsx'), /if \(!assessmentCenterPreviewEnabled\(\) \|\| definition\.kind !== 'assessment_center'\) return null;/);
  const pair = src(R + 'paired-assessor-actions.ts');
  assert.equal((pair.match(/if \(!assessmentCenterPreviewEnabled\(\)\) return \{ error: 'Arkusze są niedostępne\.' \};/g) ?? []).length, 2);
  // The helper has no package or live-sales input at all.
  assert.doesNotMatch(src('lib/assessment-center-preview.ts'), /SC19_|package|entitlement/i);
});

test('SC-016e GAP: on production the competency test (WERYFIKACJA layer) cannot be issued, opened or reported', async () => {
  for (const flags of [{}, ALL_FEATURE_FLAGS_ON]) {
    const env = { ...PRODUCTION, ...flags };
    assert.equal(competencyReportEnabled(env), false, 'competency section of the candidate report');
    assert.equal(exerciseAiAutoAccessEnabled(env), false, 'automatic access for the shortlist');
    const page = await withEnv(env, () => candidateTestPage(new Request('https://skillcheck.pl/zadanie-kompetencyjne')));
    assert.equal(page.status, 404, 'candidate test page');
    assert.equal(await page.text(), 'Zadanie niedostępne.');
  }
  // On Preview with the flags: open.
  const preview = { ...PREVIEW, COMPETENCY_CANDIDATE_PREVIEW: 'true', COMPETENCY_BROKER_ENABLED: 'true', EXERCISE_AI_ENABLED: 'true' };
  assert.equal(competencyReportEnabled(preview), true);
  assert.equal(exerciseAiAutoAccessEnabled(preview), true);
  assert.equal((await withEnv(preview, () => candidateTestPage(new Request('https://x.vercel.app/zadanie-kompetencyjne')))).status, 200);
  // Manual issue by the recruiter and the staff view: the same Preview-only inline condition.
  assert.match(src(R + 'competency-actions.ts'),
    /function enabled\(\)\{return process\.env\.COMPETENCY_CANDIDATE_PREVIEW==='true'&&\s*\(process\.env\.VERCEL_ENV==='preview'\|\|process\.env\.NODE_ENV==='development'\);\}/);
  assert.match(src(R + 'competency-actions.ts'), /if\(!enabled\(\)\)return null;/);
  assert.match(src(R + 'applications/[applicationId]/exercises/page.tsx'),
    /const staffPreview = canEdit && process\.env\.COMPETENCY_CANDIDATE_PREVIEW === 'true' &&\s*\(process\.env\.VERCEL_ENV === 'preview' \|\| process\.env\.NODE_ENV === 'development'\);/);
  // The only two callers of the issuing RPCs are behind those conditions.
  assert.match(src(R + 'exercise-ai-auto-release-section.tsx'), /if \(current === true && exerciseAiAutoAccessEnabled\(\)\) \{/);
});

test('SC-016e: the two conditions exclude each other — live sale needs production, the screens need Preview', async () => {
  // Every combination of the relevant switches on a production deployment.
  const names = Object.keys(ALL_FEATURE_FLAGS_ON);
  for (let mask = 0; mask < 1 << names.length; mask++) {
    const env = { ...PRODUCTION };
    names.forEach((n, i) => { if (mask & (1 << i)) env[n] = 'true'; });
    const sellsExtended = sc19StripeGate(env, 'https://skillcheck.pl').ok && liveExtendedPackagesEnabled(env);
    const acUsable = await withEnv(env, () => assessmentCenterPreviewEnabled());
    const testUsable = competencyReportEnabled(env) || exerciseAiAutoAccessEnabled(env);
    assert.equal(acUsable, false, `AC usable, mask ${mask}`);
    assert.equal(testUsable, false, `competency test usable, mask ${mask}`);
    if (sellsExtended) assert.ok(!acUsable && !testUsable, 'paid but unusable');
  }
  // And a live key is refused on Preview, so the reverse (usable but sold live) cannot happen either.
  const preview = sc19StripeGate({ ...PREVIEW, VERCEL_GIT_COMMIT_REF: 'integration', STRIPE_SECRET_KEY: PRODUCTION.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: PRODUCTION.STRIPE_WEBHOOK_SECRET, NEXT_PUBLIC_SUPABASE_URL: 'https://orbyscrupgnupifzlqxp.supabase.co' });
  assert.deepEqual([preview.ok, preview.reason], [false, 'stripe_mode']);
});

test('SC-016e: other copy does not follow the live flag (observations, not the main gap)', () => {
  // Public offer section: always „w przygotowaniu — nie można jeszcze kupić”, no reference to the live flag.
  const comparison = src('app/components/marketing/package-comparison.tsx');
  assert.match(comparison, /Nie można ich jeszcze kupić/);
  assert.doesNotMatch(comparison, /SC19_LIVE_EXTENDED_PACKAGES_ENABLED/);
  // One-off Stripe setup: in live mode it labels both products „wkrótce” regardless of the flag; the
  // checkout reuses that Price (lookup key), so a product created this way keeps that description.
  const ops = src('lib/billing-stripe-ops.ts');
  assert.match(ops, /code === 'PRESELEKCJA' \|\| !live \? \(STRIPE_CATALOG\[code\]\.available \? 'available' : 'wkrotce'\) : 'wkrotce'/);
  assert.doesNotMatch(ops, /SC19_LIVE_EXTENDED_PACKAGES_ENABLED/);
});
