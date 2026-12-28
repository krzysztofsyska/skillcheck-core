'use server';
import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed } from '../../../../../lib/action-access';
import { companyAccess } from '../../../../../lib/company-access';
import { recruitmentStatusLabel, recruitmentTargets } from '../../../../../lib/recruitment-status';
import type { Recruitment } from '../../../../../lib/supabase/database.types';
import { afterUnknown, readOnly, retryRefused, unknownRecruitmentName, unknownRecruitmentStatus, writeRejected, type EditorState } from '../../../../../lib/write-result';

type Client = Awaited<ReturnType<typeof companyAccess>>['client'];
type WriteError = { code?: string } | null;
const gone = 'Ta rekrutacja nie jest już dostępna.';
// Odmowa to też wycofana transakcja (40001, 40P01).
const refused = (error: { code?: string }) => writeRejected(error) || /^(40001|40P01)$/.test(error.code ?? '');

function refresh(companyId: string, recruitmentId: string) {
  revalidatePath(`/dashboard/${companyId}`);
  revalidatePath(`/dashboard/${companyId}/recruitments/${recruitmentId}`, 'layout');
}

// Wspólne odczytanie błędu zapisu; null = zapis bez błędu (może bez żadnego wiersza).
function writeFailure(state: EditorState, error: WriteError, data: unknown, failed: string, unknown: string): EditorState | null {
  // Strażnicy usuwania danych (PT404, PT409): kandydat tej rekrutacji jest wstrzymany do usunięcia albo jego dane
  // zmienia w tej chwili inna operacja. Baza podaje oba powody tym samym kodem.
  if (/^PT4\d\d$/.test(error?.code ?? '')) return afterUnknown(state, `Nie można teraz zmienić tej rekrutacji: trwa usuwanie danych jednego z jej kandydatów albo ktoś właśnie zmienia jego dane. ${state.unknown ? retryRefused : failed} Spróbuj ponownie za chwilę. Jeśli to się powtarza, właściciel firmy może sprawdzić żądania usunięcia danych.`, unknown);
  if (error && refused(error)) return afterUnknown(state, state.unknown ? retryRefused : failed, unknown);
  if (error || !data) return { error: unknown, unknown: true };
  return null;
}

const readCurrent = (client: Client, companyId: string, recruitmentId: string) =>
  client.from('recruitments').select('name,status,updated_at').eq('company_id', companyId).eq('id', recruitmentId).maybeSingle();

// SC-005az (#1088): sama zmiana nazwy celowo nie zmienia updated_at (migracja 20261118120000, żeby nie unieważniać analiz
// CV), więc o zmianie z innego okna mówi tylko porównanie z nazwą, od której zaczęła się poprawka.
export async function renameRecruitment(companyId: string, recruitmentId: string, before: string, state: EditorState, form: FormData): Promise<EditorState & { name?: string }> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return state.unknown ? { error: unknownRecruitmentName, unknown: true } : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  const name = String(form.get('name') ?? '').trim();
  if (!name || name.length > 200) return afterUnknown(state, 'Podaj nazwę rekrutacji (do 200 znaków).', unknownRecruitmentName);
  const saved = () => { refresh(companyId, recruitmentId); return { saved: true, name }; };
  const { data, error } = await client.from('recruitments').update({ name }).eq('company_id', companyId).eq('id', recruitmentId).eq('name', before).select('id');
  const failure = writeFailure(state, error, data, 'Nazwa nie została zmieniona.', unknownRecruitmentName);
  if (failure) return failure;
  if (data!.length) return saved();
  // Zero wierszy: ta próba na pewno nic nie zapisała, a odczyt mówi tylko dlaczego.
  const notSaved = state.unknown ? retryRefused : 'Nazwa nie została zmieniona.';
  const current = await readCurrent(client, companyId, recruitmentId);
  if (current.error) return afterUnknown(state, `Nie udało się sprawdzić obecnej nazwy rekrutacji. ${notSaved}`, unknownRecruitmentName);
  // Bez rekrutacji ta strona już się nie otworzy, więc nie odsyłamy na nią po wynik.
  if (!current.data) return { error: `${gone} ${notSaved}`, ...(state.unknown && { unknown: true }) };
  // Wiersz jest widoczny i niezmieniony, więc zapis zatrzymało prawo edycji odebrane po sprawdzeniu dostępu.
  if (current.data.name === before) return readOnly(state);
  // Zgubiona odpowiedź: wcześniejsza próba zapisała dokładnie tę nazwę.
  if (current.data.name === name) return saved();
  return afterUnknown(state, `Nazwa tej rekrutacji zmieniła się po otwarciu tej strony na „${current.data.name}”. ${notSaved} Odśwież stronę i wprowadź poprawkę jeszcze raz.`, unknownRecruitmentName);
}

// Zmiana statusu zawsze zmienia updated_at, więc zapis przechodzi tylko dla wersji widocznej na stronie. closed_at
// ustawia baza (wyzwalacz sc011b_recruitment_closed_at), a wznowienie ją czyści. opened_at zostaje: diagnostyka liczy od
// niej (albo od utworzenia), jak długo trwa rekrutacja, i wznowienie nie może tego cofnąć do zera.
export async function changeRecruitmentStatus(companyId: string, recruitmentId: string, before: Pick<Recruitment, 'status' | 'updated_at'>, state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return { error: state.unknown ? unknownRecruitmentStatus : 'Nie zmieniono statusu z powodu chwilowego błędu. Spróbuj ponownie.', ...(state.unknown && { unknown: true }) };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  const target = recruitmentTargets(before.status).find(status => status === form.get('status'));
  if (!target) return afterUnknown(state, 'Tej zmiany statusu nie można wykonać. Odśwież stronę.', unknownRecruitmentStatus);
  const saved = () => { refresh(companyId, recruitmentId); return { saved: true }; };
  const { data, error } = await client.from('recruitments').update(target === 'open' ? { status: target, closed_at: null } : { status: target })
    .eq('company_id', companyId).eq('id', recruitmentId).eq('status', before.status).eq('updated_at', before.updated_at).select('id');
  const failure = writeFailure(state, error, data, 'Status nie został zmieniony.', unknownRecruitmentStatus);
  if (failure) return failure;
  if (data!.length) return saved();
  const notSaved = state.unknown ? retryRefused : 'Status nie został zmieniony.';
  const current = await readCurrent(client, companyId, recruitmentId);
  if (current.error) return afterUnknown(state, `Nie udało się sprawdzić obecnego statusu rekrutacji. ${notSaved}`, unknownRecruitmentStatus);
  if (!current.data) return { error: `${gone} ${notSaved}`, ...(state.unknown && { unknown: true }) };
  if (current.data.status === before.status && current.data.updated_at === before.updated_at) return readOnly(state);
  // Zgubiona odpowiedź albo ta sama zmiana z innego okna: rekrutacja ma już wybrany status.
  if (current.data.status === target) return saved();
  const label = recruitmentStatusLabel(current.data.status);
  return afterUnknown(state, `Ta rekrutacja zmieniła się po otwarciu tej strony${label ? ` (status teraz: ${label})` : ''}. ${notSaved} Odśwież stronę i zdecyduj jeszcze raz.`, unknownRecruitmentStatus);
}
