"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { accessForSave, accessReadFailed } from "../../../lib/action-access";
import { companyAccess } from "../../../lib/company-access";
import { parsePosition } from "../../../lib/position-fields";
import { requirementFlags } from "../../../lib/requirement-flags";
import { afterUnknown, readOnly, retryRefused, writeRejected, type EditorState } from "../../../lib/write-result";

const unknownPosition = "Nie wiemy, czy stanowisko zostało zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Stanowiska, czy stanowisko jest już na liście.";
const unknownPositionEdit = "Nie wiemy, czy zmiany stanowiska zostały zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego stanowiska, czy zmiany są zapisane.";
const unknownRecruitment = "Nie wiemy, czy rekrutacja została utworzona. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Rekrutacje, czy rekrutacja jest już na liście.";

// SC-015 / #268 — oznaczenie jednego wymagania jako konieczne albo dodatkowe.
// Zapis idzie wyłącznie przez funkcję bazy, która sama sprawdza dostęp do firmy
// i zgodność tekstu wymagania z aktualnym profilem stanowiska. Nie dotyka
// public.positions, więc nie unieważnia żadnej analizy CV ani korekt rekrutera.
export async function setRequirementFlag(companyId: string, positionId: string, _state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return { error: "Masz dostęp tylko do odczytu." };
  const criterionId = String(form.get("criterionId") ?? "");
  const expectedText = String(form.get("expectedText") ?? "");
  const choice = String(form.get("flag") ?? "");
  if (!/^(task|kpi|competency):[1-9][0-9]{0,2}$/.test(criterionId)) return { error: "Nie rozpoznano wymagania. Odśwież stronę." };
  if (choice !== "unmarked" && !(requirementFlags as readonly string[]).includes(choice)) return { error: "Wybierz: konieczne, dodatkowe albo nieoznaczone." };
  const { error } = await client.rpc("set_position_requirement_flag" as never, {
    target_company: companyId, target_position: positionId, target_criterion: criterionId,
    expected_text: expectedText, next_flag: choice === "unmarked" ? null : choice,
  } as never);
  if (error?.code === "PT409") return { error: "Treść wymagania zmieniła się. Odśwież stronę i oznacz je ponownie." };
  if (error?.code === "42501") return { error: "Masz dostęp tylko do odczytu." };
  if (error) return { error: "Nie udało się zapisać oznaczenia." };
  revalidatePath(`/dashboard/${companyId}/positions/${positionId}`);
  return { saved: true };
}

export async function savePosition(companyId: string, positionId: string | null, state: EditorState, form: FormData): Promise<EditorState> {
  const unknown = positionId ? unknownPositionEdit : unknownPosition;
  const access = await accessForSave(companyAccess(companyId));
  // SC-005al (#965): po nieznanym wyniku chwilowy błąd odczytu nie może mówić „nie zapisano”.
  if (!access) return state.unknown ? { error: unknown, unknown: true } : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  let input;
  try { input = parsePosition(form); } catch (error) { return afterUnknown(state, error instanceof Error ? error.message : "Sprawdź formularz.", unknown); }
  const query = positionId
    ? client.from("positions").update(input).eq("company_id", companyId).eq("id", positionId)
    : client.from("positions").insert({ ...input, company_id: companyId });
  const { data, error } = await query.select("id").single();
  if (error && writeRejected(error)) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się zapisać stanowiska. Twoje odpowiedzi pozostały w formularzu.", unknown);
  // Edycja powtórzona nie tworzy drugiego rekordu, więc wystarczy sprawdzić stanowisko w nowej karcie.
  if (error || !data) return { error: unknown, unknown: true };
  revalidatePath("/dashboard/" + companyId);
  redirect("/dashboard/" + companyId + "/positions/" + data.id + "?saved=1");
}
export async function saveProfile(companyId: string, _state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return { error: "Masz dostęp tylko do odczytu." };
  const text = (key: string) => String(form.get(key) ?? "").trim();
  const industry = text("industry"), description = text("description"), work_environment = text("work_environment");
  const company_values = text("company_values").split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if (industry.length > 200 || description.length > 10000 || work_environment.length > 5000 || company_values.length > 30 || company_values.some(s=>s.length>500)) return { error: "Skróć opis lub listę wartości firmy." };
  const { data, error } = await client.from("company_profiles").update({industry,description,work_environment,company_values}).eq("company_id",companyId).select("company_id").single();
  if (error || !data) return { error: "Nie udało się zapisać profilu." };
  revalidatePath("/dashboard/" + companyId);
  return { saved: true };
}
export async function createRecruitment(companyId: string, state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  // SC-005al (#965): po nieznanym wyniku chwilowy błąd odczytu nie może mówić „nie zapisano”.
  if (!access) return state.unknown ? { error: unknownRecruitment, unknown: true } : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  const name = String(form.get("name") ?? "").trim();
  const positionId = String(form.get("position_id") ?? "");
  if (!name || name.length > 200) return afterUnknown(state, "Podaj nazwę rekrutacji (do 200 znaków).", unknownRecruitment);
  const { data: position, error: positionError } = await client.from("positions").select("id,status").eq("company_id", companyId).eq("id", positionId).maybeSingle();
  if (positionError && positionError.code !== '22P02' && state.unknown) return { error: unknownRecruitment, unknown: true };
  if (positionError || !position || position.status === "archived") return afterUnknown(state, "Wybierz dostępne stanowisko swojej firmy.", unknownRecruitment);
  const { data, error } = await client.from("recruitments").insert({company_id:companyId,position_id:position.id,name}).select("id").single();
  if (error && writeRejected(error)) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się utworzyć rekrutacji.", unknownRecruitment);
  if (error || !data) return { error: unknownRecruitment, unknown: true };
  revalidatePath("/dashboard/" + companyId);
  redirect(`/dashboard/${companyId}/recruitments/${data.id}`);
}
