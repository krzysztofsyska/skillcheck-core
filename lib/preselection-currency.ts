import type { SupabaseClient } from '@supabase/supabase-js';
import type { Application, Database, Recruitment } from './supabase/database.types';
import { closedGroupNotice, closedProcessReason } from './screening-closed.ts';
import { groupAnalysisState, isUuid, type GroupAnalysisState } from './screening-report.ts';

export type RankingRow = { application_id: string; analysis_id: unknown; eligibility_reason: unknown };

/**
 * Current ranking rows of a recruitment, by application id. Reads every page (a recruitment can exceed
 * one page). Returns null when any page fails, so callers treat every saved group as outdated (fail closed).
 */
export async function loadCurrentRanking(client: Pick<SupabaseClient<Database>, 'rpc'>, recruitmentId: string) {
  const rows: RankingRow[] = [];
  const seen = new Set<string>();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  while (true) {
    // Offset pagination needs a deterministic key, not the RPC's implicit row order.
    // Otherwise a multi-page recruitment can silently miss or duplicate candidates.
    const page = await client.rpc('get_screening_ranking', { target_recruitment: recruitmentId, target_size: 10 })
      .order('application_id', { ascending: true })
      .range(rows.length, rows.length + 499);
    if (page.error || !Array.isArray(page.data)) return null;
    for (const value of page.data as unknown[]) {
      const row = value as Partial<RankingRow> | null;
      // Duplicate or malformed ranking rows must never override an older status
      // and make a saved group appear current. UUIDs are case-insensitive in SQL.
      if (!row || typeof row.application_id !== 'string' || !uuid.test(row.application_id)) return null;
      const id = row.application_id.toLowerCase();
      if (seen.has(id)) return null;
      seen.add(id);
      rows.push({ ...row, application_id: id } as RankingRow);
    }
    // A truncated ranking cannot establish currency for *any* group.
    if (rows.length > 20000) return null;
    // PostgREST may cap RPC responses below the requested 500 rows. A short page
    // is not proof of EOF: only an empty page is. Otherwise later candidates
    // could be omitted while their earlier saved group scores appear current.
    if (page.data.length === 0) break;
  }
  return new Map(rows.map(r => [r.application_id, r] as const));
}

/** Both RPCs expose a group analysis ID, but the batch RPC calls it group_analysis_id
 * and the recruitment RPC calls it analysis_id. Apply the same fail-closed rule to both.
 * An explicitly null group_analysis_id never falls back to an unrelated analysis_id. */
export function withGroupCurrency<T extends {
  application_id: string | null; group_key: unknown; group_analysis_id?: unknown; analysis_id?: unknown;
}>(items: T[], ranking: Map<string, RankingRow> | null): (T & { group_current: boolean; group_state: GroupAnalysisState })[] {
  return items.map(i => {
    const group_state: GroupAnalysisState = !i.group_key || !isUuid(i.application_id) ? 'stale' : groupAnalysisState(
      Object.prototype.hasOwnProperty.call(i, 'group_analysis_id') ? i.group_analysis_id : i.analysis_id,
      ranking?.get(i.application_id.toLowerCase()),
    );
    return { ...i, group_current: group_state === 'current', group_state };
  });
}

/**
 * SC-015i / issue #751: outdated groups of a finished process say why no new analysis can be started,
 * instead of asking for one. `closed_notice` is set only for an outdated group whose application,
 * recruitment or position no longer allows an analysis. Only outdated groups cause reads.
 * A failed or incomplete status read throws: today's text could ask for an analysis that is impossible.
 * `recruitment` must already be bound to `companyId` by the caller.
 */
export async function withClosedNotice<T extends {
  application_id: string | null; group_key: unknown; group_state: GroupAnalysisState; application_status?: unknown;
}>(client: Pick<SupabaseClient<Database>, 'from'>, companyId: string,
  recruitment: { id: string; position_id: string; status: Recruitment['status'] },
  items: T[]): Promise<(T & { closed_notice?: string })[]> {
  const outdated = items.filter(i => i.group_key && i.group_state === 'stale' && isUuid(i.application_id));
  if (!outdated.length) return items;
  const { data: position, error } = await client.from('positions').select('status')
    .eq('company_id', companyId).eq('id', recruitment.position_id).maybeSingle();
  if (error || !position) throw new Error('Nie udało się wczytać stanowiska.');
  const statuses = new Map<string, Application['status']>();
  const missing: string[] = [];
  for (const i of outdated) {
    const id = i.application_id!.toLowerCase();
    // The recruitment RPC already returns the application status, the batch RPC does not.
    if (typeof i.application_status === 'string') statuses.set(id, i.application_status as Application['status']);
    else missing.push(id);
  }
  // Short id lists keep the URL small and every response far below the Data API row limit.
  for (let offset = 0; offset < missing.length; offset += 50) {
    const page = await client.from('applications').select('id,status')
      .eq('company_id', companyId).eq('recruitment_id', recruitment.id).in('id', missing.slice(offset, offset + 50));
    if (page.error) throw new Error('Nie udało się wczytać zgłoszeń.');
    for (const row of page.data) statuses.set(row.id.toLowerCase(), row.status);
  }
  const notices = new Map(outdated.map(i => {
    const status = statuses.get(i.application_id!.toLowerCase());
    if (!status) throw new Error('Nie udało się wczytać zgłoszeń.');
    return [i, closedProcessReason({ application: { status }, recruitment, position })] as const;
  }));
  return items.map(i => {
    const reason = notices.get(i);
    return reason ? { ...i, closed_notice: closedGroupNotice(reason) } : i;
  });
}
