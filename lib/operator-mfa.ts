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

type OperatorFactor = { id: string; factor_type: string; status: string; friendly_name?: string };
export type OperatorTotpChoice = { id: string; label: string };
export const operatorTotpRecovery = 'Nie możesz użyć zarejestrowanej aplikacji? Skontaktuj się z administratorem SkillCheck, aby odzyskać dostęp. Nie wysyłaj kodów ani klucza konfiguracji.';

export function operatorTotpChoices(factors: readonly OperatorFactor[]): OperatorTotpChoice[] {
  return factors
    .filter(f => f.factor_type === 'totp' && f.status === 'verified' && typeof f.id === 'string' && f.id.length > 0)
    .map((factor, index) => {
      const name = typeof factor.friendly_name === 'string' ? factor.friendly_name.trim().slice(0, 60) : '';
      return { id: factor.id, label: name ? `Aplikacja ${index + 1}: ${name}` : `Aplikacja ${index + 1}` };
    });
}

export function operatorCanEnroll(factors: readonly OperatorFactor[]): boolean {
  // A verified factor (even another supported provider type) or an unknown
  // status means this panel must not let first-factor access start a new setup.
  return factors.every(f => f.status === 'unverified');
}

export function operatorTotpFactor(state: OperatorMfaState, factors: readonly OperatorFactor[], requested: unknown) {
  if (typeof requested !== 'string' || !requested) return null;
  if (state === 'challenge') return operatorTotpChoices(factors).find(f => f.id === requested)?.id ?? null;
  if (state !== 'enroll' || !operatorCanEnroll(factors)) return null;
  return factors.find(f => f.id === requested && f.factor_type === 'totp' && f.status === 'unverified')?.id ?? null;
}
