// SC-008a: stan shortlisty jednego zgłoszenia na ekranie analizy. O tym, kto może trafić na
// shortlistę, decyduje baza (get_screening_ranking i add_recruitment_shortlist_entry); tu tylko
// tłumaczymy jej odpowiedź i pilnujemy, żeby formularz dotyczył dokładnie wyniku widocznego na ekranie.
import { parseRanking, type RankingRow } from './screening-report.ts';
import type { ScreeningFormState } from './screening-ui';
import type { ScreeningAnalysisVersion } from './supabase/database.types';
import { afterUnknown, retryRefused } from './write-result.ts';

export type ShortlistSource = { analysisId: string; reviewId: string; policyVersion: string };
export type ShortlistState = {
  entryId: string | null;
  /** Wpis powstał na innej analizie lub przeglądzie niż obecne albo dane zmieniły się po dodaniu. */
  outdated: boolean;
  /** Identyfikatory do formularza; null = baza nie przyjęłaby teraz dodania. */
  source: ShortlistSource | null;
  missing: string | null;
};

const changed = 'Dane zmieniły się podczas otwierania strony. Odśwież ją.';
const waiting = 'Poczekaj na zakończenie analizy, a potem zatwierdź jej wynik.';
const retry = 'Najpierw ponów analizę i zatwierdź jej wynik.';
const missingLabels: Record<Exclude<RankingRow['eligibility_reason'], 'eligible' | 'insufficient_evidence'>, string> = {
  no_completed_result: 'Najpierw uruchom analizę CV i zatwierdź jej wynik.',
  pending: waiting, processing: waiting, failed: retry, cancelled: retry,
  stale: 'Wynik jest nieaktualny. Uruchom nową analizę i zatwierdź jej wynik.',
  result_incomplete: 'Wynik analizy jest niekompletny. Uruchom nową analizę i zatwierdź jej wynik.',
  no_human_review: 'Najpierw sprawdź i zatwierdź analizę.',
  needs_reanalysis: 'Przegląd wymaga ponownej analizy. Uruchom ją i zatwierdź nowy wynik.',
  review_inconsistent: 'Wiersze macierzy zmieniono po zatwierdzeniu. Zatwierdź analizę ponownie.',
};

/** Zwraca null, gdy stanu nie udało się odczytać (wtedy nie pokazujemy żadnego formularza). */
export function shortlistState(input: {
  row: unknown; analysis: Pick<ScreeningAnalysisVersion, 'id' | 'execution_status'> | null; reviewId?: string;
  historical: boolean; stale: boolean; materialProblem: string;
}): ShortlistState | null {
  let row: RankingRow;
  try { row = parseRanking(input.row); } catch { return null; }
  const { analysis } = input;
  const reason = row.eligibility_reason;
  let missing: string | null = null;
  if (input.materialProblem) missing = input.materialProblem;
  else if (input.historical) missing = 'Oglądasz starszą wersję analizy. Otwórz najnowszą.';
  // Nieaktualny materiał przed statusem: analiza w toku albo nieudana na starym materiale ma powiedzieć, że trzeba ją odświeżyć.
  else if (analysis && analysis.execution_status !== 'completed') missing = input.stale ? missingLabels.stale : missingLabels[analysis.execution_status];
  else if (reason !== 'eligible' && reason !== 'insufficient_evidence') missing = missingLabels[reason];
  else if (input.stale) missing = missingLabels.stale;
  else if (!analysis || row.analysis_id !== analysis.id || row.review_id !== input.reviewId) missing = changed;
  return {
    entryId: row.shortlist_entry_id,
    outdated: row.shortlist_entry_id !== null && row.shortlist_snapshot_current !== true,
    source: !missing && row.analysis_id && row.review_id
      ? { analysisId: row.analysis_id, reviewId: row.review_id, policyVersion: row.ranking_policy_version } : null,
    missing,
  };
}

export const shortlistUnknown = {
  add: 'Nie wiemy, czy osoba została dodana do shortlisty. Odśwież stronę i sprawdź to, zanim spróbujesz ponownie.',
  remove: 'Nie wiemy, czy osoba została usunięta z shortlisty. Odśwież stronę i sprawdź to, zanim spróbujesz ponownie.',
};
export const shortlistCheck = 'Odśwież stronę i sprawdź w sekcji „Shortlista”, czy ta osoba jest na shortliście, zanim spróbujesz ponownie.';

/** Kody błędów funkcji bazy; surowy tekst z bazy nigdy nie trafia na ekran. */
export function shortlistError(code: string | undefined, command: 'add' | 'remove') {
  if (code === '42501') return 'Nie masz uprawnień do zmiany shortlisty.';
  if (code === 'PT409') return command === 'add'
    ? 'Nic nie dodano: analiza, przegląd albo shortlista zmieniły się po otwarciu strony. Odśwież stronę i sprawdź ponownie.'
    : 'Nic nie usunięto: shortlista zmieniła się po otwarciu strony. Odśwież stronę i sprawdź ponownie.';
  if (code === '55000') return 'Nic nie dodano: ta osoba nie ma teraz aktualnej, zatwierdzonej analizy. Odśwież stronę i sprawdź ponownie.';
  if (code === 'PT404') return 'Dane tego kandydata nie są już dostępne. Odśwież stronę.';
  // SC-008c (#948): tylko 22023 i 57014 znaczą, że baza odrzuciła zmianę albo ją wycofała. Pozostałe kody
  // (także brak kodu przy zerwanym połączeniu albo 5xx z bramy) mogą oznaczać, że zapis już przeszedł.
  if (code === '22023' || code === '57014') return 'Nie udało się zapisać zmiany na shortliście. Odśwież stronę i spróbuj ponownie.';
  return shortlistUnknown[command];
}

/** SC-008d (#999): stan formularza po błędzie zapisu; wynik nieznany zostaje w nim aż do udanego zapisu. */
export function shortlistFailure(state: ScreeningFormState, code: string | undefined, command: 'add' | 'remove'): ScreeningFormState {
  const error = shortlistError(code, command);
  if (error === shortlistUnknown[command]) return { error, unknown: true };
  if (!state.unknown) return { error };
  // Gdy pierwsza próba przeszła, ponowienie trafia właśnie tutaj: osoba już jest na shortliście albo wpis jest już usunięty.
  if (code === 'PT409') return { error: `${command === 'add'
    ? 'Ta ponowna próba nic nie dodała: analiza, przegląd albo shortlista zmieniły się'
    : 'Ta ponowna próba nic nie usunęła: shortlista zmieniła się'}, być może po Twojej wcześniejszej próbie. ${shortlistCheck}`, unknown: true };
  if (code === '42501') return afterUnknown(state, error, shortlistCheck);
  return afterUnknown(state, code === '55000' && command === 'add'
    ? 'Ta ponowna próba nic nie dodała: ta osoba nie ma teraz aktualnej, zatwierdzonej analizy.' : retryRefused, shortlistCheck);
}
