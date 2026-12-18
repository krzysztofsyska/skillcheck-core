import { paidPackageScreensEnabled, paidPackageScreensMode, type PaidPackageEnv } from './paid-package-screens.ts';

/**
 * Assessment Center screens: Preview/dev with AC_PAIRED_SHEETS_PREVIEW (as before), or production
 * with live sales of the extended packages on (SC-016f). In the production ('live') mode every
 * screen also checks the company's paid ASSESSMENT CENTER package after its access check.
 */
export function assessmentCenterPreviewEnabled(env: PaidPackageEnv = process.env) {
  return paidPackageScreensEnabled('assessment_center', env);
}

export function assessmentCenterScreensMode(env: PaidPackageEnv = process.env) {
  return paidPackageScreensMode('assessment_center', env);
}
