'use server';
import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed } from '../../../../../../lib/action-access';
import { exerciseContext } from '../../../../../../lib/exercise-context';
import { assessmentCenterPreviewEnabled, assessmentCenterScreensMode } from '../../../../../../lib/assessment-center-preview';
import { loadAcPackageState } from '../../../../../../lib/assessment-center-package';
import { paidPackageRefusal, resolvePaidPackageScreen } from '../../../../../../lib/paid-package-screens';
import { AC_NOT_SHORTLISTED_TEXT, AC_PACKAGE_MISSING_TEXT, acChangeAssessments, acNotShortlisted, acStageTypes, parseAssessmentCenterSession, parseReconciliationForm } from '../../../../../../lib/assessment-center-session';
import { hrbpCaseTemplate } from '../../../../../../lib/assessment-center-session-template';
import { bindMethodToDefinitions } from '../../../../../../lib/method-binding';
import { writeRejected } from '../../../../../../lib/write-result';

/**
 * SC-AC-SESSION (#276) server actions. Every action re-derives the session from the
 * recruitment in the URL, so an id from another recruitment or company is never a
 * target. SQL validates and authorizes again; nothing here decides about a candidate.
 */
export type AcSessionRoute = { companyId: string; recruitmentId: string };
export type AcSessionActionState = { error?: string; saved?: boolean };
type EntryKind = 'first_attempt' | 'feedback' | 'revised_attempt' | 'change_proof' | 'expert_consultation';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const path = (route: AcSessionRoute) => `/dashboard/${route.companyId}/recruitments/${route.recruitmentId}/assessment-center`;
const field = (form: FormData, name: string) => { const value = form.get(name); return typeof value === 'string' ? value : ''; };

// SC-016an (#959): zapis, po którym nie wiadomo, czy baza go przyjęła (zerwane połączenie, 5xx, błąd bez kodu),
// nie może brzmieć jak odmowa. Kody PT4xx z funkcji ac_* to odmowy (transakcja wycofana), a writeRejected ich nie zna.
const refusal = (error: { code?: string | null }) => writeRejected(error) || /^PT4\d\d$/.test(error.code ?? '');
const unknownResult = 'Nie wiemy, czy zapis się udał. Skopiuj tekst, jeśli jest w formularzu, odśwież stronę i sprawdź, co zostało zapisane, zanim spróbujesz ponownie.';
const unknownStages = 'Utworzono sesję, ale nie wiemy, czy wszystkie etapy szablonu zostały dodane. Odśwież stronę i sprawdź, które etapy są w sesji, zanim dodasz brakujące ręcznie.';
// SC-016ao (#972): po wyniku nieznanym chwilowy błąd przed zapisem przy ponowieniu nie może mówić „nie zapisano”,
// bo pierwsza próba mogła się udać. Wtedy zostaje poprzedni tekst.
const afterUnknown = (previous: AcSessionActionState, text: string) =>
  previous.error === unknownResult || previous.error === unknownStages ? previous.error : text;

function failure(error: { code?: string; message?: string }): AcSessionActionState {
  const message = error.message ?? '';
  if (error.code === 'PT402') return { error: AC_PACKAGE_MISSING_TEXT };
  if (error.code === 'PT422') {
    if (message.includes('Coverage plan incomplete')) return { error: 'Plan pokrycia ma lukę: co najmniej jedna kompetencja nie ma etapu, który ją ocenia. Dodaj etap z odpowiednim kryterium.' };
    if (message.includes('Finalist limit reached')) return { error: 'W sesji może być najwyżej 10 finalistów.' };
    if (message.includes('Stage limit reached')) return { error: 'Sesja może mieć najwyżej 8 etapów.' };
    return { error: 'Sesja wymaga co najmniej jednego etapu i jednego finalisty.' };
  }
  if (message.includes('Stage revision already has assessments')) return { error: 'To ćwiczenie ma już przypisanych asesorów poza sesją. Zapisz nową wersję ćwiczenia i wybierz ją jako etap.' };
  if (error.code === 'PT409') return { error: 'Stan sesji zmienił się albo zapis już istnieje. Odśwież stronę i sprawdź, co zostało zapisane.' };
  if (error.code === '22023') return { error: 'Sprawdź wypełnione pola: brakuje wymaganej treści albo jest za krótka.' };
  if (acNotShortlisted(message)) return { error: AC_NOT_SHORTLISTED_TEXT };
  if (message.includes('Session is not open')) return { error: 'Sesja nie jest otwarta. W szkicu i po zamknięciu nie można dodawać ocen, uzgodnień ani zapisów.' };
  if (message.includes('Assessor required')) return { error: 'Ten zapis może dodać tylko asesor przypisany do tego etapu.' };
  if (refusal(error)) return { error: 'Nie zapisano. Sprawdź uprawnienia oraz stan rekrutacji i sesji.' };
  return { error: unknownResult };
}

type Failure = { error: string };
type Base = Awaited<ReturnType<typeof exerciseContext>>;
const saveFailed = 'Nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.';
/** SC-016al (#851): `readFailed` = zdanie przy chwilowym błędzie odczytu; formularze z polem tekstowym podają accessReadFailed. */
async function context(route: AcSessionRoute, ownerOnly: boolean, previous: AcSessionActionState, readFailed = saveFailed): Promise<Failure | { base: Base }> {
  if (!assessmentCenterPreviewEnabled()) return { error: 'Sesje Assessment Center są niedostępne.' };
  const base = await accessForSave(exerciseContext(route.companyId, route.recruitmentId));
  if (!base) return { error: afterUnknown(previous, readFailed) };
  if (!base.canEdit || (ownerOnly && base.company.owner_id !== base.user.id)) return { error: 'Brak dostępu do tej czynności.' };
  // SC-016f: production (live sales on) needs the paid package, checked after the access check.
  const screen = await resolvePaidPackageScreen(assessmentCenterScreensMode(), () => loadAcPackageState(base.client, route.companyId));
  if (!screen.allowed) {
    const text = paidPackageRefusal(screen.state, AC_PACKAGE_MISSING_TEXT);
    // Nieudany odczyt pakietu jest chwilowy; brak pakietu to odmowa z własnym tekstem.
    return { error: screen.state === 'unknown' ? afterUnknown(previous, text) : text };
  }
  return { base };
}
async function sessionOf(route: AcSessionRoute, ownerOnly: boolean, previous: AcSessionActionState, readFailed = saveFailed): Promise<Failure | { base: Base; sessionId: string }> {
  const loaded = await context(route, ownerOnly, previous, readFailed);
  if ('error' in loaded) return loaded;
  const found = await loaded.base.client.rpc('ac_session_find', { recruitment: route.recruitmentId });
  // SC-016ak (#830): błąd odczytu to nie brak sesji.
  if (found.error) return { error: afterUnknown(previous, saveFailed) };
  if (!found.data) return { error: 'Nie znaleziono sesji tej rekrutacji. Odśwież stronę.' };
  return { base: loaded.base, sessionId: found.data };
}
function done(route: AcSessionRoute): AcSessionActionState { revalidatePath(path(route)); return { saved: true }; }

export async function createAcSession(route: AcSessionRoute, previous: AcSessionActionState, form: FormData): Promise<AcSessionActionState> {
  const loaded = await context(route, true, previous, accessReadFailed);
  if ('error' in loaded) return loaded;
  const competencies = field(form, 'competencies').split('\n').map(line => line.trim()).filter(Boolean);
  const result = await loaded.base.client.rpc('ac_session_create', { recruitment: route.recruitmentId, session_title: field(form, 'title'), competencies });
  return result.error ? failure(result.error) : done(route);
}

/**
 * Synthetic HRBP case: four human-authored rubrics saved as exact revisions, then pinned as stages.
 * Every definition saved here is bound to the method version (docs/sc-method-275.md), also when the
 * template stops part-way: the binding runs once, after the last saved definition, and never changes
 * the result shown to the recruiter.
 */
export async function createAcSessionFromTemplate(route: AcSessionRoute, previous: AcSessionActionState, _form: FormData): Promise<AcSessionActionState> {
  const loaded = await context(route, true, previous);
  if ('error' in loaded) return loaded;
  const { client, position } = loaded.base;
  const created = await client.rpc('ac_session_create', { recruitment: route.recruitmentId,
    session_title: hrbpCaseTemplate.title, competencies: hrbpCaseTemplate.plannedCompetencies });
  if (created.error) return failure(created.error);
  if (!created.data) return { error: unknownResult };
  let savedDefinitions = 0;
  // Odmowa bazy zachowuje dotychczasowy tekst; wynik nieznany (np. zerwane połączenie) każe najpierw sprawdzić listę etapów.
  const partial = async (error: { code?: string | null } | null): Promise<AcSessionActionState> => {
    if (savedDefinitions > 0) await bindMethodToDefinitions(client, route.companyId, route.recruitmentId);
    revalidatePath(path(route));
    if (error && refusal(error)) return { error: 'Utworzono sesję, ale nie wszystkie etapy szablonu. Dodaj brakujące etapy ręcznie.' };
    return { error: unknownStages };
  };
  for (const stage of hrbpCaseTemplate.stages) {
    const revision = await client.rpc('save_exercise_definition', { target_recruitment: route.recruitmentId, target_exercise: randomUUID(),
      new_definition: stage.definition, expected_version: 0, expected_position_id: position.id, expected_position_updated_at: position.updated_at });
    if (revision.error || !revision.data) return partial(revision.error);
    savedDefinitions += 1;
    const added = await client.rpc('ac_session_add_stage', { session: created.data, kind: stage.type, stage_title: stage.title,
      revision: revision.data, counterpart: stage.counterpartBrief });
    if (added.error) return partial(added.error);
  }
  await bindMethodToDefinitions(client, route.companyId, route.recruitmentId);
  return done(route);
}

export async function addAcSessionStage(route: AcSessionRoute, previous: AcSessionActionState, form: FormData): Promise<AcSessionActionState> {
  const loaded = await sessionOf(route, true, previous, accessReadFailed);
  if ('error' in loaded) return loaded;
  const kind = field(form, 'kind'), revision = field(form, 'revision');
  if (!acStageTypes.some(([key]) => key === kind) || !uuid.test(revision)) return { error: 'Wybierz rodzaj etapu i ćwiczenie Assessment Center.' };
  const result = await loaded.base.client.rpc('ac_session_add_stage', { session: loaded.sessionId, kind, stage_title: field(form, 'title'),
    revision, counterpart: kind === 'human_simulation' ? field(form, 'counterpart') : null });
  return result.error ? failure(result.error) : done(route);
}

export async function removeLastAcSessionStage(route: AcSessionRoute, previous: AcSessionActionState, _form: FormData): Promise<AcSessionActionState> {
  const loaded = await sessionOf(route, true, previous);
  if ('error' in loaded) return loaded;
  const result = await loaded.base.client.rpc('ac_session_remove_last_stage', { session: loaded.sessionId });
  return result.error ? failure(result.error) : done(route);
}

export async function addAcSessionFinalist(route: AcSessionRoute, previous: AcSessionActionState, form: FormData): Promise<AcSessionActionState> {
  const loaded = await sessionOf(route, true, previous);
  if ('error' in loaded) return loaded;
  const application = field(form, 'application');
  if (!uuid.test(application)) return { error: 'Wybierz osobę z shortlisty.' };
  const result = await loaded.base.client.rpc('ac_session_add_finalist', { session: loaded.sessionId, application });
  return result.error ? failure(result.error) : done(route);
}

export async function removeAcSessionFinalist(route: AcSessionRoute, applicationId: string, previous: AcSessionActionState, _form: FormData): Promise<AcSessionActionState> {
  const loaded = await sessionOf(route, true, previous);
  if ('error' in loaded) return loaded;
  if (!uuid.test(applicationId)) return { error: 'Nieprawidłowy finalista.' };
  const result = await loaded.base.client.rpc('ac_session_remove_finalist', { session: loaded.sessionId, application: applicationId });
  return result.error ? failure(result.error) : done(route);
}

export async function setAcSessionStatus(route: AcSessionRoute, status: 'open' | 'closed', previous: AcSessionActionState, _form: FormData): Promise<AcSessionActionState> {
  const loaded = await sessionOf(route, true, previous);
  if ('error' in loaded) return loaded;
  const result = await loaded.base.client.rpc('ac_session_set_status', { session: loaded.sessionId, next_status: status });
  return result.error ? failure(result.error) : done(route);
}

export async function assignAcSessionPair(route: AcSessionRoute, stageId: string, applicationId: string, previous: AcSessionActionState, form: FormData): Promise<AcSessionActionState> {
  const loaded = await sessionOf(route, true, previous);
  if ('error' in loaded) return loaded;
  const first = field(form, 'first'), second = field(form, 'second');
  if (![stageId, applicationId, first, second].every(id => uuid.test(id)) || first === second) return { error: 'Wybierz dwie różne osoby z zespołu.' };
  const result = await loaded.base.client.rpc('ac_session_assign_pair', { session: loaded.sessionId, stage: stageId, application: applicationId, first_id: first, second_id: second });
  return result.error ? failure(result.error) : done(route);
}

export async function recordAcSessionEntry(route: AcSessionRoute, applicationId: string, stageId: string | null, kind: EntryKind,
  previous: AcSessionActionState, form: FormData): Promise<AcSessionActionState> {
  const loaded = await sessionOf(route, false, previous, accessReadFailed);
  if ('error' in loaded) return loaded;
  if (!uuid.test(applicationId) || (stageId !== null && !uuid.test(stageId))) return { error: 'Nieprawidłowy zapis.' };
  let entry: Record<string, string>;
  if (kind === 'first_attempt' || kind === 'revised_attempt') entry = { work: field(form, 'work') };
  else if (kind === 'feedback') entry = { feedback: field(form, 'feedback') };
  else if (kind === 'expert_consultation') entry = { note: field(form, 'note') };
  else if (kind === 'change_proof') {
    const assessment = field(form, 'assessment');
    if (!acChangeAssessments.some(([key]) => key === assessment)) return { error: 'Wybierz, co pokazuje dowód zmiany.' };
    entry = { changes: field(form, 'changes'), evidence: assessment === 'insufficient_data' ? '' : field(form, 'evidence'), assessment };
  } else return { error: 'Nieprawidłowy zapis.' };
  const result = await loaded.base.client.rpc('ac_session_record_entry', { session: loaded.sessionId, application: applicationId,
    stage: kind === 'expert_consultation' ? null : stageId, entry_kind: kind, entry });
  return result.error ? failure(result.error) : done(route);
}

/** The pair must be a submitted pair of THIS session; the criteria count comes from the session, not the form. */
async function readyPair(route: AcSessionRoute, pairId: string, previous: AcSessionActionState): Promise<Failure | { client: Base['client']; criteria: number }> {
  const loaded = await sessionOf(route, false, previous, accessReadFailed);
  if ('error' in loaded) return loaded;
  if (!uuid.test(pairId)) return { error: 'Nieprawidłowy arkusz.' };
  const read = await loaded.base.client.rpc('ac_session_read', { session: loaded.sessionId });
  if (read.error) return { error: afterUnknown(previous, 'Nie udało się wczytać sesji.') };
  let session;
  try { session = parseAssessmentCenterSession(read.data); } catch { return { error: afterUnknown(previous, 'Nie udało się zweryfikować danych sesji.') }; }
  for (const finalist of session.finalists) {
    const index = finalist.stages.findIndex(stage => stage.pair.state === 'ready' && stage.pair.pairId === pairId);
    if (index >= 0) return { client: loaded.base.client, criteria: session.stages[index].definition.criteria.length };
  }
  return { error: 'Uzgodnienie jest możliwe dopiero po oddaniu obu arkuszy przez asesorów tego etapu.' };
}

export async function recordAcReconciliation(route: AcSessionRoute, pairId: string, previous: AcSessionActionState, form: FormData): Promise<AcSessionActionState> {
  const found = await readyPair(route, pairId, previous);
  if ('error' in found) return found;
  let decisions;
  try { decisions = parseReconciliationForm(found.criteria, form); }
  catch (error) { return { error: error instanceof Error ? error.message : 'Sprawdź uzgodnienie.' }; }
  const result = await found.client.rpc('ac_record_reconciliation', { pair_id: pairId, decisions });
  if (result.error?.code === '22023') return { error: 'Uzgodniona ocena musi być jedną z dwóch oddanych ocen, a rozbieżność można zapisać tylko przy różnych ocenach.' };
  return result.error ? failure(result.error) : done(route);
}

export async function confirmAcReconciliation(route: AcSessionRoute, pairId: string, previous: AcSessionActionState, form: FormData): Promise<AcSessionActionState> {
  const found = await readyPair(route, pairId, previous);
  if ('error' in found) return found;
  const verdict = field(form, 'verdict');
  if (verdict !== 'confirmed' && verdict !== 'disputed') return { error: 'Wybierz: potwierdzam albo nie zgadzam się.' };
  const result = await found.client.rpc('ac_confirm_reconciliation', { pair_id: pairId, verdict, note: verdict === 'disputed' ? field(form, 'note') : null });
  return result.error ? failure(result.error) : done(route);
}
