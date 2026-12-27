"use client";
import { useActionState, useState, type ReactNode } from "react";
import { SubmitButton } from "../../../components/submit-button";
import { saveBrandDraft } from "./actions";

/** Formularz szkicu marki. `notice` to komunikat z adresu strony; po odmowie znika, żeby obok błędu nie zostało
 * „Szkic zapisany”, a komunikat późniejszej akcji (np. publikacji) znów się pokazuje.
 * `before` to część strony między komunikatem a formularzem. */
export function BrandDraftForm({ companyId, notice, before, children }: {
  companyId: string; notice: ReactNode; before: ReactNode; children: ReactNode;
}) {
  const [state, action] = useActionState(saveBrandDraft, {});
  // Komunikat, który był na stronie, gdy przyszedł wynik zapisu.
  const [seen, setSeen] = useState({ state, notice });
  if (seen.state !== state) setSeen({ state, notice });
  // React 19 resetuje formularz po każdej akcji, także odmownej, i wracałby ostatni zapisany szkic. Po udanym
  // zapisie akcja przekierowuje, a strona montuje formularz od nowa z zapisaną treścią (SC-020b).
  return <>
    {!(state.error && seen.notice === notice) && notice}
    {before}
    <form action={action} onReset={event => event.preventDefault()}>
      <input type="hidden" name="companyId" value={companyId} />
      {children}
      {state.error && <p className="notice" role="alert">{state.error}</p>}
      <div className="actions"><SubmitButton>Zapisz szkic</SubmitButton></div>
    </form>
  </>;
}
