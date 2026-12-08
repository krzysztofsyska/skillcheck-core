'use client';

import { useActionState } from 'react';
import { startEnrolment, verifyCode } from './actions';

export function OperatorMfaForm({ enrol }: { enrol: boolean }) {
  const [setup, begin, generating] = useActionState(startEnrolment, null);
  const [verification, verify, checking] = useActionState(verifyCode, null);
  const factor = setup && 'id' in setup ? setup : null;
  return <>
    {enrol && !factor && <form action={begin}>
      <button disabled={generating}>Pokaż kod QR</button>
      {setup && 'message' in setup && <p role="alert">{setup.message}</p>}
    </form>}
    {factor && <>
      <p>Zeskanuj kod w swojej aplikacji uwierzytelniającej. Nie udostępniaj go.</p>
      {/* The QR is supplied as a local data image by the identity provider. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={factor.qr} width={220} height={220} alt="Kod QR do konfiguracji aplikacji uwierzytelniającej" />
    </>}
    {(!enrol || factor) && <form action={verify}>
      {factor && <input type="hidden" name="factor" value={factor.id} />}
      <label>Kod z aplikacji <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
      <button disabled={checking}>Potwierdź kod</button>
      {verification && <p role="alert">{verification.message}</p>}
    </form>}
  </>;
}
