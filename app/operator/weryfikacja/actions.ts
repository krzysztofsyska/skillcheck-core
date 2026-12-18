'use server';

import { redirect } from 'next/navigation';
import { operatorCanEnroll, operatorTotpChoices, operatorTotpCode, operatorTotpFactor, operatorTotpRecovery } from '../../../lib/operator-mfa';
import { operatorMfaAccess } from './access';

export type Enrolment = { id: string; qr: string } | { message: string } | null;
export type Verification = { message: string } | null;

const unavailable = { message: 'Nie udało się odczytać aplikacji uwierzytelniającej. Odśwież stronę i spróbuj ponownie.' };

export async function startEnrolment(): Promise<Enrolment> {
  const { client, state } = await operatorMfaAccess();
  if (state !== 'enroll') return unavailable;
  const factors = await client.auth.mfa.listFactors();
  if (factors.error || !Array.isArray(factors.data?.all)) return unavailable;
  if (!operatorCanEnroll(factors.data.all)) return { message: operatorTotpRecovery };
  const { data, error } = await client.auth.mfa.enroll({
    factorType: 'totp', issuer: 'SkillCheck Core',
  });
  // Only the signed-in operator receives this QR. No URL, storage, analytics or logs.
  const prefix = 'data:image/svg+xml;utf-8,';
  if (error || !data?.totp?.qr_code.startsWith(prefix)) return unavailable;
  const svg = data.totp.qr_code.slice(prefix.length);
  return { id: data.id, qr: 'data:image/svg+xml,' + encodeURIComponent(svg) };
}

export async function verifyCode(_previous: Verification, form: FormData): Promise<Verification> {
  const { client, state } = await operatorMfaAccess();
  if (state === 'verified') redirect('/operator/sales');
  if (state !== 'enroll' && state !== 'challenge') return unavailable;
  const code = operatorTotpCode(form.get('code'));
  if (!code) return { message: 'Wpisz sześć cyfr z aplikacji uwierzytelniającej.' };
  const { data, error } = await client.auth.mfa.listFactors();
  if (error || !Array.isArray(data?.all)) return unavailable;
  if ((state === 'challenge' && operatorTotpChoices(data.all).length === 0)
    || (state === 'enroll' && !operatorCanEnroll(data.all))) return { message: operatorTotpRecovery };
  const requested = form.getAll('factor');
  const factorId = requested.length === 1 ? operatorTotpFactor(state, data.all, requested[0]) : null;
  if (!factorId) return { message: 'Wybrana aplikacja nie jest dostępna. Odśwież stronę i wybierz ją ponownie.' };
  const result = await client.auth.mfa.challengeAndVerify({ factorId, code });
  if (result.error || !result.data) return { message: 'Nie udało się potwierdzić kodu. Spróbuj z nowym kodem z aplikacji.' };
  // The provider updates the session cookie here. The next request verifies role and AAL again.
  redirect('/operator/sales');
}
