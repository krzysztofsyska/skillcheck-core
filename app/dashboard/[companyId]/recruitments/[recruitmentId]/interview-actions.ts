'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { accessForSave, isLoginRedirect } from '../../../../../lib/action-access';
import { companyAccess } from '../../../../../lib/company-access';
import { noteUnknownResult, parseHumanDecision, parseInterviewNote, parseStageDirection } from '../../../../../lib/interview-decision';
import { step4Client, type OpenedDecision, type OpenedStage } from '../../../../../lib/step4-database';
import { afterUnknown, checkDecision, checkMove, readOnly, retryRefused, unknownDecision, unknownMove, writeRejected, type EditorState, type VersionedEditorState } from '../../../../../lib/write-result';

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
// SC-015y (#995): `check` mówi, gdzie sprawdzić wynik. Kończy komunikat o nieznanym wyniku i każdy późniejszy nieudany wynik.
const checkRename = 'Odśwież stronę i sprawdź nazwę na liście „Plan etapów oceny”, zanim spróbujesz ponownie.';
const unknownRename = `Nie wiemy, czy nazwa etapu została zmieniona. ${checkRename}`;
// Ponowienie przesuwa etap drugi raz, jeśli pierwsza próba przeszła.
const checkReorder = 'Odśwież stronę i sprawdź kolejność na liście „Plan etapów oceny”, zanim spróbujesz ponownie. Ponowne kliknięcie może przesunąć etap o dwie pozycje.';
const unknownReorder = `Nie wiemy, czy kolejność etapu została zmieniona. ${checkReorder}`;
const checkRemove = 'Odśwież stronę i sprawdź, czy etap jest na liście „Plan etapów oceny”, zanim spróbujesz ponownie.';
const unknownRemove = 'Nie wiemy, czy etap został usunięty. Odśwież stronę i sprawdź, czy jest na liście „Plan etapów oceny”, zanim spróbujesz ponownie.';
// Brak wiersza przy ponowieniu może znaczyć, że etap usunęła pierwsza próba.
const retryNotRemoved = 'Ta ponowna próba nie usunęła etapu.';
const viewerOnly = 'Masz dostęp tylko do odczytu.';
// Po wyniku nieznanym stan niesie `unknown` aż do udanego zapisu, a błąd odczytu przed zapisem nie może mówić, że nic nie zapisano.
const failure = (error: unknown, state: EditorState, unknown: string, check: string): EditorState => {
  const text = errorMessage(error);
  if (state.unknown && (text === readFailed || text === usageFailed)) return { error: unknown, unknown: true };
  return text === viewerOnly ? readOnly(state) : afterUnknown(state, text, check);
};
const noteSessionExpired = 'Sesja wygasła. Notatka nie jest zapisana, ale zostaje w formularzu. '
  + 'Zaloguj się w innej karcie przeglądarki, wróć tutaj i kliknij „Zapisz status etapu”.';
const noteNoAccess = 'Nie masz już dostępu do tej firmy. Notatka nie jest zapisana, ale zostaje w formularzu. '
  + 'Skopiuj ją, zanim opuścisz stronę.';
const digest = (error: unknown) => String((error as { digest?: unknown } | null)?.digest);

async function editorAccess(companyId: string, recruitmentId: string) {
  const access = await accessForSave(companyAccess(companyId));
  if (!access) throw new Error(readFailed);
  if (!access.canEdit) throw new Error(viewerOnly);
  const { data, error } = await access.client.from('recruitments').select('id')
    .eq('company_id', companyId).eq('id', recruitmentId).maybeSingle();
  if (temporary(error)) throw new Error(readFailed);
  if (error || !data) throw new Error('Nie znaleziono rekrutacji w tej firmie.');
  return access;
}
const editor = async (companyId: string, recruitmentId: string) => (await editorAccess(companyId, recruitmentId)).client;

export async function renameRecruitmentStage(companyId: string, recruitmentId: string, stageId: string,
  state: EditorState, form: FormData): Promise<EditorState> {
  try {
    const name = form.get('name');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 200) throw new Error('Podaj nazwę etapu do 200 znaków.');
    const client = step4Client(await editor(companyId, recruitmentId));
    const { data, error } = await client.from('assessment_stages').update({ name: name.trim() })
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', stageId).select('id').maybeSingle();
    if (error && !refused(error)) return { error: unknownRename, unknown: true };
    if (error || !data) throw new Error(state.unknown ? retryRefused : 'Nie udało się zmienić nazwy etapu.');
    revalidatePath(route(companyId, recruitmentId));
    return { saved: true };
  } catch (error) { return failure(error, state, unknownRename, checkRename); }
}

export async function reorderRecruitmentStage(companyId: string, recruitmentId: string, stageId: string,
  direction: -1 | 1, state: EditorState, _form: FormData): Promise<EditorState> {
  try {
    const client = step4Client(await editor(companyId, recruitmentId));
    const { error } = await client.rpc('move_assessment_stage', {
      target_company: companyId, target_recruitment: recruitmentId, target_stage: stageId,
      move_direction: parseStageDirection(direction),
    });
    if (error && !refused(error)) return { error: unknownReorder, unknown: true };
    if (error) throw new Error(state.unknown ? retryRefused : 'Nie udało się zmienić kolejności etapu.');
    revalidatePath(route(companyId, recruitmentId));
    return { saved: true };
  } catch (error) { return failure(error, state, unknownReorder, checkReorder); }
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
    if (error && !refused(error)) return { error: unknownRemove, unknown: true };
    if (error || !data) throw new Error(state.unknown ? retryNotRemoved : 'Etap jest używany lub nie istnieje. Nie został usunięty.');
    revalidatePath(route(companyId, recruitmentId));
    return { saved: true };
  } catch (error) { return failure(error, state, unknownRemove, checkRemove); }
}

// SC-015aa (#1130): `opened` to etap albo decyzja oraz ostatni wpis historii, które pokazywała strona, gdy zaczął się formularz.
// Jeśli od tego czasu coś się zmieniło, nic nie zapisujemy. Ponowienie po zgubionej odpowiedzi rozpoznajemy po ostatnim
// wpisie: ta sama osoba i dokładnie ta sama treść to jej własny zapis, więc nie dopisujemy go drugi raz.
// Między tym odczytem a zapisem zostaje krótka chwila, w której zmiana z innego okna nie zostanie zauważona: funkcje bazy
// nie przyjmują oczekiwanej wersji. Historia zachowuje wtedy oba wpisy.
const applicationMissing = 'Nie znaleziono zgłoszenia w tej rekrutacji. Nic nie zapisano.';

// The RPC succeeded, so failure to read back its history must not be reported as a failed write.
// Advance the form only if the matching own event immediately follows the previously observed one.
// In particular, if another event intervened (even an identical decision from the same account),
// this evidence is insufficient; leave the form's opened version frozen.
async function confirmedWrittenEvent<T extends { id: string }>(
  read: () => PromiseLike<{ data: T[] | null; error: unknown }>, previousId: string | null, matches: (event: T) => boolean,
): Promise<T | undefined> {
  try {
    const { data, error } = await read();
    if (error || !data?.length) return;
    const [event, previous] = data;
    if (event.id !== previousId && (previous?.id ?? null) === previousId && matches(event)) return event;
  } catch { /* The write is confirmed; only its history version is unavailable. */ }
}


export async function moveCandidateStage(companyId: string, recruitmentId: string, applicationId: string,
  opened: OpenedStage, state: EditorState, form: FormData): Promise<VersionedEditorState<OpenedStage>> {
  try {
    const stage = form.get('stageId');
    if (typeof stage !== 'string') throw new Error('Wybierz etap.');
    const access = await editorAccess(companyId, recruitmentId), client = step4Client(access.client);
    const history = () => client.from('application_stage_events').select('id,to_stage_id,actor_id')
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('application_id', applicationId)
      .order('created_at', { ascending: false });
    const [application, latest] = await Promise.all([
      client.from('applications').select('current_stage_id')
        .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', applicationId).maybeSingle(),
      history().limit(1).maybeSingle(),
    ]);
    if (temporary(application.error) || temporary(latest.error)) throw new Error(readFailed);
    if (application.error || latest.error || !application.data) throw new Error(applicationMissing);
    const current = application.data.current_stage_id ?? null, event = latest.data;
    if (current !== opened?.stageId || (event?.id ?? null) !== opened.eventId) {
      const own = !!event && event.id !== opened?.eventId && event.actor_id === access.user.id;
      if (own && event.to_stage_id === (stage || null) && current === event.to_stage_id) {
        revalidatePath(route(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
        return { saved: true, savedVersion: { stageId: event.to_stage_id, eventId: event.id } };
      }
      throw new Error(`${own ? 'Po otwarciu tej strony etap kandydata zmieniono z Twojego konta.' : 'Etap kandydata zmienił się po otwarciu tej strony.'} `
        + `${state.unknown ? retryRefused : 'Kandydat nie został przesunięty.'} Twój wybór pozostał w formularzu. `
        + 'Otwórz tę stronę w nowej karcie, porównaj „Aktualny etap” ze swoim wyborem i w nowej karcie przesuń kandydata, jeśli nadal trzeba.');
    }
    const { error } = await client.rpc('move_application_stage', {
      target_company: companyId, target_recruitment: recruitmentId,
      target_application: applicationId, target_stage: stage || null,
    });
    if (error && !refused(error)) return { error: unknownMove, unknown: true };
    if (error) throw new Error(state.unknown ? retryRefused : 'Przesunięcie kandydata nie powiodło się.');
    // Selecting the current stage does not create an audit event.
    const written = current !== (stage || null) ? await confirmedWrittenEvent(
      () => history().limit(2), event?.id ?? null,
      item => item.actor_id === access.user.id && item.to_stage_id === (stage || null),
    ) : undefined;
    revalidatePath(route(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
    return written ? { saved: true, savedVersion: { stageId: written.to_stage_id, eventId: written.id } } : { saved: true };
  } catch (error) { return failure(error, state, unknownMove, checkMove); }
}

export async function saveHumanDecision(companyId: string, recruitmentId: string, applicationId: string,
  opened: OpenedDecision, state: EditorState, form: FormData): Promise<VersionedEditorState<OpenedDecision>> {
  try {
    // Never invoked by AI, automatic transitions, the page loader or a default.
    // Only the explicit, user-submitted decision form calls this server action.
    const { decision, reason } = parseHumanDecision(form.get('decision'), form.get('reason'));
    const access = await editorAccess(companyId, recruitmentId), client = step4Client(access.client);
    const history = () => client.from('application_decision_events').select('id,new_decision,reason,actor_id')
      .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('application_id', applicationId)
      .order('created_at', { ascending: false });
    const [application, latest] = await Promise.all([
      client.from('applications').select('human_decision,human_decision_reason')
        .eq('company_id', companyId).eq('recruitment_id', recruitmentId).eq('id', applicationId).maybeSingle(),
      history().limit(1).maybeSingle(),
    ]);
    if (temporary(application.error) || temporary(latest.error)) throw new Error(readFailed);
    if (application.error || latest.error || !application.data) throw new Error(applicationMissing);
    const current = application.data.human_decision ?? null, currentReason = application.data.human_decision_reason ?? null, event = latest.data;
    if (current !== opened?.decision || currentReason !== opened.reason || (event?.id ?? null) !== opened.eventId) {
      const own = !!event && event.id !== opened?.eventId && event.actor_id === access.user.id;
      if (own && event.new_decision === decision && event.reason === reason && current === decision && currentReason === reason) {
        revalidatePath(route(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
        return { saved: true, savedVersion: { decision: event.new_decision, reason: event.reason, eventId: event.id } };
      }
      throw new Error(`${own ? 'Po otwarciu tej strony zapisano już decyzję z Twojego konta.' : 'Decyzja o tym kandydacie zmieniła się po otwarciu tej strony.'} `
        + `${state.unknown ? retryRefused : 'Twoja decyzja nie została zapisana.'} Wybór i uzasadnienie pozostały w formularzu. `
        + 'Otwórz tę stronę w nowej karcie, porównaj aktualną decyzję i „Historia decyzji” ze swoim tekstem i w nowej karcie zapisz decyzję, jeśli nadal trzeba.');
    }
    const { error } = await client.rpc('set_application_human_decision', {
      target_company: companyId, target_recruitment: recruitmentId,
      target_application: applicationId, requested_decision: decision, justification: reason,
    });
    if (error && !refused(error)) return { error: unknownDecision, unknown: true };
    if (error) throw new Error(state.unknown ? retryRefused : 'Nie zapisano decyzji. Sprawdź dane i uprawnienia.');
    const written = await confirmedWrittenEvent(
      () => history().limit(2), event?.id ?? null,
      item => item.actor_id === access.user.id && item.new_decision === decision && item.reason === reason,
    );
    revalidatePath(route(companyId, recruitmentId) + `/applications/${applicationId}/assessments`);
    return written ? { saved: true, savedVersion: { decision: written.new_decision, reason: written.reason, eventId: written.id } } : { saved: true };
  } catch (error) { return failure(error, state, unknownDecision, checkDecision); }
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
