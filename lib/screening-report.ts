import type { ScreeningRating } from './supabase/database.types';
import type { RequirementFlagRow } from './requirement-flags.ts';
import { groupStateNotice, type GroupAnalysisState } from './cv-bulk.ts';
export type { GroupAnalysisState };

export const REPORT_VERSION = 'screening-report-v1';
export const MAX_REPORT_APPLICATIONS = 500;
export const reasonLabels = {
  eligible: 'W rankingu', insufficient_evidence: 'Za mało ocenionych kryteriów',
  no_human_review: 'Oczekuje na sprawdzenie przez człowieka', needs_reanalysis: 'Wymaga ponownej analizy',
  stale: 'Wynik nieaktualny', pending: 'Analiza oczekuje', processing: 'Analiza trwa',
  failed: 'Analiza nie powiodła się', cancelled: 'Analiza anulowana',
  no_completed_result: 'Brak ukończonego wyniku', result_incomplete: 'Wynik niekompletny',
  review_inconsistent: 'Historia oceny wymaga sprawdzenia',
} as const;
export const ratingLabels: Record<ScreeningRating, string> = {
  below: 'Poniżej wymagań', meets: 'Spełnia wymagania', above: 'Powyżej wymagań',
  insufficient_data: 'Brak wystarczających danych',
};
export const kindLabels = { task: 'Zadanie', kpi: 'KPI', competency: 'Kompetencja' };
export type ReportErrorCode = 'invalid' | 'unauthenticated' | 'not_found' | 'changed' | 'too_large' | 'unavailable' | 'audit_failed' | 'failed';
const errors: Record<ReportErrorCode, [number, string]> = {
  invalid: [400, 'Nieprawidłowe parametry raportu.'], unauthenticated: [401, 'Zaloguj się, aby otworzyć raport.'],
  not_found: [404, 'Nie znaleziono rekrutacji lub nie masz do niej dostępu.'],
  changed: [409, 'Dane raportu zmieniły się lub są niespójne. Odśwież raport i spróbuj ponownie.'],
  too_large: [413, 'Raport przekracza limit 500 zgłoszeń lub dopuszczalny rozmiar danych.'],
  unavailable: [503, 'Raport będzie dostępny po uruchomieniu rankingu i shortlisty dla tej rekrutacji.'],
  audit_failed: [503, 'Nie udało się zapisać wpisu o pobraniu raportu, więc plik nie został wydany. Spróbuj ponownie.'],
  failed: [500, 'Nie udało się przygotować raportu. Spróbuj ponownie.'],
};
export class ScreeningReportError extends Error {
  code: ReportErrorCode;
  status: number;
  constructor(code: ReportErrorCode) { super(errors[code][1]); this.code = code; this.status = errors[code][0]; }
}
export function requireReport(condition: unknown): asserts condition {
  if (!condition) throw new ScreeningReportError('changed');
}
export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
export function reportParameters(companyId: string, recruitmentId: string, size: unknown = undefined) {
  const targetSize = size === undefined ? 10 : typeof size === 'string' && /^(?:[5-9]|10)$/.test(size) ? Number(size) : NaN;
  if (!isUuid(companyId) || !isUuid(recruitmentId) || !Number.isInteger(targetSize)) throw new ScreeningReportError('invalid');
  return { companyId: companyId.toLowerCase(), recruitmentId: recruitmentId.toLowerCase(), targetSize };
}

export type RankingRow = {
  application_id: string; analysis_id: string | null; review_id: string | null;
  rank: number | null; rankable: boolean; eligibility_reason: keyof typeof reasonLabels;
  raw_score: number | null; coverage: number | null; total_criteria: number; known_criteria: number;
  below_count: number; meets_count: number; above_count: number; insufficient_data_count: number;
  suggested_shortlist: boolean; ranking_policy_version: string; shortlist_entry_id: string | null;
  shortlist_snapshot_current: boolean | null;
};
export type ShortlistRow = {
  entry_id: string; application_id: string; analysis_id: string; review_id: string;
  source: 'manual' | 'suggested'; selected_at: string; ranking_policy_version: string;
  raw_score_snapshot: number | null; coverage_snapshot: number | null;
  snapshot_current: boolean; policy_current: boolean;
};
function object(value: unknown): Record<string, unknown> {
  requireReport(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function id(value: unknown, nullable: true): string | null;
function id(value: unknown, nullable?: false): string;
function id(value: unknown, nullable = false): string | null {
  if (value === null && nullable) return null;
  requireReport(isUuid(value)); return value;
}
function text(value: unknown, max = 1000): string { requireReport(typeof value === 'string' && value.length <= max); return value; }
function bool(value: unknown): boolean { requireReport(typeof value === 'boolean'); return value; }
function numeric(value: unknown, max: number, nullable = false): number | null {
  if (value === null && nullable) return null;
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  requireReport(Number.isFinite(number) && number >= 0 && number <= max); return number;
}
function count(value: unknown): number { const n = numeric(value, 10000); requireReport(n !== null && Number.isInteger(n)); return n; }
export function parseRanking(value: unknown): RankingRow {
  const row = object(value);
  requireReport(typeof row.eligibility_reason === 'string' && Object.hasOwn(reasonLabels, row.eligibility_reason));
  const reason = row.eligibility_reason as RankingRow['eligibility_reason'];
  const result: RankingRow = {
    application_id: id(row.application_id), analysis_id: id(row.analysis_id, true), review_id: id(row.review_id, true),
    rank: row.rank === null ? null : count(row.rank), rankable: bool(row.rankable), eligibility_reason: reason,
    raw_score: numeric(row.raw_score, 100, true), coverage: numeric(row.coverage, 1, true),
    total_criteria: count(row.total_criteria), known_criteria: count(row.known_criteria),
    below_count: count(row.below_count), meets_count: count(row.meets_count), above_count: count(row.above_count),
    insufficient_data_count: count(row.insufficient_data_count), suggested_shortlist: bool(row.suggested_shortlist),
    ranking_policy_version: text(row.ranking_policy_version, 100), shortlist_entry_id: id(row.shortlist_entry_id, true),
    shortlist_snapshot_current: row.shortlist_snapshot_current === null ? null : bool(row.shortlist_snapshot_current),
  };
  requireReport(result.ranking_policy_version.length > 0);
  requireReport(result.rankable === (reason === 'eligible'));
  requireReport(result.rankable ? result.rank !== null && result.rank > 0 && result.raw_score !== null : result.rank === null && !result.suggested_shortlist);
  if (reason === 'eligible' || reason === 'insufficient_evidence') {
    requireReport(result.analysis_id && result.review_id);
    requireReport(result.known_criteria === result.below_count + result.meets_count + result.above_count);
    requireReport(result.total_criteria === result.known_criteria + result.insufficient_data_count);
  }
  return result;
}
export function parseShortlist(value: unknown): ShortlistRow {
  const row = object(value);
  requireReport(row.removed_at === null && (row.source === 'manual' || row.source === 'suggested'));
  const selected = text(row.selected_at, 100); requireReport(Number.isFinite(Date.parse(selected)));
  return {
    entry_id: id(row.entry_id), application_id: id(row.application_id), analysis_id: id(row.analysis_id), review_id: id(row.review_id),
    source: row.source, selected_at: selected, ranking_policy_version: text(row.ranking_policy_version, 100),
    raw_score_snapshot: numeric(row.raw_score_snapshot, 100, true), coverage_snapshot: numeric(row.coverage_snapshot, 1, true),
    snapshot_current: bool(row.snapshot_current), policy_current: bool(row.policy_current),
  };
}
// Step 3 evidence-matrix rows carry a human-verified evidence state instead of a
// performance rating (their legacy rating is a neutral placeholder).
export const matrixVerdictLabels = {
  supported: 'Potwierdzone w CV', partial: 'Częściowo potwierdzone', missing: 'Brak informacji w CV',
  contradicted: 'Sprzeczne dane', rejected: 'Wiersz odrzucony przez rekrutera',
} as const;
export type MatrixVerdict = keyof typeof matrixVerdictLabels;
export type ReportCriterion = {
  id: string; kind: keyof typeof kindLabels; text: string;
  aiRating: ScreeningRating; rating: ScreeningRating; reviewedChange: boolean;
  matrixVerdict: MatrixVerdict | null;
  explanation: string | null; evidence: { start: number; end: number; quote: string }[];
};
export type ReportApplication = { ranking: RankingRow; shortlist: ShortlistRow | null; criteria: ReportCriterion[] };
export type PreselectionGroupKey = 'passed' | 'review' | 'rejected';
export const preselectionGroupLabels: Record<PreselectionGroupKey, string> = {
  passed: 'Przeszli sito', review: 'Do decyzji rekrutera', rejected: 'Nie spełniają kryteriów',
};
/** Evidence-matrix (v2) analyses are never auto-scored by the SC-008 ranking (Step 3 rule):
 * after human review they stay "insufficient_evidence" and their score lives in the preselection
 * groups. The report says so instead of the misleading "too few rated criteria / 0%".
 * Criteria are loaded only for reviewed rows, so this is true only after a human review. */
type StatusInput = { ranking: { eligibility_reason: keyof typeof reasonLabels }; criteria: { matrixVerdict: unknown }[] };
export function reviewedEvidenceAnalysis(app: StatusInput) {
  return app.ranking.eligibility_reason === 'insufficient_evidence' && app.criteria.some(c => c.matrixVerdict !== null);
}
/** Points to the groups table only when this application really has a group row in the report. */
export function rankingStatusLabel(app: StatusInput, hasGroup: boolean) {
  if (!reviewedEvidenceAnalysis(app)) return reasonLabels[app.ranking.eligibility_reason];
  return hasGroup ? 'Sprawdzone przez człowieka — wynik w tabeli grup' : 'Sprawdzone przez człowieka';
}
/** Automatic grouping from the AI evidence matrix (bulk CV intake). Needs no per-row review. */
export type ReportGroupRow = {
  application_id: string; candidate_name: string; group: PreselectionGroupKey; source: 'auto' | 'manual';
  raw_score: number | null; coverage: number | null;
  /** The underlying analysis no longer matches the position or CV (ranking says stale / needs re-analysis). */
  stale: boolean;
  /** The analysis is current but not yet reviewed by a human; the score is not shown (see groupAnalysisState). */
  unreviewed: boolean;
  /** SC-015i: outdated group of a finished process — the text shown instead of the call for a new analysis. */
  closed_notice?: string;
};
export type ScreeningReport = {
  version: typeof REPORT_VERSION; generatedAt: string; companyId: string; companyName: string;
  recruitmentId: string; recruitmentName: string; positionTitle: string; targetSize: number;
  requirements: { kind: keyof typeof kindLabels; text: string }[]; applications: ReportApplication[];
  groups?: ReportGroupRow[];
  /** SC-015 / #268. Oznaczenia wymagań konieczne/dodatkowe; brak = wszystko nieoznaczone.
   * Tylko dla widoku porównania — eksport CSV ich nie zawiera (decyzja właściciela 2026-11-04). */
  positionId?: string;
  requirementFlags?: RequirementFlagRow[];
};
/**
 * Currency of a saved preselection group (bulk CV intake), shared by the recruitment page, the batch
 * progress view, the recruitment report and its CSV (R2-O1).
 * - `stale`: the group was not computed from the analysis the SC-008 ranking uses now, or that analysis
 *   is outdated (CV or position change, re-analysis outside the batch, review inconsistent, needs
 *   re-analysis, incomplete result). A missing link or a malformed id also counts as stale (fail closed).
 * - `unreviewed`: the group's analysis is the current one (completed, `stale_at` empty, fresh — the
 *   ranking only links such an analysis), but no human has reviewed it yet. This is not outdated;
 *   the candidate report and the screening screen show the same analysis as current.
 * - `current`: the current analysis after human review. Only then is the saved score shown.
 */
export function groupAnalysisState(groupAnalysisId: unknown,
  ranking: { analysis_id: unknown; eligibility_reason: unknown } | undefined): GroupAnalysisState {
  if (!isUuid(groupAnalysisId) || !ranking || !isUuid(ranking.analysis_id)) return 'stale';
  // PostgreSQL UUIDs are case-insensitive; a differently cased Data API value must not make a current group appear stale.
  if (ranking.analysis_id.toLowerCase() !== groupAnalysisId.toLowerCase()) return 'stale';
  // A matching analysis UUID alone does not prove a valid, human-reviewed result.
  if (ranking.eligibility_reason === 'eligible' || ranking.eligibility_reason === 'insufficient_evidence') return 'current';
  if (ranking.eligibility_reason === 'no_human_review') return 'unreviewed';
  return 'stale';
}
/** Only a current, human-reviewed group shows its saved score as current. */
export function groupAnalysisCurrent(groupAnalysisId: unknown,
  ranking: { analysis_id: unknown; eligibility_reason: unknown } | undefined): boolean {
  return groupAnalysisState(groupAnalysisId, ranking) === 'current';
}
export function parseGroupRow(value: unknown): ReportGroupRow {
  const g = object(value);
  const applicationId = id(g.application_id);
  requireReport(typeof g.group_key === 'string' && Object.hasOwn(preselectionGroupLabels, g.group_key));
  requireReport(g.source === 'auto' || g.source === 'manual');
  return {
    application_id: applicationId, candidate_name: text(g.candidate_name, 300),
    group: g.group_key as PreselectionGroupKey, source: g.source as 'auto' | 'manual',
    raw_score: numeric(g.raw_score, 100, true), coverage: numeric(g.coverage, 1, true), stale: false, unreviewed: false,
  };
}
export function reportEvidence(value: unknown): ReportCriterion['evidence'] {
  requireReport(Array.isArray(value) && value.length <= 100);
  return value.map(item => {
    const e = object(item); const start = numeric(e.start, 1000000); const end = numeric(e.end, 1000000);
    requireReport(start !== null && end !== null && Number.isInteger(start) && Number.isInteger(end) && end >= start);
    return { start, end, quote: text(e.quote, 100000) };
  });
}
export function reportRating(value: unknown): ScreeningRating {
  requireReport(typeof value === 'string' && Object.hasOwn(ratingLabels, value)); return value as ScreeningRating;
}
export function reportMatrixVerdict(value: unknown): Exclude<MatrixVerdict, 'rejected'> {
  requireReport(typeof value === 'string' && value !== 'rejected' && Object.hasOwn(matrixVerdictLabels, value));
  return value as Exclude<MatrixVerdict, 'rejected'>;
}
export function reportText(value: unknown): string | null { return value === null ? null : text(value, 100000); }
export function shortlistLabel(entry: ShortlistRow | null) {
  return !entry ? 'Nie wybrano' : !entry.snapshot_current || !entry.policy_current ? 'Wybrano — wymaga ponownego sprawdzenia' : 'Wybrano przez człowieka';
}

// Quote every cell and neutralize spreadsheet formulas even after control/space prefixes.
export function csvCell(value: string | number | null): string {
  let input = value === null ? '' : String(value);
  // Spreadsheet importers may ignore invisible formatting characters before a
  // formula introducer. Treat these like whitespace instead of trusting the
  // first *visible* character; keep the original cell content after the quote.
  const formulaPrefix = /^[\s\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]*[=+@-]/;
  if (typeof value === 'string' && formulaPrefix.test(input)) input = "'" + input;
  input = input.replace(/\u0000/g, '');
  return '"' + input.replace(/"/g, '""') + '"';
}
export function screeningReportCsv(report: ScreeningReport): string {
  const rows: (string | number | null)[][] = [
    ['Wersja raportu', report.version], ['Wygenerowano (UTC)', report.generatedAt], ['Firma', report.companyName],
    ['Rekrutacja', report.recruitmentName], ['Stanowisko', report.positionTitle], ['Wielkość sugestii', report.targetSize],
    ['Informacja', 'Raport wspiera ocenę człowieka. Nie jest decyzją o zatrudnieniu. Brak danych nie oznacza niespełnienia wymagań.'],
    ['Wymagania aktualnego stanowiska'], ['Rodzaj', 'Treść'], ...report.requirements.map(r => [kindLabels[r.kind], r.text]), [],
    ['Zgłoszenie', 'Pozycja', 'Status', 'Wynik', 'Pokrycie', 'Ocenione kryteria', 'Wszystkie kryteria', 'Sugestia systemu', 'Shortlista człowieka',
      'Źródło wyboru', 'Wybrano (UTC)', 'Polityka', 'Analiza', 'Review', 'Kryterium', 'Rodzaj', 'Ocena AI', 'Ocena po review', 'Werdykt macierzy dowodów', 'Korekta człowieka', 'Uzasadnienie', 'Dowody'],
  ];
  for (const application of report.applications) {
    const { ranking: r, shortlist: s } = application;
    for (const criterion of application.criteria.length ? application.criteria : [null]) {
      rows.push([r.application_id, r.rank, rankingStatusLabel(application, !!report.groups?.some(g => g.application_id === r.application_id && !g.stale && !g.unreviewed)), r.raw_score, reviewedEvidenceAnalysis(application) ? null : r.coverage,
        r.known_criteria, r.total_criteria, r.suggested_shortlist ? 'Tak' : 'Nie', shortlistLabel(s),
        s?.source === 'manual' ? 'Ręczny' : s ? 'Z sugestii' : '', s?.selected_at ?? '', r.ranking_policy_version,
        r.analysis_id, r.review_id, criterion?.text ?? '', criterion ? kindLabels[criterion.kind] : '',
        criterion ? ratingLabels[criterion.aiRating] : '', criterion ? ratingLabels[criterion.rating] : '',
        criterion?.matrixVerdict ? matrixVerdictLabels[criterion.matrixVerdict] : '',
        criterion?.reviewedChange ? 'Tak' : 'Nie', criterion?.explanation ?? '',
        criterion?.evidence.map(e => `[${e.start}–${e.end}] ${e.quote}`).join('\n') ?? '']);
    }
  }
  if (report.groups?.length) {
    // Exports keep the SC-009 rule: candidates by application ID only, no names (the screen may show names).
    rows.push([], ['Preselekcja automatyczna (grupy z analizy AI, do weryfikacji przez człowieka)'],
      ['Zgłoszenie', 'Grupa', 'Wynik', 'Pokrycie', 'Źródło grupy', 'Aktualność']);
    for (const g of report.groups) rows.push([g.application_id, preselectionGroupLabels[g.group],
      // A historical classification stays visible, but its score and coverage must not be read as current.
      g.stale || g.unreviewed ? null : g.raw_score, g.stale || g.unreviewed ? null : g.coverage,
      g.source === 'manual' ? 'Przeniesione przez człowieka' : 'Automatycznie',
      g.stale ? g.closed_notice ?? groupStateNotice.stale : g.unreviewed ? groupStateNotice.unreviewed : 'Aktualny']);
  }
  const csv = '\uFEFF' + rows.map(row => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
  if (Buffer.byteLength(csv, 'utf8') > 10 * 1024 * 1024) throw new ScreeningReportError('too_large');
  return csv;
}
