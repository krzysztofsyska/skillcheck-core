// R3/R7 SC-016f (issue #669): one environment rule for the screens of the paid packages
// WERYFIKACJA (competency test) and ASSESSMENT CENTER.
//
// Before SC-016f every such screen was Preview/dev-only, while live sales need production
// (audit SC-016e, docs/checks/sc016e-live-package-gates-2026-12-18.md). Now:
//  - 'preview': Preview/dev with the existing feature flag — exactly the old condition, no
//    package pre-check in the app (the database still refuses with PT402);
//  - 'live': a production deployment with live sales of the extended packages switched on by
//    the owner (SC19_LIVE_EXTENDED_PACKAGES_ENABLED==='true', default off). Every screen then
//    also needs the company's paid package, read AFTER the company access check; the database
//    stays the final gate (PT402).
//  - null: closed. With the live flag off, production behaves exactly as before SC-016f.
//
// This module grants nothing: it only decides whether a screen may be shown.

export type PaidPackageEnv = Readonly<Record<string, string | undefined>>;
export type PaidPackageFeature = 'assessment_center' | 'competency_test';
export type PaidPackageScreensMode = 'preview' | 'live' | null;
export type PaidPackageState = 'active' | 'missing' | 'unknown';

/** The pre-existing Preview feature flag of each screen group (unchanged meaning). */
const PREVIEW_FLAG: Record<PaidPackageFeature, string> = {
  assessment_center: 'AC_PAIRED_SHEETS_PREVIEW',
  competency_test: 'COMPETENCY_CANDIDATE_PREVIEW',
};

/** Live sales of WERYFIKACJA / ASSESSMENT CENTER on the production deployment (same flag as lib/sc19-stripe-packages.ts). */
export function livePaidPackagesOnSale(env: PaidPackageEnv = process.env): boolean {
  return env.VERCEL_ENV === 'production' && env.SC19_LIVE_EXTENDED_PACKAGES_ENABLED === 'true';
}

export function paidPackageScreensMode(feature: PaidPackageFeature, env: PaidPackageEnv = process.env): PaidPackageScreensMode {
  if (env[PREVIEW_FLAG[feature]] === 'true' && (env.VERCEL_ENV === 'preview' || env.NODE_ENV === 'development')) return 'preview';
  if (livePaidPackagesOnSale(env)) return 'live';
  return null;
}

export function paidPackageScreensEnabled(feature: PaidPackageFeature, env: PaidPackageEnv = process.env): boolean {
  return paidPackageScreensMode(feature, env) !== null;
}

/**
 * Whether a screen may be used. Preview keeps the old behaviour; 'live' needs a confirmed
 * package ('unknown' = the read failed: fail closed on production).
 */
export function paidPackageScreenAllowed(mode: PaidPackageScreensMode, state: PaidPackageState | null): boolean {
  return mode === 'preview' || (mode === 'live' && state === 'active');
}

export const PAID_PACKAGE_CHECK_FAILED_TEXT = 'Nie udało się teraz sprawdzić pakietu firmy. Odśwież stronę za chwilę.';

/** Polite Polish refusal for a 'live' screen without a confirmed package. */
export function paidPackageRefusal(state: PaidPackageState | null, missingText: string): string {
  return state === 'unknown' || state === null ? PAID_PACKAGE_CHECK_FAILED_TEXT : missingText;
}

/**
 * Resolves a screen for one company. Call it only AFTER the company access check of the screen
 * (tenant isolation first); the package is read only in 'live' mode.
 */
export async function resolvePaidPackageScreen(
  mode: PaidPackageScreensMode, loadState: () => Promise<PaidPackageState>,
): Promise<{ allowed: boolean; state: PaidPackageState | null }> {
  if (mode !== 'live') return { allowed: mode === 'preview', state: null };
  let state: PaidPackageState;
  try { state = await loadState(); } catch { state = 'unknown'; }
  return { allowed: paidPackageScreenAllowed(mode, state), state };
}
