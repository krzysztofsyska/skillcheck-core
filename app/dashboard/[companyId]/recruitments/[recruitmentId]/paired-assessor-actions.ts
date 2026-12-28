'use server';
import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed } from '../../../../../lib/action-access';
import { loadBehaviorContext, type BehaviorRoute } from '../../../../../lib/behavior-context';
import { assessmentCenterPairAssignError, parseAssessmentCenterSheetForm } from '../../../../../lib/assessment-center-pair';
import { AC_NOT_SHORTLISTED_TEXT, acNotShortlisted } from '../../../../../lib/assessment-center-session';
import { assessmentCenterPreviewEnabled, assessmentCenterScreensMode } from '../../../../../lib/assessment-center-preview';
import { AC_PACKAGE_MISSING_TEXT, loadAcPackageState } from '../../../../../lib/assessment-center-package';
import { paidPackageRefusal, resolvePaidPackageScreen } from '../../../../../lib/paid-package-screens';
import { afterUnknown, retryRefused, writeRejected, type EditorState } from '../../../../../lib/write-result';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../../../../lib/supabase/database.types';

type Route = BehaviorRoute & { definitionId: string };
export type PairedAssessorActionState = EditorState;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** SC-016f: production (live sales on) needs the paid package; call after the access check. */
async function packageRefusal(client: SupabaseClient<Database>, companyId: string): Promise<{ text: string; temporary: boolean } | null> {
  const screen = await resolvePaidPackageScreen(assessmentCenterScreensMode(), () => loadAcPackageState(client, companyId));
  return screen.allowed ? null : { text: paidPackageRefusal(screen.state, AC_PACKAGE_MISSING_TEXT), temporary: screen.state === 'unknown' };
}
function path(route: Route) {
  return `/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}/exercises/${route.definitionId}`;
}

// SC-016aq (#1010): odmowa to kod z writeRejected, PT4xx z funkcji ac_*, wycofana transakcja albo brak funkcji w bazie.
// Po każdej innej odpowiedzi nie wiadomo, czy baza przyjęła zapis.
const refused = (code?: string) => writeRejected({ code }) || /^(PT4\d\d|40001|40P01|PGRST202)$/.test(code ?? '');
/** Odpowiedzi jednego formularza. `unknown` z poprzedniego stanu przechodzi przez każdą z nich aż do udanego zapisu. */
function replies(state: PairedAssessorActionState, question: string, check: string) {
  const unknown: EditorState = { error: `${question} ${check}`, unknown: true };
  /** Brak dostępu albo pakietu: strona nie pokaże arkuszy, więc bez rady, co na niej sprawdzić. */
  const bare = (text: string): EditorState => ({ error: text, ...(state.unknown && { unknown: true as const }) });
  /** Chwilowy błąd przed zapisem przy ponowieniu nie może mówić „nie zapisano”. */
  const interrupted = (text: string): EditorState => state.unknown ? unknown : { error: text };
  return {
    unknown, bare, interrupted,
    invalid: (text: string) => afterUnknown(state, text, check),
    rejected: (text: string) => afterUnknown(state, state.unknown ? retryRefused : text, check),
    noPackage: ({ text, temporary }: { text: string; temporary: boolean }) => temporary ? interrupted(text) : bare(text),
  };
}
// Rady mówią tylko o formularzu tej osoby, nigdy o arkuszu drugiego asesora.
const checkPair = 'Odśwież stronę i sprawdź, czy nadal jest na niej formularz „Przypisz dwie osoby”, zanim spróbujesz ponownie.';
const checkSheet = 'Skopiuj wpisany tekst, odśwież stronę i sprawdź, czy nadal jest na niej formularz „Twój niezależny arkusz”, zanim spróbujesz ponownie.';

export async function assignAssessmentCenterPair(route: Route, previous: PairedAssessorActionState, form: FormData): Promise<PairedAssessorActionState> {
  const say = replies(previous, 'Nie wiemy, czy asesorzy zostali przypisani.', checkPair);
  if (!assessmentCenterPreviewEnabled()) return say.bare('Arkusze są niedostępne.');
  const access = await accessForSave(loadBehaviorContext(route));
  // SC-016al (#851): ten formularz ma tylko listy wyboru, więc zdanie nie mówi o wpisanej treści.
  if (!access) return say.interrupted('Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.');
  const { client, company, user, canEdit } = access;
  if (!canEdit || company.owner_id !== user.id || !uuid.test(route.definitionId)) return say.bare('Brak dostępu do przypisania asesorów.');
  const first = form.get('first'), second = form.get('second');
  if (typeof first !== 'string' || typeof second !== 'string' || !uuid.test(first) || !uuid.test(second) || first === second) {
    return say.invalid('Wybierz dwie różne osoby z zespołu.');
  }
  const refusal = await packageRefusal(client, company.id);
  if (refusal) return say.noPackage(refusal);
  const result = await client.rpc('ac_assign_pair', { application: route.applicationId, revision: route.definitionId, first_id: first, second_id: second });
  if (result.error) {
    const { code, message } = result.error;
    if (!refused(code)) return say.unknown;
    const text = assessmentCenterPairAssignError(code, message);
    return code === 'PT402' ? say.bare(text) : acNotShortlisted(message) ? say.invalid(text) : say.rejected(text);
  }
  // Funkcja zawsze zwraca identyfikator pary albo zgłasza błąd, więc odpowiedź bez niego też nie mówi, co się stało.
  if (!result.data) return say.unknown;
  revalidatePath(path(route));
  return { saved: true };
}

export async function submitAssessmentCenterSheet(route: Route, pairId: string, previous: PairedAssessorActionState, form: FormData): Promise<PairedAssessorActionState> {
  const say = replies(previous, 'Nie wiemy, czy arkusz został oddany.', checkSheet);
  if (!assessmentCenterPreviewEnabled()) return say.bare('Arkusze są niedostępne.');
  const access = await accessForSave(loadBehaviorContext(route));
  if (!access) return say.interrupted(accessReadFailed);
  const { client, canEdit } = access;
  if (!canEdit || !uuid.test(pairId) || !uuid.test(route.definitionId)) return say.bare('Brak dostępu do oceny.');
  const refusal = await packageRefusal(client, route.companyId);
  if (refusal) return say.noPackage(refusal);
  const [revision, pair] = await Promise.all([
    client.from('exercise_definition_entries').select('definition').eq('company_id', route.companyId)
      .eq('recruitment_id', route.recruitmentId).eq('id', route.definitionId).maybeSingle(),
    client.rpc('ac_find_pair', { application: route.applicationId, revision: route.definitionId }),
  ]);
  // SC-016aj (#829): nieudany odczyt to nie inna para; bez odświeżania wpisana treść zostaje.
  if (revision.error || pair.error) return say.interrupted('Nie zapisano arkusza. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.');
  if (!revision.data || pair.data !== pairId) return say.invalid('Arkusz jest niedostępny. Odśwież stronę.');
  let sheet;
  try { sheet = parseAssessmentCenterSheetForm(revision.data.definition, form); }
  catch (error) { return say.invalid(error instanceof Error ? error.message : 'Sprawdź oceny i uzasadnienia.'); }
  const result = await client.rpc('ac_submit_sheet', { pair_id: pairId, sheet });
  if (acNotShortlisted(result.error?.message)) return say.invalid(AC_NOT_SHORTLISTED_TEXT);
  if (result.error && !refused(result.error.code)) return say.unknown;
  if (result.error) return say.rejected(result.error.code === 'PT409'
    ? 'Nie zmieniono arkusza. Mógł zostać już oddany albo dostęp został wstrzymany. Odśwież stronę, aby sprawdzić zapis.'
    : 'Nie potwierdzono zapisu. Sprawdź dostęp i stan rekrutacji; wpisana treść pozostaje w formularzu.');
  revalidatePath(path(route));
  return { saved: true };
}
