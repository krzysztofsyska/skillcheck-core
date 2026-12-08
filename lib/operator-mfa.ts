/** Decision shared by the Core operator's page and server actions.
 * Provider errors and unknown assurance levels never count as a second factor.
 * This module does not activate the operator gate or grant access to data.
 */
export type OperatorMfaState = 'not-operator' | 'unavailable' | 'enroll' | 'challenge' | 'verified';

type Check<T> = Promise<{ data: T | null; error: unknown }>;
type Assurance = { currentLevel: unknown; nextLevel: unknown };

export async function operatorMfaState(
  checkRole: () => Check<boolean>,
  readAssurance: () => Check<Assurance>,
): Promise<OperatorMfaState> {
  try {
    const role = await checkRole();
    if (role.error || typeof role.data !== 'boolean') return 'unavailable';
    if (!role.data) return 'not-operator';
    const assurance = await readAssurance();
    if (assurance.error || !assurance.data) return 'unavailable';
    const { currentLevel, nextLevel } = assurance.data;
    if (currentLevel === 'aal2' && nextLevel === 'aal2') return 'verified';
    if (currentLevel === 'aal1' && nextLevel === 'aal2') return 'challenge';
    if (currentLevel === 'aal1' && nextLevel === 'aal1') return 'enroll';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** The partial implementation cannot activate on Vercel Production. */
export function operatorMfaPreviewEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.OPERATOR_MFA_PREVIEW === 'true'
    && (env.VERCEL_ENV === 'preview' || (!env.VERCEL_ENV && env.NODE_ENV === 'development'));
}

export function operatorTotpCode(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9]{6}$/.test(value.trim()) ? value.trim() : null;
}

type OperatorFactor = { id: string; factor_type: string; status: string };
export function operatorTotpFactor(state: OperatorMfaState, factors: readonly OperatorFactor[], requested: unknown) {
  if (state === 'challenge') return factors.find(f => f.factor_type === 'totp' && f.status === 'verified')?.id ?? null;
  if (state !== 'enroll' || typeof requested !== 'string') return null;
  return factors.find(f => f.id === requested && f.factor_type === 'totp' && f.status === 'unverified')?.id ?? null;
}
