// SC-005ae (#896): adres ekranu firmy, do którego wraca logowanie po wygaśnięciu sesji. Nagłówek ustawia wyłącznie
// proxy.ts z adresu żądania, a wartość przysłaną przez przeglądarkę zawsze usuwa (także na trasach, które zwykle pomija).
import { safeNextPath, withNext } from './safe-next-path.ts';

export const RETURN_PATH_HEADER = 'x-skillcheck-return-path';
/** Jednorazowe komunikaty w adresie („zapisano”): po zalogowaniu dotyczyłyby zapisu, którego nie było. */
const NOTICES = ['status', 'message', 'saved', 'zapisano', 'catalogStatus'];

/** Dla proxy.ts: usuwa wartość od klienta i wpisuje adres żądania, jeśli przechodzi walidację. */
export function setReturnPath(headers: Headers, url: { pathname: string; search: string }): void {
  headers.delete(RETURN_PATH_HEADER);
  const path = safeNextPath(url.pathname + url.search);
  if (path) headers.set(RETURN_PATH_HEADER, path);
}

/** Logowanie z powrotem na ekran tej firmy; każdy inny adres daje zwykłe logowanie. */
export function companyLoginPath(companyId: string, returnPath: string | null): string {
  const target = safeNextPath(returnPath);
  if (!target) return '/login';
  const { pathname, searchParams } = new URL(target, 'https://skillcheck.invalid');
  if (pathname !== `/dashboard/${companyId}` && !pathname.startsWith(`/dashboard/${companyId}/`)) return '/login';
  for (const name of NOTICES) searchParams.delete(name);
  const query = searchParams.toString();
  return withNext('/login', query ? `${pathname}?${query}` : pathname);
}
