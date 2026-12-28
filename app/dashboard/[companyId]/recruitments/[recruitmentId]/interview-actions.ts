'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { accessForSave, isLoginRedirect } from '../../../../../lib/action-access';
import { companyAccess } from '../../../../../lib/company-access';
import { noteUnknownResult, parseHumanDecision, parseInterviewNote, parseStageDirection } from '../../../../../lib/interview-decision';
import { step4Client } from '../../../../../lib/step4-database';
import { writeRejected } from '../../../../../lib/write-result';
import type { EditorState } from '../../../../../lib/position-fields';

const route = (company: string, recruitment: string) => `/dashboard/${company}/recruitments/${recruitment}`;
// SC-015p (#881): przekierowanie do logowania i notFound() to wyjątki Next.js, więc idą dalej zamiast na formularz.
const errorMessage = (error: unknown) => {
  unstable_rethrow(error);
  return error instanceof Error ? error.message : 'Sprawdź formularz.';
};
// SC-015m (#843): chwilowy błąd odczytu (także bez kodu) to nie brak wiersza; 22P02 (zły uuid) nie jest chwilowy.
const temporary = (error: { code?: string } | null) => !!error && error.code !== '22P02';
const readFailed = 'Nie zapisano zmian z powodu chwilowego błędu. Spróbuj ponownie.';
const usageFailed = 'Nie udało się sprawdzić historii etapu.';
// SC-015w (#976): po zerwanym połączeniu, odpowiedzi 5xx albo błędzie bez kodu zapis mógł przejść. Odmowa to kod
// z writeRejected albo PT4xx (PT409 ze strażników usuwania danych na etapach i zgłoszeniach): transakcja wycofana.
const refused = (error: { code?: string | null }) => writeRejected(error) || /^PT4\d\d$/.test(error.code ?? '');
const unknownRename = 'Nie wiemy, czy nazwa etapu została zmieniona. Odśwież stronę i sprawdź nazwę na liście „Plan etapów oceny”, zanim spróbujesz ponownie.';
// Ponowienie przesuwa etap drugi raz, jeśli pierwsza próba przeszła.
const unknownReorder = 'Nie wiemy, czy kolejność etapu została zmieniona. Odśwież stronę i sprawdź kolejność na liście „Plan etapów oceny”, zanim spróbujesz ponownie. Ponowne kliknięcie może przesunąć etap o dwie pozycje.';
const unknownRemove = 'Nie wiemy, czy etap został usunięty. Odśwież stronę i sprawdź, czy jest na liście „Plan etapów oceny”, zanim spróbujesz ponownie.';
const unknownMove = 'Nie wiemy, czy kandydat został przesunięty. Odśwież stronę i sprawdź „Aktualny etap”, zanim spróbujesz ponownie.';
// Baza dopisuje każdą decyzję do historii, także taką samą, więc ponowienie dałoby drugi wpis.
const unknownDecision = 'Nie wiemy, czy decyzja została zapisana. Skopiuj uzasadnienie, bo odświeżenie strony je usunie. '
  + 'Potem odśwież stronę i sprawdź „Historia decyzji”, zanim spróbujesz ponownie.';
// Ponowienie po wyniku nieznanym, przerwane przed zapisem chwilowym błędem odczytu, nie może mówić, że nic nie zapisano.
const failure = (error: unknown, state: EditorState, unknown: string) => {
  const text = errorMessage(error);
  return { error: state.error === unknown && (text === readFailed || text === usageFailed) ? unknown : text };
};
const noteSessionExpired = 'Sesja wygasła. Notatka nie jest zapisana, ale zostaje w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, wróć tutaj i kliknij „Zapisz status etapu”.';
const noteNoAccess = 'Nie masz już dostępu do tej firmy. Notatka nie jest zapisana, ale zostaje w formularzu. '
  + 'Skopiuj ją, zanim opuścisz stronę.';
const digest = (error: unknown) => String((error as { digest?: unknown } | null)?.digest);

async function editor(companyId: string, recruitmentId: string) {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) throw new Error(readFailed);
  if (!access.canEdit) throw new Error('Masz dostęp tylko do odczytu.');
  const { data, error } = await access.client.from('recruitments').select('id')
    .eq('company_id', companyId).eq('id', recruitmentId).maybeSingle();
  if (temporary(error)) throw new Error(readFailed);
  if (error || !data) throw new Error('Nie znaleziono rekrutacji w tej firmie.');
  return access.client;
}

export async function renameRecruitmentStage(companyId: string, recruitmentId: string, stageId: string,
  state: EditorState, form: FormData): Promise<EditorState> {
  try {
    const name = form.get('name');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 200) throw new Error('Podaj nazwę etapu do 200 znaków.');
    const client = step4Client(await editor(companyId, recruitmentId));
    const { data, error } = await client.from('assessment_stages').update({ name: name.trim() })
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', stageId).select('id').maybeSingle();
    if (error && !refused(error)) throw new Error(unknownRename);
    if (error || !data) throw new Error('Nie udało się zmienić nazwy etapu.');
    revalidatePath(route(companyId, recruitmentId));
    return { saved: true };
  } catch (error) { return failure(error, state, unknownRename); }
}

export async function reorderRecruitmentStage(companyId: string, recruitmentId: string, stageId: string,
  direction: -1 | 1, state: EditorState, _form: FormData): Promise<EditorState> {
  try {
    const client = step4Client(await editor(companyId, recruitmentId));
    const { error } = await client.rpc('move_assessment_stage', {
      target_company: companyId, target_recruitment: recruitmentId, target_stage: stageId,
      move_direction: parseStageDirection(direction),
    });
    if (error && !refused(error)) throw new Error(unknownReorder);
    if (error) throw new Error('Nie udało się zmienić kolejności etapu.');
    revalidatePath(route(companyId, recruitmentId));
    return { saved: true };
  } catch (error) { return failure(error, state, unknownReorder); }
}

export async function removeUnusedRecruitmentStage(companyId: string, recruitmentId: string, stageId: string,
  state: EditorState, _form: FormData): Promise<EditorState> {
  try {
    const client = step4Client(await editor(companyId, recruitmentId));
    const { count, error: usageError } = await client.from('candidate_assessments')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('stage_id', stageId);
    if (usageError) throw new Error(usageFailed);
    if (count) throw new Error('Nie można usunąć etapu używanego w ocenach.');
    // DB FKs also protect past stage events and current application-stage assignments.
    const { data, error } = await client.from('assessment_stages').delete()
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', stageId).select('id').maybeSingle();
    if (error && !refused(error)) throw new Error(unknownRemove);
    if (error || !data) throw new Error('Etap jest używany lub nie istnieje. Nie został usunięty.');
    revalidatePath(route(companyId, recruitmentId));
    return { saved: true };
  } catch (error) { return failure(error, state, unknownRemove); }
}

export async function moveCandidateStage(companyId: string, recruitmentId: string, applicationId: string,
  state: EditorState, form: FormData): Promise<EditorState> {
  try {
    const stage = form.get('stageId');
    if (typeof stage !== 'string') throw new Error('Wybierz etap.');
    const client = step4Client(await editor(companyId, recruitmentId));
    const { error } = await client.rpc('move_application_stage', {
      target_company: companyId, target_recruitment: recruitmentId,
      target_application: applicationId, target_stage: stage || null,
    });
    if (error && !refused(error)) throw new Error(unknownMove);
    if (error) throw new Error('Przesunięcie kandydata nie powiodło się.');
    revalidatePath(route(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
    return { saved: true };
  } catch (error) { return failure(error, state, unknownMove); }
}

export async function saveHumanDecision(companyId: string, recruitmentId: string, applicationId: string,
  state: EditorState, form: FormData): Promise<EditorState> {
  try {
    // Never invoked by AI, automatic transitions, the page loader or a default.
    // Only the explicit, user-submitted decision form calls this server action.
    const { decision, reason } = parseHumanDecision(form.get('decision'), form.get('reason'));
    const client = step4Client(await editor(companyId, recruitmentId));
    const { error } = await client.rpc('set_application_human_decision', {
      target_company: companyId, target_recruitment: recruitmentId,
      target_application: applicationId, requested_decision: decision, justification: reason,
    });
    if (error && !refused(error)) throw new Error(unknownDecision);
    if (error) throw new Error('Nie zapisano decyzji. Sprawdź dane i uprawnienia.');
    revalidatePath(route(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
    return { saved: true };
  } catch (error) { return failure(error, state, unknownDecision); }
}

export type NoteSaveResult = { saved?: boolean; updatedAt?: string; error?: string };
export async function autosaveInterviewNote(companyId: string, recruitmentId: string, applicationId: string,
  stageId: string, text: string, expectedUpdatedAt: string | null): Promise<NoteSaveResult> {
  try {
    const notes = parseInterviewNote(text);
    const client = step4Client(await editor(companyId, recruitmentId));
    const [application, stage] = await Promise.all([
      client.from('applications').select('id').eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', applicationId).maybeSingle(),
      client.from('assessment_stages').select('id').eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', stageId).maybeSingle(),
    ]);
    if (temporary(application.error) || temporary(stage.error)) throw new Error(readFailed);
    if (application.error || stage.error || !application.data || !stage.data) throw new Error('Nie znaleziono etapu ani zgłoszenia.');
    const current = await client.from('candidate_assessments').select('id,updated_at,status')
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('application_id', applicationId).eq('stage_id', stageId).maybeSingle();
    if (current.error) throw new Error('Nie można sprawdzić wersji notatki.');
    if ((current.data?.updated_at ?? null) !== expectedUpdatedAt)
      throw new Error('Notatka zmieniła się w innym oknie. Odśwież przed nadpisaniem.');
    // Same rule as the status form: a completed or skipped stage keeps its note.
    if (!notes && current.data && ['completed', 'skipped'].includes(current.data.status))
      throw new Error('Zakończony lub pominięty etap wymaga notatki. Wpisz obserwacje albo powód pominięcia.');
    const write = current.data
      ? await client.from('candidate_assessments').update({ notes }).eq('company_id', companyId).eq('recruitment_id', recruitmentId)
          .eq('application_id', applicationId).eq('stage_id', stageId).eq('id', current.data.id)
          .eq('updated_at', expectedUpdatedAt!).select('updated_at').maybeSingle()
      : await client.from('candidate_assessments').insert({
          company_id: companyId, recruitment_id: recruitmentId, application_id: applicationId, stage_id: stageId, notes,
        }).select('updated_at').maybeSingle();
    // SC-015t (#949): kod z bazy (rollback, odrzucenie, 57014) = notatki nie ma; brak kodu = nie wiadomo.
    const answered = !!write.error?.code && (/^(22|23|42|55|P0)\w{3}$/.test(write.error.code) || write.error.code === '57014');
    if (write.error && !answered) throw new Error(noteUnknownResult);
    if (write.error || !write.data) throw new Error('Nie zapisano notatki; odśwież i sprawdź konflikt.');
    revalidatePath(route(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
    return { saved: true, updatedAt: write.data.updated_at };
  } catch (error) {
    // Autozapis działa w tle: przejście do logowania zabrałoby notatkę, której jeszcze nie zapisano,
    // a notFound() odrzuciłoby wywołanie bez żadnego komunikatu na stronie.
    if (isLoginRedirect(error)) return { error: noteSessionExpired };
    if (digest(error) === 'NEXT_HTTP_ERROR_FALLBACK;404') return { error: noteNoAccess };
    return { error: errorMessage(error) };
  }
}
