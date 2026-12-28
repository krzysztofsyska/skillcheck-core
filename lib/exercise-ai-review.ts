import type { ExerciseAiProposalReview, ExerciseDefinitionEntry } from './supabase/database.types';
import { afterUnknown, retryRefused, writeRejected } from './write-result.ts';

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export type ExerciseAiApprovalContext = {
  recruitmentId: string; exerciseId: string; definitionId: string; positionUpdatedAt: string;
};
export function validExerciseAiApprovalContext(context: ExerciseAiApprovalContext) {
  return context && [context.recruitmentId, context.exerciseId, context.definitionId].every(
    value => typeof value === 'string' && uuid.test(value)) &&
    typeof context.positionUpdatedAt === 'string' && context.positionUpdatedAt.length <= 64 &&
    /^\d{4}-\d{2}-\d{2}T/.test(context.positionUpdatedAt) && Number.isFinite(Date.parse(context.positionUpdatedAt));
}
/** Bind the review to the exact row already read under the company's RLS. */
export function exerciseAiReviewMatches(value: ExerciseAiProposalReview | null, entry: ExerciseDefinitionEntry) {
  if (!value || !value.definitionEntry || !value.proposal) return false;
  const row=value.definitionEntry, proposal=value.proposal;
  return row.id===entry.id && row.company_id===entry.company_id && row.recruitment_id===entry.recruitment_id &&
    row.exercise_id===entry.exercise_id && row.position_updated_at===entry.position_updated_at &&
    row.version===entry.version && typeof proposal.id==='string' && uuid.test(proposal.id) &&
    (proposal.approvalMode===null || proposal.approvalMode==='manual' || proposal.approvalMode==='auto') &&
    (proposal.approvalMode===null
      ? proposal.approvedAt===null && proposal.approvedBy===null
      : typeof proposal.approvedAt==='string' && typeof proposal.approvedBy==='string') &&
    proposal.provenance!==null && typeof proposal.provenance==='object' && !Array.isArray(proposal.provenance);
}
export function exerciseAiApprovalError(code?: string) {
  if(code==='PT409') return 'Wersja propozycji zmieniła się. Odśwież stronę i przeczytaj ją ponownie.';
  if(code==='55000') return 'Zatwierdzanie jest zamknięte dla tej rekrutacji lub stanowiska.';
  if(code==='PT404' || code==='42501') return 'Nie można zatwierdzić tej propozycji w tej firmie.';
  return 'Nie udało się zatwierdzić propozycji. Spróbuj ponownie.';
}

// SC-014ac (#997): [czego nie wiemy, gdzie to sprawdzić]. „Historia definicji” pokazuje oznaczenia każdej wersji,
// także gdy najnowsza jest już inna; „Obecny tryb” jest nad przełącznikiem.
export const exerciseAiUnknown = {
  approve: ['Nie wiemy, czy propozycja została zatwierdzona.', 'Odśwież stronę i sprawdź w sekcji „Historia definicji”, czy ta wersja ma oznaczenie „Zatwierdzona”, zanim spróbujesz ponownie.'],
  edit: ['Nie wiemy, czy korekta została zapisana.', 'Skopiuj poprawioną treść, odśwież stronę i sprawdź w sekcji „Historia definicji”, czy jest tam nowa wersja z Twoją korektą, zanim spróbujesz ponownie.'],
  reject: ['Nie wiemy, czy propozycja została odrzucona.', 'Skopiuj powód, odśwież stronę i sprawdź w sekcji „Historia definicji”, czy ta wersja ma oznaczenie „Odrzucona”, zanim spróbujesz ponownie.'],
  mode: ['Nie wiemy, czy tryb zatwierdzania został zapisany.', 'Odśwież stronę i sprawdź „Obecny tryb”, zanim spróbujesz ponownie.'],
} as const;
export type ExerciseAiFailure = { error?: string; unknown?: true };
/** Po wyniku nieznanym stan niesie `unknown` przez każdy kolejny nieudany wynik, aż do udanego zapisu. */
export function exerciseAiFailures(state: ExerciseAiFailure, [what, check]: readonly [string, string]) {
  const unknown: ExerciseAiFailure = { error: `${what} ${check}`, unknown: true };
  // Błędne dane albo zamknięta rekrutacja.
  const refused = (text: string): ExerciseAiFailure => afterUnknown(state, text, check);
  // Odmowa bazy: jej tekst każe odświeżyć albo spróbować ponownie, więc po wyniku nieznanym zastępuje go retryRefused.
  const rejected = (text: string) => refused(state.unknown ? retryRefused : text);
  return {
    refused, rejected,
    // Funkcja wyłączona albo brak prawa edycji: strona nie pokazuje wtedy oznaczeń ani trybu, więc bez porady.
    hidden: (text: string): ExerciseAiFailure => ({ error: text, ...(state.unknown && { unknown: true }) }),
    // Chwilowy błąd odczytu przed zapisem: ta próba niczego nie zapisała.
    unread: (text: string): ExerciseAiFailure => state.unknown ? unknown : { error: text },
    // Funkcje w bazie zwracają wynik albo zgłaszają błąd z kodem (własne PT4xx), więc odpowiedź bez kodu odmowy
    // i bez wyniku może przyjść po zapisie.
    unsaved: (error: { code?: string | null } | null, text: string): ExerciseAiFailure =>
      writeRejected(error) || /^PT4\d\d$/.test(error?.code ?? '') ? rejected(text) : unknown,
  };
}

export type ExerciseAiAutoReleaseState = ExerciseAiFailure & { autoRelease?: boolean };
/** R1-SWITCH: plain-Polish messages for public.set_exercise_ai_auto_release errors. */
export function exerciseAiAutoReleaseError(code?: string) {
  if (code === '55000') return 'Tej rekrutacji nie można już zmienić: jest zamknięta albo stanowisko jest zarchiwizowane.';
  if (code === '42501') return 'Nie masz uprawnień do zmiany tego ustawienia.';
  return 'Nie udało się zapisać ustawienia. Spróbuj ponownie.';
}


/** Lifecycle fields are written exclusively by the database revision workflow. */
export function exerciseAiLifecycle(provenance: ExerciseAiProposalReview['proposal']['provenance']) {
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) return {state:'pending',reason:null,edited:false};
  const workflow=provenance.workflow;
  const value=workflow && typeof workflow==='object' && !Array.isArray(workflow) ? workflow : null;
  const state=value?.state==='rejected' || value?.state==='superseded' ? value.state : 'pending';
  return {state,reason:typeof value?.reason==='string' ? value.reason : null,edited:!!provenance.human_edit};
}

