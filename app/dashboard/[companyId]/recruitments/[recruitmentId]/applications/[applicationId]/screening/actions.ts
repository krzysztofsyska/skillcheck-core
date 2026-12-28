'use server';

import { revalidatePath } from 'next/cache';
import { accessForSave, accessReadFailed } from '../../../../../../../../lib/action-access';
import { verifySnapshotQuotes } from '../../../../../../../../lib/screening-evidence';
import { companyAccess } from '../../../../../../../../lib/company-access';
import { loadScreeningContext, runScreeningCommand, ScreeningCommandError, ScreeningNotFoundError } from '../../../../../../../../lib/screening-flow';
import { dispatchScreeningWorker, screeningAiUserEnabled } from '../../../../../../../../lib/screening-dispatch';
import { analysisUnknown, checkAnalysis, checkReview, evidenceReviewError, isUuid, readScreeningReview, screeningPath, type ScreeningFormState, type ScreeningRoute } from '../../../../../../../../lib/screening-ui';
import { shortlistCheck, shortlistFailure, shortlistUnknown } from '../../../../../../../../lib/screening-shortlist';
import { afterUnknown, retryRefused, writeRejected } from '../../../../../../../../lib/write-result';

// SC-005am (#977): „nie zapisano” tylko przy kodzie odmowy (także PT4xx z funkcji w bazie); inaczej zapis mógł przejść.
const refusal = (error: { code?: string | null }) => writeRejected(error) || /^PT4\d\d$/.test(error.code ?? '');
const unknownReview = `Nie wiemy, czy przegląd został zapisany. ${checkReview}`;
const checkRow = 'Skopiuj notatkę i poprawki, jeśli są w formularzu, odśwież stronę i sprawdź w tym wierszu kolumnę „Status człowieka”, zanim spróbujesz ponownie.';
const unknownRow = `Nie wiemy, czy zmiana w wierszu została zapisana. ${checkRow}`;
// SC-005ao (#996): po wyniku nieznanym stan niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu.
// refused: odmowa albo błędne dane (later: tekst po wyniku nieznanym); unread: chwilowy błąd odczytu.
const failures = (state: ScreeningFormState, unknown: string, check: string) => ({
  refused: (text: string, later = text): ScreeningFormState => afterUnknown(state, state.unknown ? later : text, check),
  unread: (text: string): ScreeningFormState => state.unknown ? { error: unknown, unknown: true } : { error: text },
});

// SC-005as (#1039): nieudane zlecenie analizy; po wyniku nieznanym także brak limitu i odmowy przypominają o wcześniejszej próbie.
const analysisFailures = (state: ScreeningFormState) => failures(state, analysisUnknown, checkAnalysis);
function analysisFailure(state: ScreeningFormState, error: unknown, fallback: string): ScreeningFormState {
  const { refused, unread } = analysisFailures(state);
  const text = error instanceof Error ? error.message : fallback;
  if (!(error instanceof ScreeningCommandError)) return refused(text);
  if (error.kind === 'unknown') return { error: analysisUnknown, unknown: true };
  return error.kind === 'unread' ? unread(text) : refused(text, retryRefused);
}

export async function startAnalysis(route: ScreeningRoute, previous: ScreeningFormState, form: FormData): Promise<ScreeningFormState> {
  const access = await accessForSave(companyAccess(route.companyId));
  if (!access) return analysisFailures(previous).unread('Nie rozpoczęto analizy z powodu chwilowego błędu. Spróbuj ponownie.');
  const { client, canEdit } = access;
  try {
    const state = await runScreeningCommand({ client, canEdit, route, enabled: screeningAiUserEnabled(), command: 'start', upgrade: form.get('upgrade') === 'evidence', idempotencyKey: String(form.get('requestId') ?? ''), dispatch: dispatchScreeningWorker });
    revalidatePath(screeningPath(route));
    return state;
  } catch (error) { return analysisFailure(previous, error, 'Nie udało się rozpocząć analizy.'); }
}

export async function retryAnalysis(route: ScreeningRoute, analysisId: string, previous: ScreeningFormState, form: FormData): Promise<ScreeningFormState> {
  const access = await accessForSave(companyAccess(route.companyId));
  if (!access) return analysisFailures(previous).unread('Nie ponowiono analizy z powodu chwilowego błędu. Spróbuj ponownie.');
  const { client, canEdit } = access;
  try {
    const state = await runScreeningCommand({ client, canEdit, route, enabled: screeningAiUserEnabled(), command: 'retry', analysisId, idempotencyKey: String(form.get('requestId') ?? ''), dispatch: dispatchScreeningWorker });
    revalidatePath(screeningPath(route));
    return state;
  } catch (error) { return analysisFailure(previous, error, 'Nie udało się ponowić analizy.'); }
}

export async function reviewAnalysis(route: ScreeningRoute, analysisId: string, state: ScreeningFormState, form: FormData): Promise<ScreeningFormState> {
  const { refused, unread } = failures(state, unknownReview, checkReview);
  const access = await accessForSave(companyAccess(route.companyId));
  if (!access) return unread(accessReadFailed);
  const { client, canEdit } = access;
  if (!canEdit) return refused('Masz dostęp tylko do odczytu.');
  if (!isUuid(analysisId)) return refused('Nie znaleziono analizy.');
  try { await loadScreeningContext(client, route); }
  catch (error) { return error instanceof ScreeningNotFoundError ? refused('Nie znaleziono zgłoszenia.') : unread('Nie zapisano przeglądu z powodu chwilowego błędu. Spróbuj ponownie.'); }
  const analysis = await client.from('screening_analysis_versions').select('id,execution_status,input_cv_text_snapshot,stale_at').eq('company_id', route.companyId).eq('recruitment_id', route.recruitmentId).eq('application_id', route.applicationId).eq('id', analysisId).maybeSingle();
  // SC-005u (#834): błąd odczytu to nie brak ani zastąpienie wiersza.
  if (analysis.error) return unread('Nie zapisano przeglądu z powodu chwilowego błędu. Spróbuj ponownie.');
  if (!analysis.data || analysis.data.execution_status !== 'completed') return refused('Przegląd jest dostępny tylko dla ukończonej analizy.');
  const latest = await client.from('screening_analysis_versions').select('id')
    .eq('company_id', route.companyId).eq('recruitment_id', route.recruitmentId).eq('application_id', route.applicationId)
    .order('analysis_version', { ascending: false }).limit(1).maybeSingle();
  if (latest.error) return unread('Nie zapisano przeglądu z powodu chwilowego błędu. Spróbuj ponownie.');
  if (latest.data?.id !== analysisId) {
    // Po odświeżeniu widać już nowszą analizę, więc wcześniejszego przeglądu trzeba szukać w historii.
    return state.unknown ? { error: 'Analiza została zastąpiona nowszą. Wcześniejsza próba mogła się jednak udać. Skopiuj notatkę i korekty, jeśli są w formularzu, odśwież stronę, otwórz tę analizę z listy „Historia analiz” i sprawdź „Ostatni przegląd”.', unknown: true }
      : { error: 'Analiza została zastąpiona. Otwórz najnowszy wynik i ponów przegląd.' };
  }
  const criteria = await client.from('screening_criterion_results').select('*').eq('company_id', route.companyId).eq('analysis_id', analysisId).order('criterion_order');
  if (criteria.error) return unread('Nie udało się wczytać kryteriów.');
  const versionText = String(form.get('reviewVersion') ?? '');
  if (!/^\d+$/.test(versionText) || !Number.isSafeInteger(Number(versionText))) return refused('Odśwież formularz przeglądu.', 'Formularz przeglądu jest nieaktualny.');
  let review;
  try { review = readScreeningReview(form, criteria.data, analysis.data.input_cv_text_snapshot); }
  catch (error) { return refused(error instanceof Error ? error.message : 'Sprawdź formularz.'); }
  const evidenceError = evidenceReviewError(review.disposition, criteria.data);
  if (evidenceError) return refused(evidenceError);
  if (analysis.data.stale_at && review.disposition !== 'needs_reanalysis') return refused('Nieaktualny wynik wymaga ponownej analizy.');
  // The RPC independently checks current input freshness, tenant write access and review version under lock.
  const result = await client.rpc('review_screening_result', { target_analysis: analysisId, expected_review_version: Number(versionText), new_disposition: review.disposition, new_review_note: review.note, new_overrides: review.overrides });
  if (result.error) return refusal(result.error) ? refused('Nie zapisano przeglądu. Wynik, dane lub przegląd mogły się zmienić. Odśwież stronę i porównaj wersje.', retryRefused) : { error: unknownReview, unknown: true };
  revalidatePath(screeningPath(route));
  return { saved: true, message: 'Zapisano przegląd. Oryginalny wynik AI pozostał bez zmian.' };
}

/** Per-row human verification: the original AI finding is never overwritten. */
export async function reviewEvidenceRow(
  route: ScreeningRoute, analysisId: string, criterionId: string,
  state: ScreeningFormState, form: FormData,
): Promise<ScreeningFormState> {
  const { refused, unread } = failures(state, unknownRow, checkRow);
  if (![route.companyId, route.recruitmentId, route.applicationId, analysisId, criterionId].every(isUuid)) {
    return refused('Nieprawidłowe odwołanie do wyniku.');
  }
  const access = await accessForSave(companyAccess(route.companyId));
  if (!access) return unread(accessReadFailed);
  const { client, canEdit } = access;
  if (!canEdit) return refused('Nie masz uprawnień do edycji.');
  try { await loadScreeningContext(client, route); }
  catch (error) { return error instanceof ScreeningNotFoundError ? refused('Nie znaleziono zgłoszenia.') : unread('Nie zapisano zmiany z powodu chwilowego błędu. Spróbuj ponownie.'); }
  const analysis = await client.from('screening_analysis_versions')
    .select('id,company_id,candidate_document_id,input_cv_text_snapshot,execution_status')
    .eq('company_id', route.companyId).eq('recruitment_id', route.recruitmentId)
    .eq('application_id', route.applicationId).eq('id', analysisId).maybeSingle();
  if (analysis.error) return unread('Nie zapisano zmiany z powodu chwilowego błędu. Spróbuj ponownie.');
  if (!analysis.data || analysis.data.execution_status !== 'completed') {
    return refused('Wynik nie jest gotowy.');
  }
  const row = await client.from('screening_criterion_results').select('*')
    .eq('company_id', route.companyId).eq('analysis_id', analysisId).eq('id', criterionId).maybeSingle();
  if (row.error) return unread('Nie zapisano zmiany z powodu chwilowego błędu. Spróbuj ponownie.');
  if (!row.data || row.data.verdict === null) return refused('Nie znaleziono wiersza macierzy.');
  const current = row.data;
  const suppliedTimestamp = String(form.get('updatedAt') ?? '');
  if (suppliedTimestamp !== (current.updated_at ?? '')) {
    return state.unknown ? { error: `Wiersz zmieniono, być może Twoją wcześniejszą próbą zapisu. ${checkRow}`, unknown: true } : { error: 'Wiersz zmieniono. Odśwież stronę.' };
  }
  const intent = String(form.get('intent') ?? '');
  if (!['accepted', 'rejected', 'edited', 'note'].includes(intent)) return refused('Nieznana operacja.');
  const nextStatus = intent === 'note' ? current.human_status : intent as 'accepted' | 'rejected' | 'edited';
  const note = String(form.get('note') ?? '').trim();
  if (note.length > 10000) return refused('Notatka jest zbyt długa.');

  let nextVerdict: typeof current.verdict = null;
  let nextMissingInfo: string | null = null;
  let nextQuestion: string | null = null;
  let nextEvidence: typeof current.evidence | null = null;
  if (intent === 'edited') {
    const verdict = String(form.get('verdict') ?? '');
    if (!['supported', 'partial', 'missing', 'contradicted'].includes(verdict)) return refused('Nieprawidłowy werdykt.');
    nextVerdict = verdict as NonNullable<typeof current.verdict>;
    nextMissingInfo = String(form.get('missingInfo') ?? '').trim();
    nextQuestion = String(form.get('question') ?? '').trim();
    // One field per citation, so a quote spanning several CV lines stays one quote.
    const quoteFields = form.getAll('quote').map(value => String(value));
    const quotes = quoteFields.map(s => s.trim()).filter(Boolean);
    if (quoteFields.length > 5 || quotes.some(q => q.length > 2000) || nextMissingInfo.length > 4000 || nextQuestion.length > 4000) {
      return refused('Przekroczono limit pól wiersza.');
    }
    const verified = verifySnapshotQuotes(analysis.data.input_cv_text_snapshot, analysis.data.candidate_document_id, quotes);
    if (verified.length !== quotes.length) return refused('Każdy cytat musi być sprawdzalny w zatwierdzonym CV.');
    nextEvidence = verified.map(({ start, end, quote }) => ({ start, end, quote }));
    if ((nextVerdict === 'missing') !== (nextEvidence.length === 0)) {
      return refused('Brak cytatów wymaga werdyktu „Brak informacji”.');
    }
  } else if (intent === 'note' && current.human_status === 'edited') {
    nextVerdict = current.human_verdict;
    nextMissingInfo = current.human_missing_info;
    nextQuestion = current.human_suggested_question;
    nextEvidence = current.human_evidence;
  }
  const result = await client.rpc('review_screening_evidence_row', {
    target_company: route.companyId, target_analysis: analysisId, target_criterion: criterionId,
    expected_updated_at: current.updated_at,
    next_status: nextStatus, next_note: note || null,
    next_verdict: nextVerdict, next_missing_info: nextMissingInfo,
    next_question: nextQuestion, next_evidence: nextEvidence,
  });
  if (result.error) return refusal(result.error) ? refused('Nie zapisano zmiany. Wynik może być nieaktualny; odśwież stronę.', retryRefused) : { error: unknownRow, unknown: true };
  revalidatePath(screeningPath(route));
  if (intent === 'note') return { saved: true, savedNote: note, message: 'Zapisano tylko notatkę.' };
  return { saved: true, message: 'Zapisano decyzję człowieka.' };
}

// Shortlista jest pokazywana także w raporcie, zadaniach, Assessment Center i scenariuszu rozmowy.
const revalidateShortlist = (route: ScreeningRoute) => revalidatePath(`/dashboard/${route.companyId}/recruitments/${route.recruitmentId}`, 'layout');

/** SC-008a: a human selection based on exactly the analysis and review shown in the form. */
export async function addToShortlist(route: ScreeningRoute, state: ScreeningFormState, form: FormData): Promise<ScreeningFormState> {
  const { refused, unread } = failures(state, shortlistUnknown.add, shortlistCheck);
  const access = await accessForSave(companyAccess(route.companyId));
  if (!access) return unread('Nic nie dodano z powodu chwilowego błędu. Spróbuj ponownie.');
  const { client, canEdit } = access;
  if (!canEdit) return refused('Masz dostęp tylko do odczytu.');
  const analysisId = String(form.get('analysisId') ?? ''), reviewId = String(form.get('reviewId') ?? '');
  const policyVersion = String(form.get('policyVersion') ?? '');
  if (!isUuid(analysisId) || !isUuid(reviewId) || !/^screening-ranking-v\d{1,6}$/.test(policyVersion)) return refused('Odśwież stronę i spróbuj ponownie.', 'Formularz shortlisty jest nieaktualny.');
  try { await loadScreeningContext(client, route); }
  catch (error) { return error instanceof ScreeningNotFoundError ? refused('Nie znaleziono zgłoszenia.') : unread('Nic nie dodano z powodu chwilowego błędu. Spróbuj ponownie.'); }
  // The RPC accepts the last completed result even while a newer analysis is pending or failed.
  const latest = await client.from('screening_analysis_versions').select('id')
    .eq('company_id', route.companyId).eq('recruitment_id', route.recruitmentId).eq('application_id', route.applicationId)
    .order('analysis_version', { ascending: false }).limit(1).maybeSingle();
  if (latest.error) return unread('Nic nie dodano z powodu chwilowego błędu. Spróbuj ponownie.');
  if (latest.data?.id !== analysisId) return shortlistFailure(state, 'PT409', 'add');
  // Always 'manual': this screen shows no ranking or system suggestion the choice could come from.
  // The RPC rechecks write access, freshness, the approved review and all expected IDs under lock.
  const result = await client.rpc('add_recruitment_shortlist_entry', { target_application: route.applicationId, entry_source: 'manual', expected_analysis_id: analysisId, expected_review_id: reviewId, expected_policy_version: policyVersion });
  if (result.error) return shortlistFailure(state, result.error.code, 'add');
  revalidateShortlist(route);
  return { saved: true, message: 'Dodano do shortlisty.' };
}

export async function removeFromShortlist(route: ScreeningRoute, entryId: string, state: ScreeningFormState, _form: FormData): Promise<ScreeningFormState> {
  const { refused, unread } = failures(state, shortlistUnknown.remove, shortlistCheck);
  const access = await accessForSave(companyAccess(route.companyId));
  if (!access) return unread('Nic nie usunięto z powodu chwilowego błędu. Spróbuj ponownie.');
  const { client, canEdit } = access;
  if (!canEdit) return refused('Masz dostęp tylko do odczytu.');
  if (!isUuid(entryId)) return refused('Odśwież stronę i spróbuj ponownie.', 'Formularz shortlisty jest nieaktualny.');
  try { await loadScreeningContext(client, route); }
  catch (error) { return error instanceof ScreeningNotFoundError ? refused('Nie znaleziono zgłoszenia.') : unread('Nic nie usunięto z powodu chwilowego błędu. Spróbuj ponownie.'); }
  // The RPC authorizes by the entry's company only; bind the entry to this application first.
  const entry = await client.from('recruitment_shortlist_entries').select('id,removed_at')
    .eq('company_id', route.companyId).eq('recruitment_id', route.recruitmentId).eq('application_id', route.applicationId).eq('id', entryId).maybeSingle();
  if (entry.error) return unread('Nic nie usunięto z powodu chwilowego błędu. Spróbuj ponownie.');
  if (!entry.data || entry.data.removed_at !== null) return shortlistFailure(state, 'PT409', 'remove');
  const result = await client.rpc('remove_recruitment_shortlist_entry', { target_entry: entryId });
  if (result.error) return shortlistFailure(state, result.error.code, 'remove');
  revalidateShortlist(route);
  return { saved: true, message: 'Usunięto z shortlisty.' };
}
