'use server';
import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed } from '../../../../../lib/action-access';
import { companyAccess } from '../../../../../lib/company-access';
import { isBehaviorAreaKey } from '../../../../../lib/position-fields';
import { behaviorSaveError, behaviorSchemaMissing, parseBehaviorAssessment } from '../../../../../lib/behavior-assessment';
import { afterUnknown, readOnly, retryRefused, writeRejected, type EditorState } from '../../../../../lib/write-result';

// SC-015z (#1009): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu ocena mogła się zapisać. Odmowa to kod
// z writeRejected, PT4xx (konflikt wersji, strażnicy usuwania danych), 40001 (wycofana transakcja) albo brak funkcji w bazie.
const refused = (code?: string) => writeRejected({ code }) || /^PT4\d\d$/.test(code ?? '') || code === '40001' || behaviorSchemaMissing(code);
// Ponowienie z tej samej strony nie doda drugiego wpisu (baza porównuje wersję), ale po odświeżeniu już tak.
const check = 'Skopiuj uzasadnienie, bo odświeżenie strony usuwa niezapisany tekst. '
  + 'Potem odśwież stronę i sprawdź przy tym obszarze „Ostatnia ocena” (poziom, autora i datę), zanim spróbujesz ponownie.';
const unknownResult: EditorState = { error: `Nie wiemy, czy ocena została zapisana. ${check}`, unknown: true };

export async function saveBehaviorAssessment(companyId: string, recruitmentId: string, applicationId: string,
  areaKey: string, expectedVersion: number, positionId: string, positionUpdatedAt: string,
  state: EditorState, form: FormData): Promise<EditorState> {
  const access = await accessForSave(companyAccess(companyId));
  // Po wyniku nieznanym błąd odczytu przed zapisem nie może mówić, że nic nie zapisano.
  if (!access) return state.unknown ? unknownResult : { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit) return readOnly(state);
  if (!isBehaviorAreaKey(areaKey) || !Number.isInteger(expectedVersion) || expectedVersion < 0 || expectedVersion > 2147483647
    || ![applicationId, recruitmentId, positionId].every(id => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
    || typeof positionUpdatedAt !== 'string' || !Number.isFinite(Date.parse(positionUpdatedAt))) return afterUnknown(state, 'Odśwież stronę, aby wczytać bieżące dane.', check);
  let values;
  try { values = parseBehaviorAssessment(form); }
  catch (error) { return afterUnknown(state, error instanceof Error ? error.message : 'Sprawdź ocenę.', check); }
  const application = await client.from('applications').select('id').eq('company_id', companyId)
    .eq('recruitment_id', recruitmentId).eq('id', applicationId).maybeSingle();
  // SC-015l (#836): identyfikatory są już sprawdzone wzorcem, więc każdy błąd odczytu jest chwilowy, a nie brakiem wiersza.
  if (application.error) return state.unknown ? unknownResult : { error: 'Nie zapisano oceny z powodu chwilowego błędu. Uzasadnienie pozostało w formularzu. Spróbuj ponownie.' };
  // Bez zgłoszenia ta strona już się nie otworzy, więc nie odsyłamy na nią po wynik.
  if (!application.data) return { error: 'Nie znaleziono zgłoszenia w tej rekrutacji.', ...(state.unknown && { unknown: true }) };
  // The RPC repeats authorization and locks parents, checks versions and derives
  // author, requirement and full snapshot from the database in one transaction.
  const result = await client.rpc('save_behavior_assessment', { target_application: applicationId, target_area: areaKey,
    new_rating: values.rating, new_evidence: values.evidence, expected_version: expectedVersion,
    expected_position_id: positionId, expected_position_updated_at: positionUpdatedAt });
  // Funkcja zawsze zwraca id wpisu albo zgłasza błąd, więc odpowiedź bez id też nie mówi, co się stało.
  if (result.error ? !refused(result.error.code) : !result.data) return unknownResult;
  if (result.error) return afterUnknown(state, state.unknown ? retryRefused : behaviorSaveError(result.error.code), check);
  revalidatePath(`/dashboard/${companyId}/recruitments/${recruitmentId}/applications/${applicationId}/behaviors`, 'layout');
  return { saved: true };
}
