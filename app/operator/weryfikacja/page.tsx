import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { operatorTotpChoices, operatorTotpRecovery } from '../../../lib/operator-mfa';
import { operatorMfaAccess } from './access';
import { OperatorMfaForm } from './form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Weryfikacja operatora | SkillCheck',
  robots: { index: false, follow: false },
};

export default async function OperatorMfaPage() {
  const { client, state } = await operatorMfaAccess();
  if (state === 'verified') redirect('/operator/sales');

  const factors = state === 'challenge' ? await client.auth.mfa.listFactors() : null;
  const choices = factors && !factors.error && Array.isArray(factors.data?.all)
    ? operatorTotpChoices(factors.data.all) : null;

  return <main>
    <h1>Weryfikacja dwuetapowa</h1>
    {state === 'enroll' ? <>
      <p>Połącz aplikację uwierzytelniającą z kontem, aby chronić panel operatora.</p>
      <OperatorMfaForm enrol />
    </> : state === 'challenge' && choices ? choices.length > 0 ? <>
      <p>Wpisz aktualny kod z aplikacji uwierzytelniającej, aby otworzyć panel operatora.</p>
      <OperatorMfaForm enrol={false} choices={choices} />
      <p>{operatorTotpRecovery}</p>
    </> : <>
      <p role="alert">Na tym koncie nie ma aktywnej aplikacji uwierzytelniającej obsługiwanej przez panel.</p>
      <p>{operatorTotpRecovery}</p>
    </> : <p role="alert">Nie udało się sprawdzić weryfikacji. Odśwież stronę i spróbuj ponownie.</p>}
  </main>;
}
