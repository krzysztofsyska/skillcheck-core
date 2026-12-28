"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { accessForSave, accessReadFailed } from "../../../../../../lib/action-access";
import { companyAccess } from "../../../../../../lib/company-access";
import { methodProfileError, methodProfileProblems, parseMethodProfileForm } from "../../../../../../lib/method-profile";
import { writeRejected } from "../../../../../../lib/write-result";
import type { Json } from "../../../../../../lib/supabase/database.types";

export type MethodFormState = { error?: string; saved?: boolean; revision?: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// SC-014y (#960): odmowa to tylko kod z bazy (klasy writeRejected albo PT4xx, czyli PT409 konflikt szkicu).
// Każdy inny błąd, także bez kodu, to wynik nieznany: zapis mógł przejść, a odpowiedź do nas nie dotarła.
const refused = (error: { code?: string | null } | null) => !!error && (writeRejected(error) || /^PT4\d\d$/.test(error.code ?? ""));
const unknownDraft = "Nie wiemy, czy szkic został zapisany. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.";
// Szkic jest już zapisany (jego numer przyszedł z bazy); tu nie wiemy tylko o zatwierdzeniu.
const unknownApproval = "Szkic został zapisany, ale nie wiemy, czy profil został zatwierdzony. Skopiuj odpowiedzi, odśwież stronę i sprawdź, zanim spróbujesz ponownie.";

// SC-METHOD / #275 — zapis szkicu profilu metody i jego zatwierdzenie.
// Zapis idzie wyłącznie przez funkcje bazy, które same sprawdzają członkostwo
// w firmie, rolę (właściciel lub rekruter), stanowisko i kompletność profilu.
// Nie dotyka public.positions, więc nie unieważnia analiz CV; nie zmienia też
// żadnej istniejącej definicji zadania ani rozpoczętej próby.
export async function saveMethodProfile(companyId: string, positionId: string, state: MethodFormState, form: FormData): Promise<MethodFormState> {
  // SC-014z (#966): po wyniku nieznanym chwilowy błąd odczytu przed zapisem nie może mówić „nie zapisano”, bo
  // pierwsza próba mogła przejść. Poprzedni wynik wraca bez zmian: ten sam tekst i, jeśli był, ten sam numer szkicu.
  const unknownBefore = state.error === unknownDraft || state.error === unknownApproval;
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return unknownBefore ? state : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return { error: "Masz dostęp tylko do odczytu." };
  if (!uuid.test(positionId)) return { error: "Nie rozpoznano stanowiska. Odśwież stronę." };
  const expected = Number(form.get("expectedRevision"));
  // Licznik zmian profilu metody tego stanowiska, który rekruter widział (rośnie też przy zatwierdzeniu).
  if (!Number.isInteger(expected) || expected < 0) return { error: "Odśwież stronę, aby wczytać aktualny szkic." };
  let content;
  try { content = parseMethodProfileForm(form); }
  catch (error) { return { error: error instanceof Error ? error.message : "Sprawdź pola formularza." }; }

  const approve = form.get("intent") === "approve";
  if (approve) {
    // Czytelna lista braków przed zapisem; baza i tak sprawdza to samo ponownie.
    const position = await client.from("positions").select("required_competencies").eq("company_id", companyId).eq("id", positionId).maybeSingle();
    if (unknownBefore && position.error && position.error.code !== "22P02") return state;
    if (position.error || !position.data) return { error: "Nie udało się wczytać stanowiska. Twoje odpowiedzi pozostały w formularzu." };
    const problems = methodProfileProblems(content, position.data.required_competencies);
    if (problems.length) return { error: `Nie można jeszcze zatwierdzić. ${problems.slice(0, 5).join(" ")}` };
  }

  const saved = await client.rpc("method_profile_save_draft", {
    target_company: companyId, target_position: positionId, draft_content: content as unknown as Json, expected_revision: expected,
  });
  if (saved.error || typeof saved.data !== "number") return { error: refused(saved.error) ? methodProfileError(saved.error) : unknownDraft };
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
    return { error: refused(approved.error) ? methodProfileError(approved.error) : unknownApproval, revision: saved.data };
  }
  revalidatePath(path);
  redirect(`${path}?zapisano=zatwierdzono`);
}
