// SC-015h / issue #747: powód, dla którego nie da się uruchomić nowej analizy CV.
// Warunki i zdania są takie same jak w prepareScreening (lib/screening.ts), w tej samej kolejności.
// Kopia leży tutaj, a nie w screening.ts, bo zmiana screening.ts wymaga wdrożenia workera
// (bramka WORKER_DEPLOY_REQUIRED). Test tests/sc015h-closed-process-report.test.mjs sprawdza
// parytet obu wersji dla wszystkich kombinacji statusów.
import type { ScreeningContext } from './screening.ts';

/** Zdanie, które raport pokazuje zamiast zaproszenia do nowej analizy. */
export function closedProcessNotice(reason: string): string {
  return `${reason} Nowej analizy nie można teraz uruchomić.`;
}

/** SC-015i: to samo przy zapisanej grupie preselekcji (ekrany i CSV), zamiast „wymaga ponownej analizy”. */
export function closedGroupNotice(reason: string): string {
  return `Wynik nieaktualny. ${closedProcessNotice(reason)}`;
}

/** Zamiast „CV albo wymagania zmieniły się…" dla zakończonego procesu: nie twierdzimy, co się zmieniło. */
export const closedProcessStaleText = 'Zapisany wynik nie jest pokazywany jako aktualny.';

/** SC-005j: allow-list statusów rekrutacji, w których można prowadzić zgłoszenie (nieznany status odpada). */
export function isUsableRecruitmentStatus(status: unknown): boolean {
  return ['draft', 'open'].some(usable => usable === status);
}

type ProcessStatuses = { [K in 'application' | 'recruitment' | 'position']: Pick<ScreeningContext[K], 'status'> };
export function closedProcessReason(context: ProcessStatuses): string | null {
  const { application, recruitment, position } = context;
  if (!['new', 'in_progress'].includes(application.status)) return 'Zgłoszenie jest zakończone lub wycofane.';
  if (!isUsableRecruitmentStatus(recruitment.status)) return 'Rekrutacja jest wstrzymana lub zamknięta.';
  if (position.status === 'archived') return 'Stanowisko jest zarchiwizowane.';
  return null;
}

/** SC-016ac: czy wszystkie trzy statusy są znane (enumy w supabase/database.types.ts). Dla nieznanego
 * closedProcessReason podałby fałszywy powód albo żaden, więc ekran pokazuje neutralne zdanie bez formularza. */
export function isKnownProcess({ application, recruitment, position }: ProcessStatuses): boolean {
  return ['new', 'in_progress', 'rejected', 'withdrawn', 'hired'].includes(application.status)
    && ['draft', 'open', 'paused', 'closed'].includes(recruitment.status)
    && ['draft', 'active', 'archived'].includes(position.status);
}
