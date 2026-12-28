import { isTemporaryAuthError } from './auth-read-error.ts';

// SC-005au (#1054): po zerwanym połączeniu albo 5xx nie wiemy, czy hasło się zmieniło; 429 i odmowy nic nie zmieniają.
// Wynik `unknown` jest przenoszony do kolejnych prób (ukryte pole i parametr „unknown=1”), aż do udanej zmiany.
export type PasswordFailure = 'unknown' | 'rate-limit' | 'weak' | 'same' | 'failed';

export function passwordFailure(error: unknown): PasswordFailure {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  if (status === 429) return 'rate-limit';
  if (isTemporaryAuthError(error)) return 'unknown';
  if (code === 'weak_password') return 'weak';
  if (code === 'same_password') return 'same';
  return 'failed';
}

const check = 'Wcześniejsza próba mogła się jednak udać: wyloguj się i spróbuj zalogować się nowym hasłem.';
const invalid = 'Nie udało się zmienić hasła. Wpisz co najmniej 12 znaków i takie samo hasło w obu polach.';
const plain: Record<string, string> = {
  unknown: 'Nie wiemy, czy hasło zostało zmienione. Wyloguj się i spróbuj zalogować się nowym hasłem. Jeśli logowanie się nie uda, poproś o nowy link do ustawienia hasła.',
  invalid,
  failed: 'Nie udało się zmienić hasła. Spróbuj ponownie.',
  'rate-limit': 'Hasła nie zmieniono: za dużo prób. Spróbuj ponownie później.',
  weak: 'Hasła nie zmieniono: nowe hasło nie spełnia wymagań bezpieczeństwa. Wybierz inne.',
  same: 'Hasła nie zmieniono: nowe hasło jest takie samo jak obecne. Wybierz inne.',
};
// Po nieznanym wyniku odmowa mówi tylko o tej próbie, bo poprzednia mogła się udać.
const after: Record<string, string> = {
  invalid: `${invalid} ${check}`,
  failed: `Nie udało się zmienić hasła w tej próbie. ${check}`,
  'rate-limit': `Za dużo prób, więc ta próba niczego nie zmieniła. ${check}`,
  weak: `Nowe hasło nie spełnia wymagań bezpieczeństwa, więc ta próba niczego nie zmieniła. ${check}`,
  same: `Nowe hasło jest takie samo jak obecne, więc ta próba niczego nie zmieniła. ${check}`,
  unknown: plain.unknown,
};

// Tekst ekranu dla parametru `message`; nieznane wartości dostają zwykłe „nie udało się”.
export function passwordNotice(message: string | undefined, unknown: boolean): string | undefined {
  if (!message) return undefined;
  if (message === 'temporary') return unknown ? `Nie udało się sprawdzić logowania. ${check}` : 'Nie zmieniono hasła z powodu chwilowego błędu. Wpisz nowe hasło jeszcze raz.';
  const key = Object.hasOwn(plain, message) ? message : 'failed';
  return unknown ? after[key] : plain[key];
}
