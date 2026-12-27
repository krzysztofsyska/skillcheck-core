'use server';
import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed } from '../../../../../lib/action-access';
import { loadBehaviorContext, type BehaviorRoute } from '../../../../../lib/behavior-context';
import { assessmentCenterPairAssignError, parseAssessmentCenterSheetForm } from '../../../../../lib/assessment-center-pair';
import { AC_NOT_SHORTLISTED_TEXT, acNotShortlisted } from '../../../../../lib/assessment-center-session';
import { assessmentCenterPreviewEnabled, assessmentCenterScreensMode } from '../../../../../lib/assessment-center-preview';
import { AC_PACKAGE_MISSING_TEXT, loadAcPackageState } from '../../../../../lib/assessment-center-package';
import { paidPackageRefusal, resolvePaidPackageScreen } from '../../../../../lib/paid-package-screens';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../../../../lib/supabase/database.types';

type Route = BehaviorRoute & { definitionId: string };
export type PairedAssessorActionState = { error?: string; saved?: boolean };
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** SC-016f: production (live sales on) needs the paid package; call after the access check. */
async function packageRefusal(client: SupabaseClient<Database>, companyId: string): Promise<string | null> {
  const screen = await resolvePaidPackageScreen(assessmentCenterScreensMode(), () => loadAcPackageState(client, companyId));
  return screen.allowed ? null : paidPackageRefusal(screen.state, AC_PACKAGE_MISSING_TEXT);
}
function path(route: Route) {
  return `/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/applications/${route.applicationId}/exercises/${route.definitionId}`;
}

export async function assignAssessmentCenterPair(route: Route, _previous: PairedAssessorActionState, form: FormData): Promise<PairedAssessorActionState> {
  if (!assessmentCenterPreviewEnabled()) return { error: 'Arkusze są niedostępne.' };
  const access = await accessForSave(loadBehaviorContext(route));
  // SC-016al (#851): ten formularz ma tylko listy wyboru, więc zdanie nie mówi o wpisanej treści.
  if (!access) return { error: 'Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.' };
  const { client, company, user, canEdit } = access;
  if (!canEdit || company.owner_id !== user.id || !uuid.test(route.definitionId)) return { error: 'Brak dostępu do przypisania asesorów.' };
  const first = form.get('first'), second = form.get('second');
  if (typeof first !== 'string' || typeof second !== 'string' || !uuid.test(first) || !uuid.test(second) || first === second) {
    return { error: 'Wybierz dwie różne osoby z zespołu.' };
  }
  const refusal = await packageRefusal(client, company.id);
  if (refusal) return { error: refusal };
  const result = await client.rpc('ac_assign_pair', { application: route.applicationId, revision: route.definitionId, first_id: first, second_id: second });
  if (result.error) return { error: assessmentCenterPairAssignError(result.error.code, result.error.message) };
  revalidatePath(path(route));
  return { saved: true };
}

export async function submitAssessmentCenterSheet(route: Route, pairId: string, _previous: PairedAssessorActionState, form: FormData): Promise<PairedAssessorActionState> {
  if (!assessmentCenterPreviewEnabled()) return { error: 'Arkusze są niedostępne.' };
  const access = await accessForSave(loadBehaviorContext(route));
  if (!access) return { error: accessReadFailed };
  const { client, canEdit } = access;
  if (!canEdit || !uuid.test(pairId) || !uuid.test(route.definitionId)) return { error: 'Brak dostępu do oceny.' };
  const refusal = await packageRefusal(client, route.companyId);
  if (refusal) return { error: refusal };
  const [revision, pair] = await Promise.all([
    client.from('exercise_definition_entries').select('definition').eq('company_id', route.companyId)
      .eq('recruitment_id', route.recruitmentId).eq('id', route.definitionId).maybeSingle(),
    client.rpc('ac_find_pair', { application: route.applicationId, revision: route.definitionId }),
  ]);
  // SC-016aj (#829): nieudany odczyt to nie inna para; bez odświeżania wpisana treść zostaje.
  if (revision.error || pair.error) return { error: 'Nie zapisano arkusza. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.' };
  if (!revision.data || pair.data !== pairId) return { error: 'Arkusz jest niedostępny. Odśwież stronę.' };
  let sheet;
  try { sheet = parseAssessmentCenterSheetForm(revision.data.definition, form); }
  catch (error) { return { error: error instanceof Error ? error.message : 'Sprawdź oceny i uzasadnienia.' }; }
  const result = await client.rpc('ac_submit_sheet', { pair_id: pairId, sheet });
  if (acNotShortlisted(result.error?.message)) return { error: AC_NOT_SHORTLISTED_TEXT };
  if (result.error) return { error: result.error.code === 'PT409'
    ? 'Nie zmieniono arkusza. Mógł zostać już oddany albo dostęp został wstrzymany. Odśwież stronę, aby sprawdzić zapis.'
    : 'Nie potwierdzono zapisu. Sprawdź dostęp i stan rekrutacji; wpisana treść pozostaje w formularzu.' };
  revalidatePath(path(route));
  return { saved: true };
}
