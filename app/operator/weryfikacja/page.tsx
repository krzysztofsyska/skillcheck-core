import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { operatorMfaAccess } from './access';
import { OperatorMfaForm } from './form';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Weryfikacja operatora | SkillCheck',
  robots: { index: false, follow: false },
};

export default async function OperatorMfaPage() {
  const { state } = await operatorMfaAccess();
  if (state === 'verified') redirect('/operator/sales');
  return <main>
    <h1>Weryfikacja dwuetapowa</h1>
    {state === 'challenge' && <p>Wpisz aktualny kod z aplikacji uwierzytelniającej, aby otworzyć panel operatora.</p>}
    {state === 'enroll' && <p>Połącz aplikację uwierzytelniającą z kontem, aby chronić panel operatora.</p>}
    {(state === 'enroll' || state === 'challenge')
      ? <OperatorMfaForm enrol={state === 'enroll'} />
      : <p role="alert">Nie udało się sprawdzić weryfikacji. Odśwież stronę i spróbuj ponownie.</p>}
  </main>;
}
