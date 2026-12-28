"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { accessForSave, accessReadFailed } from "../../../../lib/action-access";
import { companyAccess } from "../../../../lib/company-access";
import { parseCandidate } from "../../../../lib/candidate-fields";
import { closedProcessReason, isUsableRecruitmentStatus } from "../../../../lib/screening-closed";
import { afterUnknown, readOnly, retryRefused, unknownCandidateEdit, writeRejected, type EditorState } from "../../../../lib/write-result";

const unknownCandidate = "Nie wiemy, czy kandydat został zapisany. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie Kandydaci, czy kandydat jest już na liście.";

// SC-005ap (#1015): po zerwanym połączeniu, 5xx albo błędzie bez kodu zgłoszenie mogło już powstać. Odmowa to kod
// z writeRejected, PT4xx (strażnicy usuwania danych) albo wycofana transakcja (40001, 40P01).
const refused = (error: { code?: string }) => writeRejected(error) || /^(PT4\d\d|40001|40P01)$/.test(error.code ?? "");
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

// SC-005ay (#1081): zapis przechodzi tylko dla wersji wiersza, od której zaczęła się poprawka (updated_at), więc zmiana
// z innego okna nie ginie po cichu. Porównujemy znacznik czasu, a nie dane, bo warunki zapisu trafiają do adresu zapytania.
export async function updateCandidate(companyId: string, candidateId: string, updatedAt: string, state: EditorState, form: FormData): Promise<EditorState & { updatedAt?: string }> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return state.unknown ? { error: unknownCandidateEdit, unknown: true } : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  let input;
  try { input = parseCandidate(form); } catch (error) { return afterUnknown(state, error instanceof Error ? error.message : "Sprawdź dane.", unknownCandidateEdit); }
  const saved = (stamp: string) => {
    revalidatePath(`/dashboard/${companyId}/candidates`);
    revalidatePath(`/dashboard/${companyId}/candidates/${candidateId}`);
    return { saved: true, updatedAt: stamp };
  };
  const notSaved = state.unknown ? retryRefused : "Zmiany nie zostały zapisane.";
  // Bez kandydata ta strona już się nie otworzy, więc nie odsyłamy na nią po wynik.
  const unavailable: EditorState = { error: `Tego kandydata nie można teraz edytować: trwa usuwanie jego danych albo nie jest już dostępny. ${notSaved}`, ...(state.unknown && { unknown: true }) };
  const { data, error } = await client.from("candidates").update(input).eq("company_id", companyId).eq("id", candidateId).eq("updated_at", updatedAt).select("updated_at");
  // Strażnicy usuwania danych (PT404, PT409), gdy wstrzymanie zaczęło się w trakcie zapisu; wcześniejsze ukrywa wiersz.
  if (/^PT4\d\d$/.test(error?.code ?? "")) return unavailable;
  if (error && refused(error)) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się zapisać zmian. Dane pozostały w formularzu.", unknownCandidateEdit);
  if (error || !data) return { error: unknownCandidateEdit, unknown: true };
  if (data.length) return saved(data[0].updated_at);
  // Zero wierszy: ta próba na pewno nic nie zapisała, a odczyt mówi tylko dlaczego.
  const current = await client.from("candidates").select("first_name,last_name,email,phone,updated_at").eq("company_id", companyId).eq("id", candidateId).maybeSingle();
  if (current.error) return afterUnknown(state, `Nie udało się sprawdzić aktualnych danych kandydata. ${notSaved}`, unknownCandidateEdit);
  if (!current.data) return unavailable;
  const { updated_at, ...row } = current.data;
  // Wiersz jest widoczny i niezmieniony, więc zapis zatrzymało prawo edycji odebrane po sprawdzeniu dostępu.
  if (updated_at === updatedAt) return readOnly(state);
  // Zgubiona odpowiedź: wcześniejsza próba zapisała dokładnie te dane.
  if ((Object.keys(row) as (keyof typeof row)[]).every(key => row[key] === input[key])) return saved(updated_at);
  return afterUnknown(state, `Dane tego kandydata zmieniły się po otwarciu tej strony. ${notSaved} Odśwież stronę, sprawdź aktualne dane i wprowadź poprawkę jeszcze raz.`, unknownCandidateEdit);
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
  if (error && !refused(error)) return unknownAssignment;
  if (error) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się przypisać kandydata.", checkAssignment);
  revalidatePath(`/dashboard/${companyId}/candidates/${candidateId}`);
  revalidatePath(`/dashboard/${companyId}/recruitments/${recruitmentId}`);
  return { saved: true };
}
