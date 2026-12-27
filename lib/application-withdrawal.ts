// R1 SC-014b (issue #706): zapis, że kandydat wycofał się z jednej rekrutacji.
// Jedyna droga zapisu to funkcja bazy withdraw_competency_test_access z zakresem `application`;
// baza sama sprawdza firmę i rolę, odwołuje linki do testu i zapisuje ślad (kto i kiedy).

export const applicationStatuses: Record<string, string> = {
  new: 'Nowy', in_progress: 'W trakcie', rejected: 'Odrzucony', withdrawn: 'Wycofany', hired: 'Zatrudniony',
};

/** Wartość pola potwierdzenia. Bez niej serwer niczego nie zapisuje. */
export const WITHDRAWAL_CONFIRMATION = 'kandydat-wycofal-sie';

export type WithdrawalState = { error?: string; saved?: true; message?: string };

/**
 * `open` — można zapisać (także gdy rekrutacja jest zamknięta albo testu nigdy nie wydano),
 * `withdrawn` — już zapisane, `finished` — zgłoszenie ma końcowy wynik, którego nie nadpisujemy.
 */
export function withdrawalStage(status: string): 'open' | 'withdrawn' | 'finished' {
  if (status === 'withdrawn') return 'withdrawn';
  return status === 'new' || status === 'in_progress' ? 'open' : 'finished';
}

/** Skutki zapisu. Każde zdanie sprawdza tests/sc014b-candidate-withdrawal-database.test.mjs. */
export const withdrawalEffects = [
  'Link do testu kompetencji w tej rekrutacji przestanie działać, także w trakcie rozwiązywania testu. Nowego linku nie da się już wydać.',
  'Oddana odpowiedź na test i jej ocena nie będą już dostępne w aplikacji, także dla Ciebie.',
  'W tej rekrutacji nie zrobisz już nowej analizy CV tej osoby ani nowych ocen jej zadań i nie pobierzesz jej raportu do pliku CSV.',
  'Tego zapisu nie można cofnąć w aplikacji ani ponownie przypisać tej osoby do tej rekrutacji.',
] as const;
export const withdrawalKept = 'Zapis nie usuwa danych: CV, dotychczasowa analiza CV i notatki z rozmów zostają. Inne rekrutacje tej osoby się nie zmieniają. Nie wysyłamy kandydatowi żadnej wiadomości.';

export const withdrawalMessages = {
  readOnly: 'Masz dostęp tylko do odczytu.',
  missing: 'Nie znaleziono zgłoszenia.',
  confirm: 'Zaznacz potwierdzenie. Bez niego nic nie zapisujemy.',
  refresh: 'Odśwież stronę i spróbuj ponownie.',
  readFailed: 'Nic nie zapisano z powodu chwilowego błędu. Spróbuj ponownie.',
  saved: 'Zapisano, że kandydat wycofał się z tej rekrutacji.',
  already: 'Wycofanie z tej rekrutacji jest już zapisane.',
  busy: 'Nic nie zapisano: dane tego kandydata są właśnie zmieniane w innym miejscu. Poczekaj chwilę i spróbuj ponownie.',
  refused: 'Nic nie zapisano: brak uprawnień albo zgłoszenie jest niedostępne. Odśwież stronę.',
  unavailable: 'Nic nie zapisano: ta czynność nie jest jeszcze dostępna w tym środowisku.',
  unknown: 'Nie wiemy, czy wycofanie zostało zapisane. Spróbuj ponownie — ponowienie nie utworzy drugiego zapisu.',
} as const;

export function finishedText(status: string) {
  return `To zgłoszenie ma już końcowy status „${applicationStatuses[status] ?? status}”. Wycofanie zastąpiłoby go bez możliwości cofnięcia, dlatego nie można go tu zapisać.`;
}

/** `details` to status, przy którym baza odmówiła zapisu (PT412, SC-014k). Baza bez tej migracji nie zwraca PT412. */
export function withdrawalError(code?: string, details?: string | null) {
  if (code === 'PT412') return details === 'hired' || details === 'rejected' ? finishedText(details) : withdrawalMessages.refresh;
  if (['PT409', '55P03', '40P01', '40001'].includes(code ?? '')) return withdrawalMessages.busy;
  if (['PT404', '42501'].includes(code ?? '')) return withdrawalMessages.refused;
  if (['PGRST202', '42883'].includes(code ?? '')) return withdrawalMessages.unavailable;
  if (code === 'PT422') return withdrawalMessages.refresh;
  // Np. zerwane połączenie: zapis mógł się udać. Ten sam klucz żądania czyni ponowienie bezpiecznym.
  return withdrawalMessages.unknown;
}
