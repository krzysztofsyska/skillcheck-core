// R1-AUTO-ACCESS: wynik public.issue_exercise_ai_auto_access (20261117220000_r1_auto_competency_access.sql).
// Baza wydaje dostęp tylko w trybie automatycznym i tylko krótkiej liście (R1); tu jedynie
// sprawdzamy kształt odpowiedzi. Nic nie jest wysyłane kandydatom, sekret linku nie przychodzi.
// R7 SC-019b: tekst pokazywany, gdy baza odmawia nowego dostępu bez pakietu (PT402).
export { COMPETENCY_PACKAGE_MISSING_TEXT } from './competency-package.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './supabase/database.types';
import { paidPackageScreensEnabled, paidPackageScreensMode } from './paid-package-screens.ts';
import { loadCompetencyPackageState } from './candidate-report-competency.ts';

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type ExerciseAiAutoAccessRow = {
  grantId: string; applicationId: string; definitionId: string; candidateName: string;
  title: string; version: number; revision: number; startBy: string; revoked: boolean;
};
/** `access` to najwyżej 200 najnowszych; `total` to liczba wszystkich, `truncated` mówi, że lista jest ucięta. */
export type ExerciseAiAutoAccess = { autoRelease: boolean; issued: number; access: ExerciseAiAutoAccessRow[]; total: number; truncated: boolean };

/**
 * Ten sam warunek co wydawanie i rotacja dostępu w competency-actions.ts: Preview/dev z
 * COMPETENCY_CANDIDATE_PREVIEW albo produkcja z włączoną sprzedażą pakietów rozszerzonych (SC-016f;
 * wtedy wywołujący sprawdza też pakiet). Propozycje AI nadal wymagają EXERCISE_AI_ENABLED.
 */
export function exerciseAiAutoAccessEnabled(env: Record<string, string | undefined> = process.env) {
  return env.EXERCISE_AI_ENABLED === 'true' && paidPackageScreensEnabled('competency_test', env);
}

/** SC-016f: na produkcji automatyczne wydanie wymaga potwierdzonego pakietu przed wywołaniem bazy. */
export function exerciseAiAutoAccessPackageRequired(env: Record<string, string | undefined> = process.env) {
  return paidPackageScreensMode('competency_test', env) === 'live';
}

/**
 * SC-016f: stan pakietu przed automatycznym wydaniem. Poza produkcją 'active' bez odczytu (jak dotąd
 * decyduje baza, PT402); na produkcji odczyt pakietu firmy. Wołać po sprawdzeniu roli w firmie.
 */
export async function exerciseAiAutoAccessPackageState(
  client: SupabaseClient<Database>, companyId: string, env: Record<string, string | undefined> = process.env,
): Promise<'active' | 'missing' | 'unknown'> {
  return exerciseAiAutoAccessPackageRequired(env) ? loadCompetencyPackageState(client, companyId) : 'active';
}

/** Zwraca null przy każdym nieoczekiwanym kształcie (fail closed: nic nie pokazujemy jako wydane). */
export function parseExerciseAiAutoAccess(value: unknown): ExerciseAiAutoAccess | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.autoRelease !== 'boolean' || !Number.isSafeInteger(v.issued) || (v.issued as number) < 0 || !Array.isArray(v.access) ||
    !Number.isSafeInteger(v.total) || (v.total as number) < v.access.length || typeof v.truncated !== 'boolean' ||
    v.truncated !== ((v.total as number) > v.access.length)) return null;
  const access: ExerciseAiAutoAccessRow[] = [];
  for (const item of v.access) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const r = item as Record<string, unknown>;
    if (![r.grantId, r.applicationId, r.definitionId].every(id => typeof id === 'string' && uuid.test(id)) ||
      typeof r.candidateName !== 'string' || typeof r.title !== 'string' || typeof r.startBy !== 'string' ||
      !Number.isSafeInteger(r.version) || !Number.isSafeInteger(r.revision) || typeof r.revoked !== 'boolean') return null;
    access.push({ grantId: r.grantId as string, applicationId: r.applicationId as string, definitionId: r.definitionId as string,
      candidateName: r.candidateName, title: r.title, version: r.version as number, revision: r.revision as number,
      startBy: r.startBy, revoked: r.revoked });
  }
  return { autoRelease: v.autoRelease, issued: v.issued as number, access, total: v.total as number, truncated: v.truncated };
}
