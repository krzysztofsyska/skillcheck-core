'use server';
import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed, isLoginRedirect } from '../../../../../lib/action-access';
import { companyAccess } from '../../../../../lib/company-access';
import { parseAssessmentStage, parseAssessmentProgress } from '../../../../../lib/assessment-fields';
import type { EditorState } from '../../../../../lib/position-fields';

const path = (companyId: string, recruitmentId: string) => `/dashboard/${companyId}/recruitments/${recruitmentId}`;
const sessionExpired = 'Sesja wygasła. Nic nie zapisano: notatka i wybrany status zostają w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, wróć tutaj i kliknij „Zapisz status etapu”.';
const conflict = 'Dane zmieniły się w innym oknie. Skopiuj notatkę, odśwież stronę i porównaj wersje.';
// SC-015l (#836): chwilowy błąd odczytu (także bez kodu) to nie brak wiersza; 22P02 (zły uuid) nie jest chwilowy.
const temporary = (error: { code?: string } | null) => !!error && error.code !== '22P02';
// SC-015u (#953): kod z klasy odrzucenia bazy (22, 23, 42, 55, P0) albo 57014 znaczy, że zapis został odrzucony lub wycofany.
// Każdy inny błąd, także bez kodu, to wynik nieznany: zapis mógł przejść, a odpowiedź do nas nie dotarła.
const rejected = (error: { code?: string }) => /^(22|23|42|55|P0)\w{3}$/.test(error.code ?? '') || error.code === '57014';
const unknownProgress = 'Nie wiemy, czy status i notatka zostały zapisane. Skopiuj notatkę, odśwież stronę i sprawdź.';
const unknownStage = 'Nie wiemy, czy etap został dodany. Odśwież stronę i sprawdź listę etapów, zanim spróbujesz ponownie.';
// SC-015v (#967): po wyniku nieznanym błąd przed zapisem przy ponowieniu nie może mówić, że nic nie zapisano.
const sessionExpiredUnknown = 'Sesja wygasła. Nie wiemy, czy wcześniejsza próba zapisała status i notatkę. Oba zostają w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, potem skopiuj notatkę, odśwież stronę i sprawdź.';
// The new row version lets the open form keep saving without a page refresh.
export type AssessmentProgressState = EditorState & { updatedAt?: string };

export async function addAssessmentStage(companyId: string, recruitmentId: string, state: EditorState, form: FormData): Promise<EditorState> {
  const notSaved = (text: string) => ({ error: state.error === unknownStage ? unknownStage : text });
  const access = await accessForSave(companyAccess(companyId));
  if (!access) return notSaved(accessReadFailed);
  const { client, canEdit } = access;
  if (!canEdit) return { error: 'Masz dostęp tylko do odczytu.' };
  const recruitment = await client.from('recruitments').select('id').eq('company_id', companyId).eq('id', recruitmentId).maybeSingle();
  if (temporary(recruitment.error)) return notSaved('Nie dodano etapu z powodu chwilowego błędu. Dane pozostały w formularzu. Spróbuj ponownie.');
  if (recruitment.error || !recruitment.data) return { error: 'Nie znaleziono rekrutacji w tej firmie.' };
  let values;
  try { values = parseAssessmentStage(form); }
  catch (error) { return { error: error instanceof Error ? error.message : 'Sprawdź dane etapu.' }; }
  const result = await client.from('assessment_stages').insert({ company_id: companyId, recruitment_id: recruitmentId, ...values });
  if (result.error) {
    if (result.error.code === '23505') return { error: 'Ten numer kolejności jest już zajęty. Wybierz inny numer lub odśwież listę.' };
    return { error: rejected(result.error) ? 'Nie udało się dodać etapu. Dane pozostały w formularzu.' : unknownStage };
  }
  revalidatePath(path(companyId, recruitmentId), 'layout');
  return { saved: true };
}

export async function saveAssessmentProgress(companyId: string, recruitmentId: string, applicationId: string, stageId: string,
  state: AssessmentProgressState, form: FormData): Promise<AssessmentProgressState> {
  const unsure = state.error === unknownProgress || state.error === sessionExpiredUnknown;
  const notSaved = (text: string) => ({ error: unsure ? unknownProgress : text });
  const expectedUpdatedAt = String(form.get('expectedUpdatedAt') ?? '') || null;
  // SC-015q (#899): bez sesji nie wolno przekierować, bo ekran logowania zastąpi wpisaną notatkę.
  const access = await accessForSave(companyAccess(companyId)).catch(error => {
    if (isLoginRedirect(error)) return 'login' as const;
    throw error;
  });
  if (access === 'login') return { error: unsure ? sessionExpiredUnknown : sessionExpired };
  if (!access) return notSaved(accessReadFailed);
  const { client, canEdit } = access;
  if (!canEdit) return { error: 'Masz dostęp tylko do odczytu.' };
  let values;
  try { values = parseAssessmentProgress(form); }
  catch (error) { return { error: error instanceof Error ? error.message : 'Sprawdź dane oceny.' }; }
  const [application, stage] = await Promise.all([
    client.from('applications').select('id').eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', applicationId).maybeSingle(),
    client.from('assessment_stages').select('id').eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', stageId).maybeSingle(),
  ]);
  if (temporary(application.error) || temporary(stage.error)) return notSaved('Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.');
  if (application.error || stage.error || !application.data || !stage.data) return { error: 'Nie znaleziono zgłoszenia lub etapu w tej rekrutacji.' };
  const existing = await client.from('candidate_assessments').select('id,updated_at,status,completed_at')
    .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('application_id', applicationId).eq('stage_id', stageId).maybeSingle();
  if (existing.error) return notSaved('Nie udało się wczytać postępu etapu.');
  if ((existing.data?.updated_at ?? null) !== expectedUpdatedAt) return { error: conflict };
  // Completion belongs to a human-entered stage record, never a hiring decision.
  const completed_at = values.status === 'completed' ? (existing.data?.completed_at ?? new Date().toISOString()) : null;
  let updatedAt: string;
  if (existing.data) {
    const result = await client.from('candidate_assessments').update({ ...values, completed_at })
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('application_id', applicationId).eq('stage_id', stageId)
      .eq('id', existing.data.id).eq('updated_at', expectedUpdatedAt!).select('updated_at').maybeSingle();
    if (result.error) return { error: rejected(result.error) ? 'Nie udało się zapisać postępu. Notatka pozostała w formularzu.' : unknownProgress };
    if (!result.data) return { error: conflict };
    updatedAt = result.data.updated_at;
  } else {
    const result = await client.from('candidate_assessments').insert({ company_id: companyId, recruitment_id: recruitmentId, application_id: applicationId, stage_id: stageId, ...values, completed_at })
      .select('updated_at').single();
    if (result.error) {
      if (result.error.code === '23505') return { error: conflict };
      return { error: rejected(result.error) ? 'Nie udało się zapisać postępu. Notatka pozostała w formularzu.' : unknownProgress };
    }
    updatedAt = result.data.updated_at;
  }
  revalidatePath(path(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
  return { saved: true, updatedAt };
}
