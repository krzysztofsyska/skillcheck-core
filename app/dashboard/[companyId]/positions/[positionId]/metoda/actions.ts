"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { accessForSave, accessReadFailed } from "../../../../../../lib/action-access";
import { companyAccess } from "../../../../../../lib/company-access";
import { methodProfileError, methodProfileProblems, parseMethodProfileForm } from "../../../../../../lib/method-profile";
import { retryRefused, writeRejected } from "../../../../../../lib/write-result";
import type { Json } from "../../../../../../lib/supabase/database.types";

// `unknown`: czego nie wiemy po wcześniejszej próbie — czy zapisała szkic, czy zatwierdziła profil, czy obu tych rzeczy.
type Unknown = "draft" | "approval" | "both";
export type MethodFormState = { error?: string; saved?: boolean; revision?: number; unknown?: Unknown };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// SC-014y (#960): odmowa to tylko kod z bazy (klasy writeRejected albo PT4xx, czyli PT409 konflikt szkicu).
// Każdy inny błąd, także bez kodu, to wynik nieznany: zapis mógł przejść, a odpowiedź do nas nie dotarła.
const refused = (error: { code?: string | null } | null) => !!error && (writeRejected(error) || /^PT4\d\d$/.test(error.code ?? ""));
const unknownDraft = "Nie wiemy, czy szkic został zapisany. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.";
// Szkic jest już zapisany (jego numer przyszedł z bazy); tu nie wiemy tylko o zatwierdzeniu.
const unknownApproval = "Szkic został zapisany, ale nie wiemy, czy profil został zatwierdzony. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.";
// SC-014ab (#988): stan niesie `unknown` i numer szkicu przez każdy kolejny nieudany wynik, aż do potwierdzonego zapisu.
const unknownTexts: Record<Unknown, string> = {
  draft: unknownDraft, approval: unknownApproval,
  both: "Nie wiemy, czy szkic został zapisany ani czy wcześniejsza próba zatwierdziła profil. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.",
};
const earlier: Record<Unknown, string> = {
  draft: "Wcześniejsza próba mogła zapisać szkic. Skopiuj odpowiedzi, odśwież stronę i sprawdź zapisany szkic.",
  approval: "Wcześniejsza próba zapisała szkic i mogła też zatwierdzić profil. Skopiuj odpowiedzi, odśwież stronę i sprawdź obowiązującą wersję.",
  both: "Wcześniejsze próby mogły zapisać szkic i zatwierdzić profil. Skopiuj odpowiedzi, odśwież stronę i sprawdź szkic oraz obowiązującą wersję.",
};
const conflictAgain = "Profil metody zmienił się po wczytaniu tego formularza: przez Twoją wcześniejszą próbę albo w innym oknie.";
const approvalRefusedAgain = "Nowy szkic został zapisany, ale ta próba zatwierdzenia została odrzucona.";
// Przy ponowieniu konflikt mogła wywołać własna próba, a ogólne „nie udało się zapisać” brzmiałoby jak pewność.
function refusedAgain(error: Parameters<typeof methodProfileError>[0], general: string): string {
  const text = methodProfileError(error);
  if (text === methodProfileError({ code: "PT409" })) return conflictAgain;
  return text === methodProfileError(null) ? general : text;
}

// SC-METHOD / #275 — zapis szkicu profilu metody i jego zatwierdzenie.
// Zapis idzie wyłącznie przez funkcje bazy, które same sprawdzają członkostwo
// w firmie, rolę (właściciel lub rekruter), stanowisko i kompletność profilu.
// Nie dotyka public.positions, więc nie unieważnia analiz CV; nie zmienia też
// żadnej istniejącej definicji zadania ani rozpoczętej próby.
export async function saveMethodProfile(companyId: string, positionId: string, state: MethodFormState, form: FormData): Promise<MethodFormState> {
  const { unknown } = state;
  const keep: MethodFormState = unknown ? { unknown, ...(state.revision !== undefined && { revision: state.revision }) } : {};
  const fail = (text: string, again = text): MethodFormState => unknown ? { error: `${again} ${earlier[unknown]}`, ...keep } : { error: text };
  // SC-014z (#966): po wyniku nieznanym chwilowy błąd odczytu przed zapisem nie może mówić „nie zapisano”.
  const unread = (text: string): MethodFormState => unknown ? { error: unknownTexts[unknown], ...keep } : { error: text };
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return unread(accessReadFailed);
  const { client, canEdit } = access;
  if (!canEdit) return { error: "Masz dostęp tylko do odczytu.", ...keep };
  if (!uuid.test(positionId)) return unread("Nie rozpoznano stanowiska. Odśwież stronę.");
  const expected = Number(form.get("expectedRevision"));
  // Licznik zmian profilu metody tego stanowiska, który rekruter widział (rośnie też przy zatwierdzeniu).
  if (!Number.isInteger(expected) || expected < 0) return unread("Odśwież stronę, aby wczytać aktualny szkic.");
  let content;
  try { content = parseMethodProfileForm(form); }
  catch (error) { return fail(error instanceof Error ? error.message : "Sprawdź pola formularza."); }

  const approve = form.get("intent") === "approve";
  if (approve) {
    // Czytelna lista braków przed zapisem; baza i tak sprawdza to samo ponownie.
    const position = await client.from("positions").select("required_competencies").eq("company_id", companyId).eq("id", positionId).maybeSingle();
    if (position.error && position.error.code !== "22P02") return unread("Nie udało się wczytać stanowiska. Twoje odpowiedzi pozostały w formularzu.");
    if (position.error || !position.data) return fail("Nie udało się wczytać stanowiska. Twoje odpowiedzi pozostały w formularzu.");
    const problems = methodProfileProblems(content, position.data.required_competencies);
    if (problems.length) return fail(`Nie można jeszcze zatwierdzić. ${problems.slice(0, 5).join(" ")}`);
  }

  const saved = await client.rpc("method_profile_save_draft", {
    target_company: companyId, target_position: positionId, draft_content: content as unknown as Json, expected_revision: expected,
  });
  if (refused(saved.error)) return fail(methodProfileError(saved.error), refusedAgain(saved.error, retryRefused));
  // Szkic bez odpowiedzi nie rozstrzyga wcześniejszego zatwierdzenia: wtedy nie znamy obu wyników.
  const draftUnknown: Unknown = unknown && unknown !== "draft" ? "both" : "draft";
  if (saved.error || typeof saved.data !== "number") return { error: unknownTexts[draftUnknown], ...keep, unknown: draftUnknown };
  const path = `/dashboard/${companyId}/positions/${positionId}/metoda`;
  if (!approve) {
    revalidatePath(path);
    return { saved: true, revision: saved.data };
  }
  const approved = await client.rpc("method_profile_approve", {
    target_company: companyId, target_position: positionId, expected_revision: saved.data,
  });
  // Szkic jest już zapisany: formularz musi znać jego nowy numer, żeby kolejna próba nie skończyła się konfliktem.
  // Brak odpowiedzi albo pusty wynik to nie odmowa; szkic już zapisany, więc jego numer wraca do formularza.
  if (approved.error || typeof approved.data !== "string" || !approved.data) {
    if (!refused(approved.error)) return { error: unknownApproval, revision: saved.data, unknown: "approval" };
    // Szkic właśnie się potwierdził; w pamięci zostaje najwyżej wcześniejsze zatwierdzenie.
    if (!unknown || unknown === "draft") return { error: methodProfileError(approved.error), revision: saved.data };
    return { error: `${refusedAgain(approved.error, approvalRefusedAgain)} ${earlier.approval}`, revision: saved.data, unknown: "approval" };
  }
  revalidatePath(path);
  redirect(`${path}?zapisano=zatwierdzono`);
}
