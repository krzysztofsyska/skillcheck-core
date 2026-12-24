import { unstable_rethrow } from 'next/navigation';

export const accessReadFailed = 'Nie zapisano z powodu chwilowego błędu. Wpisana treść pozostaje w formularzu. Spróbuj ponownie.';
// Przekierowanie do logowania, także z ?next=, to wyjątek Next.js z digestem „NEXT_REDIRECT;<typ>;/login…”.
export function isLoginRedirect(error: unknown): boolean {
  return /^NEXT_REDIRECT;\w+;\/login[?;]/.test(String((error as { digest?: unknown } | null)?.digest));
}

// Zapis z formularza: companyAccess (i loadery na nim oparte) rzuca wyjątek, gdy odczyt chwilowo się nie uda,
// a wyjątek z akcji zastępuje stronę razem z wypełnionym formularzem ekranem błędu. Tu wynik to null i akcja
// zwraca accessReadFailed. Przekierowanie do logowania i notFound() to wyjątki Next.js, więc idą dalej bez zmian.
export async function accessForSave<T>(load: Promise<T>): Promise<T | null> {
  try { return await load; }
  catch (error) {
    unstable_rethrow(error);
    console.error('Access read failed in a form action', error);
    return null;
  }
}
