import { isAuthApiError, isAuthRetryableFetchError } from '@supabase/supabase-js';

// SC-005af (#906): auth.getUser() zwraca `error` także wtedy, gdy usługa logowania chwilowo nie odpowiada. Tylko błąd
// znany jako chwilowy (brak połączenia, 5xx, 429) to nieudany odczyt; każdy inny znaczy to co dotąd: brak sesji.
export function isTemporaryAuthError(error: unknown): boolean {
  return isAuthRetryableFetchError(error) || (isAuthApiError(error) && (error.status === 429 || error.status >= 500));
}

/** Rzuca zdanie bez treści błędu dostawcy; strona pokazuje ekran błędu z ponowieniem, a accessForSave zostawia formularz. */
export function throwIfTemporaryAuthError(error: unknown): void {
  if (isTemporaryAuthError(error)) throw new Error('Nie udało się sprawdzić logowania. Spróbuj ponownie.');
}
