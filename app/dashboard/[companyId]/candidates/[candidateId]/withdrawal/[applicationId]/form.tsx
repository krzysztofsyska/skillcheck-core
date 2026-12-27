'use client';
import { useActionState, useRef, useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { WITHDRAWAL_CONFIRMATION, withdrawalMessages, type WithdrawalState } from '../../../../../../../lib/application-withdrawal';
import { recordWithdrawal, type WithdrawalRoute } from './actions';

export function WithdrawalForm({ route }: { route: WithdrawalRoute }) {
  // Jeden klucz na jeden zamiar: ponowienie po błędzie albo utraconej odpowiedzi wysyła ten sam.
  const requestKey = useRef<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [state, action, pending] = useActionState(async (previous: WithdrawalState, form: FormData): Promise<WithdrawalState> => {
    requestKey.current ??= crypto.randomUUID();
    form.set('request_key', requestKey.current);
    try { return await recordWithdrawal(route, previous, form); }
    catch (error) { unstable_rethrow(error); return { error: withdrawalMessages.unknown }; }
  }, {});
  if (state.saved) return <p role="status">{state.message}</p>;
  return <form action={action} onReset={event => event.preventDefault()}>
    {state.error && <p role="alert">{state.error}</p>}
    <label><input type="checkbox" name="confirmation" value={WITHDRAWAL_CONFIRMATION} required checked={confirmed}
      onChange={event => setConfirmed(event.target.checked)}/>Potwierdzam, że kandydat wycofał się z tej rekrutacji, i rozumiem, że nie można tego cofnąć.</label>
    <button type="submit" disabled={pending || !confirmed}>{pending ? 'Zapisywanie…' : 'Zapisz wycofanie'}</button>
  </form>;
}
