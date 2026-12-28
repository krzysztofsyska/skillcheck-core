"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { accessForSave, accessReadFailed } from "../../../../lib/action-access";
import { companyAccess } from "../../../../lib/company-access";
import { parseCandidate } from "../../../../lib/candidate-fields";
import type { EditorState } from "../../../../lib/position-fields";
import { closedProcessReason, isUsableRecruitmentStatus } from "../../../../lib/screening-closed";
import { afterUnknown, readOnly, retryRefused, writeRejected } from "../../../../lib/write-result";

const unknownCandidate = "Nie wiemy, czy kandydat został zapisany. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie Kandydaci, czy kandydat jest już na liście.";

export async function addCandidate(companyId: string, state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  // SC-005al (#965): po nieznanym wyniku chwilowy błąd odczytu nie może mówić „nie zapisano”.
  if (!access) return state.unknown ? { error: unknownCandidate, unknown: true } : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  let input;
  try { input = parseCandidate(form); } catch (error) { return afterUnknown(state, error instanceof Error ? error.message : "Sprawdź dane.", unknownCandidate); }
  const { data, error } = await client.from("candidates").insert({ ...input, company_id: companyId }).select("id").single();
  if (error && writeRejected(error)) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się zapisać kandydata. Dane pozostały w formularzu.", unknownCandidate);
  if (error || !data) return { error: unknownCandidate, unknown: true };
  revalidatePath(`/dashboard/${companyId}`);
  redirect(`/dashboard/${companyId}/candidates/${data.id}?saved=1`);
}

export async function assignCandidate(companyId: string, candidateId: string, _state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return { error: "Masz dostęp tylko do odczytu." };
  const recruitmentId = String(form.get("recruitment_id") ?? "");
  const [candidate, recruitment] = await Promise.all([
    client.from("candidates").select("id").eq("company_id", companyId).eq("id", candidateId).maybeSingle(),
    client.from("recruitments").select("id, status, position_id").eq("company_id", companyId).eq("id", recruitmentId).maybeSingle(),
  ]);
  // SC-005v (#835): chwilowy błąd odczytu to nie brak wiersza; 22P02 (np. nic nie wybrano) nie jest chwilowy.
  if ([candidate.error, recruitment.error].some((error) => error && error.code !== "22P02")) return { error: "Nie przypisano kandydata z powodu chwilowego błędu. Spróbuj ponownie." };
  if (candidate.error || recruitment.error || !candidate.data || !recruitment.data) return { error: "Wybierz kandydata i rekrutację swojej firmy." };
  if (!isUsableRecruitmentStatus(recruitment.data.status)) return { error: "Rekrutacja jest wstrzymana lub zamknięta. Kandydat nie został przypisany." };
  // SC-005l (#780): ten sam powód, który potem blokuje analizę CV nowego zgłoszenia.
  const position = await client.from("positions").select("status").eq("company_id", companyId).eq("id", recruitment.data.position_id).maybeSingle();
  if (position.error || !position.data) return { error: "Nie udało się wczytać stanowiska. Kandydat nie został przypisany." };
  const reason = closedProcessReason({ application: { status: "new" }, recruitment: recruitment.data, position: position.data });
  if (reason) return { error: `${reason} Kandydat nie został przypisany.` };
  const { error } = await client.from("applications").insert({ company_id: companyId, candidate_id: candidateId, recruitment_id: recruitmentId });
  if (error) return { error: error.code === "23505" ? "Kandydat jest już przypisany do tej rekrutacji." : "Nie udało się przypisać kandydata." };
  revalidatePath(`/dashboard/${companyId}/candidates/${candidateId}`);
  revalidatePath(`/dashboard/${companyId}/recruitments/${recruitmentId}`);
  return { saved: true };
}
