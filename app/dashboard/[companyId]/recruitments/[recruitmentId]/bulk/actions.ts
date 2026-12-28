'use server';

import { revalidatePath } from 'next/cache';
import { accessForSave } from '../../../../../../lib/action-access';
import { companyAccess } from '../../../../../../lib/company-access';
import { bulkMoveTargetMatches, groupMoveConfirmed, type BulkFileMeta, type BulkGroup } from '../../../../../../lib/cv-bulk';
import { bulkProgressCore, closeBulkUploadCore, createBulkBatchCore, type BulkActionDeps, type CreatedBatch } from '../../../../../../lib/cv-bulk-actions';
import { pumpWithSession } from '../../../../../../lib/cv-bulk-server';
import { screeningAiUserEnabled } from '../../../../../../lib/screening-dispatch';
import { afterUnknown, retryRefused, writeRejected, type EditorState } from '../../../../../../lib/write-result';

const deps: BulkActionDeps = { access: companyAccess, pump: pumpWithSession, aiEnabled: screeningAiUserEnabled };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reserves package slots and registers the file list; uploads follow file by file. */
export async function createBulkBatch(companyId: string, recruitmentId: string, requestKey: string, files: BulkFileMeta[],
  earlierUnknown = false): Promise<CreatedBatch> {
  return createBulkBatchCore(deps, companyId, recruitmentId, requestKey, files, earlierUnknown === true);
}

/** Ends uploading; unsent files give their package slots back. */
export async function closeBulkUpload(companyId: string, recruitmentId: string, batchId: string) {
  return closeBulkUploadCore(deps, companyId, recruitmentId, batchId);
}

/** Progress page heartbeat: advances the queue (recruiters only) and returns the status. */
export async function bulkProgress(companyId: string, recruitmentId: string, batchId: string) {
  return bulkProgressCore(deps, companyId, recruitmentId, batchId);
}

// SC-005aq (#1016): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu kandydat mógł już zostać przeniesiony.
// Odmowa to kod z writeRejected, PT4xx (zmieniona grupa, brak dostępu, trwające usuwanie danych), wycofana transakcja
// (40001, 40P01) albo brak funkcji w API (PGRST202).
const moveRefused = (code?: string) => writeRejected({ code }) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(code ?? '');
const check = 'Skopiuj uzasadnienie, jeśli je wpisano, bo odświeżenie strony usuwa niezapisany tekst. Potem odśwież stronę i sprawdź, '
  + 'w której grupie jest teraz ten kandydat (a jeśli wybrano tę samą grupę, czy ma dopisek „przeniesiony ręcznie”), zanim spróbujesz ponownie.';
const unknownResult: EditorState = { error: `Nie wiemy, czy kandydat został przeniesiony. ${check}`, unknown: true };

export async function movePreselectionGroup(companyId: string, recruitmentId: string, applicationId: string, expectedUpdatedAt: string,
  state: EditorState, form: FormData): Promise<EditorState> {
  // SC-005ad (#869): nieudany odczyt dostępu nie może zastąpić wypełnionego formularza ekranem błędu.
  const access = await accessForSave(companyAccess(companyId));
  // Po wyniku nieznanym błąd odczytu przed zapisem nie może mówić, że nic nie przeniesiono.
  if (!access) return state.unknown ? unknownResult : { error: 'Nic nie przeniesiono z powodu chwilowego błędu. Spróbuj ponownie.' };
  const { client, canEdit } = access;
  if (!canEdit) return afterUnknown(state, 'Masz dostęp tylko do odczytu.', check);
  const group = String(form.get('group') ?? '') as BulkGroup;
  if (!['passed', 'review', 'rejected'].includes(group) || !uuid.test(applicationId) || !uuid.test(recruitmentId)) {
    return afterUnknown(state, 'Wybierz grupę.', check);
  }
  // The RPC verifies permissions for its target company, but it does not receive
  // the company/recruitment IDs from the page. Bind the route to the exact target
  // before changing a group, including users with membership in several firms.
  const target = await client.from('applications').select('id,company_id,recruitment_id')
    .eq('id', applicationId).eq('company_id', companyId).eq('recruitment_id', recruitmentId).maybeSingle();
  // SC-005x (#841): nieudany odczyt bazy to nie to samo co brak kandydata.
  if (target.error) return state.unknown ? unknownResult : { error: 'Nic nie przeniesiono z powodu chwilowego błędu. Spróbuj ponownie.' };
  if (!bulkMoveTargetMatches(target.data, companyId, recruitmentId, applicationId)) {
    return afterUnknown(state, 'Nie znaleziono kandydata w tej rekrutacji.', check);
  }
  const note = String(form.get('note') ?? '').trim();
  if (note.length > 500) return afterUnknown(state, 'Uzasadnienie może mieć do 500 znaków.', check);
  const result = await client.rpc('move_preselection_group', { target_application: applicationId, new_group: group,
    expected_updated_at: expectedUpdatedAt, move_note: note || null });
  if (result.error && !moveRefused(result.error.code)) return unknownResult;
  if (result.error) return afterUnknown(state, state.unknown ? retryRefused
    : result.error.code === 'PT409' ? 'Grupa zmieniła się w międzyczasie. Odśwież stronę.' : 'Nie udało się przenieść kandydata.', check);
  // Funkcja zawsze zwraca czas zmiany albo zgłasza błąd, więc odpowiedź bez niego też nie mówi, co się stało.
  if (!groupMoveConfirmed(result.data)) return unknownResult;
  revalidatePath(`/dashboard/${companyId}/recruitments/${recruitmentId}`);
  return { saved: true };
}
