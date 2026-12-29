"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { accessForSave, accessReadFailed } from "../../../lib/action-access";
import { companyAccess } from "../../../lib/company-access";
import { parsePosition } from "../../../lib/position-fields";
import { requirementFlags } from "../../../lib/requirement-flags";
import { afterUnknown, checkProfile, readOnly, retryRefused, unknownPositionEdit, unknownProfile, writeRejected, type EditorState } from "../../../lib/write-result";

const unknownPosition = "Nie wiemy, czy stanowisko zostało zapisane. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Stanowiska, czy stanowisko jest już na liście.";
const unknownRecruitment = "Nie wiemy, czy rekrutacja została utworzona. Dane pozostały w formularzu. Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie firmy, w sekcji Rekrutacje, czy rekrutacja jest już na liście.";
// SC-005ap (#1015): oznaczenie można zapisać drugi raz bez szkody. Nowa karta, bo odświeżenie tej strony
// usuwa niezapisany tekst z jej formularzy.
const checkFlag = "Zanim spróbujesz ponownie, sprawdź w nowej karcie na stronie tego stanowiska, w kolumnie „Teraz” przy tym wymaganiu, czy oznaczenie jest zapisane.";
const unknownFlag: EditorState = { error: `Nie wiemy, czy oznaczenie zostało zapisane. ${checkFlag}`, unknown: true };
// Odmowa to też wycofana transakcja (40001, 40P01), brak funkcji w bazie (PGRST202) i zapis, który nie trafił w żaden
// wiersz (PGRST116).
const refused = (error: { code?: string }) => writeRejected(error) || ["40001", "40P01", "PGRST202", "PGRST116"].includes(error.code ?? "");

// SC-015 / #268 — oznaczenie jednego wymagania jako konieczne albo dodatkowe.
// Zapis idzie wyłącznie przez funkcję bazy, która sama sprawdza dostęp do firmy
// i zgodność tekstu wymagania z aktualnym profilem stanowiska. Nie dotyka
// public.positions, więc nie unieważnia żadnej analizy CV ani korekt rekrutera.
export async function setRequirementFlag(companyId: string, positionId: string, state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return state.unknown ? unknownFlag : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  const criterionId = String(form.get("criterionId") ?? "");
  const expectedText = String(form.get("expectedText") ?? "");
  const choice = String(form.get("flag") ?? "");
  if (!/^(task|kpi|competency):[1-9][0-9]{0,2}$/.test(criterionId)) return afterUnknown(state, "Nie rozpoznano wymagania. Odśwież stronę.", checkFlag);
  if (choice !== "unmarked" && !(requirementFlags as readonly string[]).includes(choice)) return afterUnknown(state, "Wybierz: konieczne, dodatkowe albo nieoznaczone.", checkFlag);
  const { data, error } = await client.rpc("set_position_requirement_flag" as never, {
    target_company: companyId, target_position: positionId, target_criterion: criterionId,
    expected_text: expectedText, next_flag: choice === "unmarked" ? null : choice,
  } as never);
  if (error?.code === "PT409") return afterUnknown(state, "Treść wymagania zmieniła się. Odśwież stronę i oznacz je ponownie.", checkFlag);
  if (error?.code === "42501") return readOnly(state);
  if (error && refused(error)) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się zapisać oznaczenia.", checkFlag);
  // Funkcja zawsze zwraca zapisane oznaczenie, więc odpowiedź bez niego też nie potwierdza zapisu.
  if (error || !data) return unknownFlag;
  revalidatePath(`/dashboard/${companyId}/positions/${positionId}`);
  return { saved: true };
}

const unchanged = "Nic się nie zmieniło, więc niczego nie zapisaliśmy. Analizy CV zostają bez zmian.";
const becomeStale = "analizy CV do tego stanowiska, gotowe i te w toku, staną się nieaktualne. Ranking i wyniki wrócą dopiero po nowych analizach CV i ich ocenie. Każda nowa analiza zużyje kolejną analizę z puli Twojej firmy.";
// Przeglądarka wysyła końce wierszy jako CRLF, a w bazie może być LF. To nie jest zmiana treści.
const stored = (value: unknown) => JSON.stringify(typeof value === "string" ? value.replace(/\r\n?/g, "\n") : value);

// SC-005be (#1107): edycja przechodzi tylko dla wersji stanowiska, od której zaczął się formularz (updatedAt), więc zmiana
// z innego okna nie ginie po cichu. updatedAt to tekst z bazy: obiekt Date gubi mikrosekundy i zapis nigdy by nie przeszedł.
export async function savePosition(companyId: string, opened: { id: string; updatedAt: string } | null, state: EditorState, form: FormData): Promise<EditorState> {
  const unknown = opened ? unknownPositionEdit : unknownPosition;
  const access = await accessForSave(companyAccess(companyId));
  // SC-005al (#965): po nieznanym wyniku chwilowy błąd odczytu nie może mówić „nie zapisano”.
  if (!access) return state.unknown ? { error: unknown, unknown: true } : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  let input;
  try { input = parsePosition(form); } catch (error) { return afterUnknown(state, error instanceof Error ? error.message : "Sprawdź formularz.", unknown); }
  const saved = (id: string, stamp?: string) => {
    revalidatePath("/dashboard/" + companyId);
    // Nowa wersja w adresie: strona zaczyna wtedy formularz od nowa, od właśnie zapisanych danych.
    redirect("/dashboard/" + companyId + "/positions/" + id + "?saved=1" + (stamp ? "&v=" + encodeURIComponent(stamp) : ""));
  };
  const notSaved = state.unknown ? retryRefused : "Zmiany nie zostały zapisane.";
  const rejected = () => afterUnknown(state, state.unknown ? retryRefused : "Nie udało się zapisać stanowiska. Twoje odpowiedzi pozostały w formularzu.", unknown);
  // Aktualny wiersz porównany z formularzem. Inna wersja z tymi samymi danymi to zgubiona odpowiedź: wcześniejsza próba je zapisała.
  const compare = async (id: string, updatedAt: string): Promise<"unread" | "same" | "different" | EditorState> => {
    const current = await client.from("positions").select("title,description,tasks,kpis,autonomy_level,required_competencies,required_behaviors,updated_at").eq("company_id", companyId).eq("id", id).maybeSingle();
    if (current.error) return "unread";
    // Bez stanowiska ta strona już się nie otworzy, więc nie odsyłamy na nią po wynik.
    if (!current.data) return { error: `Tego stanowiska nie można teraz edytować: nie jest już dostępne. ${notSaved}`, ...(state.unknown && { unknown: true }) };
    const { updated_at, ...row } = current.data;
    const same = (Object.keys(row) as (keyof typeof row)[]).every(key => stored(row[key]) === stored(input[key]));
    if (updated_at === updatedAt) return same ? "same" : "different";
    if (same) return saved(id, updated_at);
    return afterUnknown(state, `To stanowisko zmieniło się po otwarciu tej strony. ${notSaved} Otwórz to stanowisko w nowej karcie, porównaj je z tekstem wpisanym tutaj i w nowej karcie wprowadź swoje poprawki.`, unknown);
  };
  // SC-005bd (#1109): każdy UPDATE, także bez zmian, unieważnia w bazie analizy CV stanowiska (trigger screening_position_stale).
  if (opened) {
    const now = await compare(opened.id, opened.updatedAt);
    if (now === "unread") return rejected();
    if (now === "same") return state.unknown ? afterUnknown(state, unchanged, unknown) : { notice: unchanged };
    if (now !== "different") return now;
    if (form.get("confirm") !== "yes") {
      const analyses = await client.from("screening_analysis_versions").select("id").eq("company_id", companyId).eq("position_id", opened.id)
        .is("stale_at", null).in("execution_status", ["pending", "processing", "completed"]).limit(1);
      if (analyses.error || analyses.data.length) return {
        ...afterUnknown(state, `${notSaved} Przeczytaj ostrzeżenie nad przyciskiem „Zapisz zmiany” i potwierdź zmianę.`, unknown),
        confirm: analyses.error ? `Nie udało się sprawdzić, czy to stanowisko ma analizy CV. Jeśli je ma, po tej zmianie ${becomeStale}` : `Po tej zmianie ${becomeStale}`,
      };
    }
  }
  const query = opened
    ? client.from("positions").update(input).eq("company_id", companyId).eq("id", opened.id).eq("updated_at", opened.updatedAt)
    : client.from("positions").insert({ ...input, company_id: companyId });
  const { data, error } = await query.select("id,updated_at").single();
  // PGRST116 to zero wierszy: ta próba na pewno nic nie zapisała, a odczyt mówi tylko dlaczego.
  if (opened && error?.code === "PGRST116") {
    const now = await compare(opened.id, opened.updatedAt);
    if (now === "unread") return afterUnknown(state, `Nie udało się sprawdzić aktualnych danych stanowiska. ${notSaved}`, unknown);
    // Wiersz jest widoczny i niezmieniony, więc zapis zatrzymało prawo edycji odebrane po sprawdzeniu dostępu.
    return typeof now === "string" ? readOnly(state) : now;
  }
  if (error && writeRejected(error)) return rejected();
  // Edycja powtórzona nie tworzy drugiego rekordu, więc wystarczy sprawdzić stanowisko w nowej karcie.
  if (error || !data) return { error: unknown, unknown: true };
  return saved(data.id, opened ? data.updated_at : undefined);
}

// SC-005bg (#1125): zapis przechodzi tylko dla wersji profilu, od której zaczął się formularz (updatedAt; null, gdy strona
// nie znalazła profilu), więc zmiana z innego okna nie ginie po cichu. To tekst z bazy, jak w savePosition.
export async function saveProfile(companyId: string, updatedAt: string | null, state: EditorState, form: FormData): Promise<EditorState & { updatedAt?: string }> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return state.unknown ? unknownProfile : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  const text = (key: string) => String(form.get(key) ?? "").trim();
  const industry = text("industry"), description = text("description"), work_environment = text("work_environment");
  const company_values = text("company_values").split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if (industry.length > 200 || description.length > 10000 || work_environment.length > 5000 || company_values.length > 30 || company_values.some(s=>s.length>500)) return afterUnknown(state, "Skróć opis lub listę wartości firmy.", checkProfile);
  const input = { industry, description, work_environment, company_values };
  const saved = (stamp: string) => {
    revalidatePath("/dashboard/" + companyId);
    return { saved: true, updatedAt: stamp };
  };
  // Wiersz profilu tworzy wyłącznie create_company, więc bez wersji nie ma czego zapisać: decyduje sam odczyt poniżej.
  const { data, error } = updatedAt === null
    ? { data: null, error: { code: "PGRST116" } }
    : await client.from("company_profiles").update(input).eq("company_id", companyId).eq("updated_at", updatedAt).select("updated_at").single();
  // Zero wierszy: ta próba na pewno nic nie zapisała, a odczyt mówi tylko dlaczego.
  if (error?.code === "PGRST116") {
    const notSaved = state.unknown ? retryRefused : "Zmiany nie zostały zapisane.";
    const current = await client.from("company_profiles").select("industry,description,work_environment,company_values,updated_at").eq("company_id", companyId).maybeSingle();
    if (current.error) return afterUnknown(state, `Nie udało się sprawdzić aktualnych danych profilu firmy. ${notSaved}`, checkProfile);
    if (current.data) {
      const { updated_at, ...row } = current.data;
      // Wiersz jest widoczny i niezmieniony, więc zapis zatrzymało prawo edycji odebrane po sprawdzeniu dostępu.
      if (updated_at === updatedAt) return readOnly(state);
      // Zgubiona odpowiedź: wcześniejsza próba zapisała dokładnie te dane.
      if ((Object.keys(row) as (keyof typeof row)[]).every(key => stored(row[key] ?? "") === stored(input[key]))) return saved(updated_at);
      return afterUnknown(state, `Profil firmy zmienił się po otwarciu tej strony. ${notSaved} Otwórz stronę firmy w nowej karcie, porównaj sekcję Profil firmy z tekstem wpisanym tutaj i w nowej karcie wprowadź swoje poprawki.`, checkProfile);
    }
  }
  if (error && refused(error)) return afterUnknown(state, state.unknown ? retryRefused : "Nie udało się zapisać profilu.", checkProfile);
  if (error || !data) return unknownProfile;
  return saved(data.updated_at);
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
