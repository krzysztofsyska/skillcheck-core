"use client";
import { useActionState, useState, type ReactNode } from "react";
import { unstable_rethrow } from "next/navigation";
import { SubmitButton } from "../../../components/submit-button";
import type { EditorState } from "../../../../lib/write-result";
import { saveBrandDraft } from "./actions";
import { messages } from "./messages";

// Bez odpowiedzi serwera wynik też jest nieznany, a wyjątek zastąpiłby wpisane dane ekranem błędu (SC-020g, #1045).
async function save(state: EditorState, form: FormData): Promise<EditorState> {
  try { return await saveBrandDraft(state, form); }
  catch (error) { unstable_rethrow(error); return { error: messages.draft_unknown, unknown: true }; }
}

/** Formularz szkicu marki. `notice` to komunikat z adresu strony; po odmowie znika, żeby obok błędu nie zostało
 * „Szkic zapisany”, a komunikat późniejszej akcji (np. publikacji) znów się pokazuje.
 * `before` to część strony między komunikatem a formularzem. */
export function BrandDraftForm({ companyId, notice, before, children }: {
  companyId: string; notice: ReactNode; before: ReactNode; children: ReactNode;
}) {
  const [state, action] = useActionState(save, {});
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
