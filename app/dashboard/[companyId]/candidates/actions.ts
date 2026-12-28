"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { accessForSave, accessReadFailed } from "../../../../lib/action-access";
import { companyAccess } from "../../../../lib/company-access";
import { parseCandidate } from "../../../../lib/candidate-fields";
import { closedProcessReason, isUsableRecruitmentStatus } from "../../../../lib/screening-closed";
import { afterUnknown, readOnly, retryRefused, writeRejected, type EditorState } from "../../../../lib/write-result";

const unknownCandidate = "Nie wiemy, czy kandydat został zapisany. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie Kandydaci, czy kandydat jest już na liście.";

// SC-005ap (#1015): po zerwanym połączeniu, 5xx albo błędzie bez kodu zgłoszenie mogło już powstać. Odmowa to kod
// z writeRejected, PT4xx (strażnicy usuwania danych) albo wycofana transakcja (40001, 40P01).
const assignRefused = (error: { code?: string }) => writeRejected(error) || /^(PT4\d\d|40001|40P01)$/.test(error.code ?? "");
// Między próbami można wybrać inną rekrutację, więc tekst odsyła do całej listy.
const checkAssignment = "Zanim spróbujesz ponownie, odśwież stronę i sprawdź w sekcji „Rekrutacje kandydata”, do których rekrutacji kandydat jest już przypisany.";
const unknownAssignment: EditorState = { error: `Nie wiemy, czy kandydat został przypisany do rekrutacji. ${checkAssignment}`, unknown: true };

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

export async function assignCandidate(companyId: string, candidateId: string, state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return state.unknown ? unknownAssignment : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  const recruitmentId = String(form.get("recruitment_id") ?? "");
  const [candidate, recruitment] = await Promise.all([
    client.from("candidates").select("id").eq("company_id", companyId).eq("id", candidateId).maybeSingle(),
    client.from("recruitments").select("id, status, position_id").eq("company_id", companyId).eq("id", recruitmentId).maybeSingle(),
  ]);
  // SC-005v (#835): chwilowy błąd odczytu to nie brak wiersza; 22P02 (np. nic nie wybrano) nie jest chwilowy.
  if ([candidate.error, recruitment.error].some((error) => error && error.code !== "22P02")) return state.unknown ? unknownAssignment : { error: "Nie przypisano kandydata z powodu chwilowego błędu. Spróbuj ponownie." };
  const notFound = "Wybierz kandydata i rekrutację swojej firmy.";
  // Bez kandydata ta strona już się nie otworzy, więc nie odsyłamy na nią po wynik.
  if (candidate.error || !candidate.data) return { error: notFound, ...(state.unknown && { unknown: true }) };
  if (recruitment.error || !recruitment.data) return afterUnknown(state, notFound, checkAssignment);
  const notAssigned = state.unknown ? retryRefused : "Kandydat nie został przypisany.";
  if (!isUsableRecruitmentStatus(recruitment.data.status)) return afterUnknown(state, `Rekrutacja jest wstrzymana lub zamknięta. ${notAssigned}`, checkAssignment);
  // SC-005l (#780): ten sam powód, który potem blokuje analizę CV nowego zgłoszenia.
  const position = await client.from("positions").select("status").eq("company_id", companyId).eq("id", recruitment.data.position_id).maybeSingle();
  if (position.error || !position.data) return afterUnknown(state, `Nie udało się wczytać stanowiska. ${notAssigned}`, checkAssignment);
  const reason = closedProcessReason({ application: { status: "new" }, recruitment: recruitment.data, position: position.data });
  if (reason) return afterUnknown(state, `${reason} ${notAssigned}`, checkAssignment);
  const { error } = await client.from("applications").insert({ company_id: companyId, candidate_id: candidateId, recruitment_id: recruitmentId });
  // To prawda także po nieznanym wyniku, ale tamta próba mogła dotyczyć innej rekrutacji, więc pamięć zostaje.
  if (error?.code === "23505") return { error: "Kandydat jest już przypisany do tej rekrutacji.", ...(state.unknown && { unknown: true }) };
  if (error && !assignRefused(error)) return unknownAssignment;
  if (error) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się przypisać kandydata.", checkAssignment);
  revalidatePath(`/dashboard/${companyId}/candidates/${candidateId}`);
  revalidatePath(`/dashboard/${companyId}/recruitments/${recruitmentId}`);
  return { saved: true };
}
