// SC-014ag (#1090): stan testu kompetencji każdej osoby z shortlisty, jednym odczytem dla całej rekrutacji.
// Baza (list_recruitment_competency_test_states) oddaje tylko id zgłoszenia i stan: bez odpowiedzi, wyników i kodów.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './supabase/database.types';
import { competencyScreenAccess, competencyScreensMode } from './candidate-report-competency.ts';

export const shortlistTestLabels = {
  none: 'nie wydano dostępu',
  issued: 'dostęp wydany, kandydat jeszcze nie zaczął',
  started: 'rozpoczęty, odpowiedzi jeszcze nie wysłano',
  submitted: 'odpowiedzi wysłane, czekają na ocenę',
  assessed: 'oceniony',
  expired: 'termin minął, kandydat nie wysłał odpowiedzi',
  revoked: 'dostęp odwołany',
  closed: 'dostęp teraz nie działa, bo zgłoszenie, rekrutacja lub stanowisko nie są aktywne',
  withdrawn: 'niedostępny, bo kandydat się wycofał',
} as const;
export const SHORTLIST_TESTS_FAILED = 'Nie udało się wczytać stanu testów kompetencji — odśwież stronę. To nie znaczy, że testów nie ma.';
export const SHORTLIST_TESTS_UNAVAILABLE = 'Stanu testów kompetencji nie można teraz pokazać na tej liście. Sprawdzisz go przy każdej osobie w „Zadania”.';

export type ShortlistTestStates =
  | { kind: 'hidden' }
  | { kind: 'failed' | 'unavailable'; message: string }
  | { kind: 'ready'; labels: ReadonlyMap<string, string> };

const failed: ShortlistTestStates = { kind: 'failed', message: SHORTLIST_TESTS_FAILED };

/**
 * Wołać po sprawdzeniu dostępu do firmy. Te same warunki co ekran zadań: rola z prawem edycji, włączony
 * test kompetencji i (na produkcji) opłacony pakiet; bez nich lista nie wspomina o testach. Nigdy nie rzuca.
 */
export async function loadShortlistTestStates(
  client: SupabaseClient<Database>,
  { companyId, recruitmentId, applicationIds, canEdit }: { companyId: string; recruitmentId: string; applicationIds: string[]; canEdit: boolean },
): Promise<ShortlistTestStates> {
  const mode = canEdit && applicationIds.length ? competencyScreensMode() : null;
  if (!mode) return { kind: 'hidden' };
  try {
    const screen = await competencyScreenAccess(mode, client, companyId);
    if (screen.checkFailed) return failed;
    if (!screen.allowed) return { kind: 'hidden' };
    const { data, error } = await client.rpc('list_recruitment_competency_test_states', { target: recruitmentId });
    // Baza bez tej funkcji (przed migracją): odświeżenie nic nie da, więc nie prosimy o nie.
    if (error) return ['PGRST202', '42883'].includes(error.code) ? { kind: 'unavailable', message: SHORTLIST_TESTS_UNAVAILABLE } : failed;
    if (!Array.isArray(data)) return failed;
    const labels = new Map<string, string>();
    for (const row of data) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.applicationId !== 'string'
        || typeof row.state !== 'string' || !Object.hasOwn(shortlistTestLabels, row.state)) return failed;
      labels.set(row.applicationId, shortlistTestLabels[row.state as keyof typeof shortlistTestLabels]);
    }
    // Osoba bez stanu (np. dodana między odczytami) nie może wyglądać jak osoba bez testu.
    return applicationIds.every(id => labels.has(id)) ? { kind: 'ready', labels } : failed;
  } catch { return failed; }
}
