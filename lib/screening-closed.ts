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

/** Zamiast „CV albo wymagania zmieniły się…" dla zakończonego procesu: nie twierdzimy, co się zmieniło. */
export const closedProcessStaleText = 'Zapisany wynik nie jest pokazywany jako aktualny.';

export function closedProcessReason(context: Pick<ScreeningContext, 'application' | 'recruitment' | 'position'>): string | null {
  const { application, recruitment, position } = context;
  if (!['new', 'in_progress'].includes(application.status)) return 'Zgłoszenie jest zakończone lub wycofane.';
  if (!['draft', 'open'].includes(recruitment.status)) return 'Rekrutacja jest wstrzymana lub zamknięta.';
  if (position.status === 'archived') return 'Stanowisko jest zarchiwizowane.';
  return null;
}
