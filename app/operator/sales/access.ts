import 'server-only';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '../../../lib/supabase/server';
import { operatorMfaPreviewEnabled, operatorMfaState } from '../../../lib/operator-mfa';

export async function activeOperator() {
  const client = await createClient();
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) redirect('/login');
  const role = await client.rpc('platform_operator_status');
  if (role.error) throw new Error('Nie udało się sprawdzić dostępu.');
  if (role.data !== true) notFound();
  return { client, role };
}

export async function operatorAssurance({ client, role }: Awaited<ReturnType<typeof activeOperator>>) {
  return operatorMfaState(async () => role, async () => {
    const { data: { session }, error } = await client.auth.getSession();
    if (error || !session?.access_token) return { data: null, error };
    // Supplying the current token makes the SDK check assurance against the
    // provider's current user/factors, rather than the cached session user.
    const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel(session.access_token);
    return { data: assurance.data, error: assurance.error };
  });
}

// Call from each protected server entry point, including actions; page render alone is not a guard.
export async function salesOperator() {
  const access = await activeOperator();
  if (operatorMfaPreviewEnabled()) {
    const assurance = await operatorAssurance(access);
    if (assurance === 'enroll' || assurance === 'challenge') redirect('/operator/weryfikacja');
    if (assurance !== 'verified') throw new Error('Nie udało się sprawdzić weryfikacji dwuetapowej.');
  }
  return access.client;
}

export function checkSalesError(error: { message: string } | null) {
  if (error?.message === 'sales_lead_forbidden') notFound();
  if (error) throw new Error('Nie udało się odczytać procesu sprzedaży.');
}
