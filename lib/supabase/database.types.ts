// Public API contract including SC-010-R4 retention scheduling.
// Keep API write restrictions below when comparing with generated Supabase types.
import type { ExerciseDefinition } from '../exercise-definition';
import type { BehaviorAreaKey, RequiredBehaviorLevel } from '../position-fields';
export type { BehaviorAreaKey, RequiredBehaviorLevel } from '../position-fields';
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];
type Timestamps = { created_at: string; updated_at: string };
type Entity = Timestamps & { id: string; company_id: string };
type Relationship<
  ForeignKeyName extends string,
  Columns extends string[],
  ReferencedRelation extends string,
  ReferencedColumns extends string[],
  IsOneToOne extends boolean = false,
> = {
  foreignKeyName: ForeignKeyName;
  columns: Columns;
  isOneToOne: IsOneToOne;
  referencedRelation: ReferencedRelation;
  referencedColumns: ReferencedColumns;
};
type Table<
  Row,
  Required extends keyof Row,
  Editable extends keyof Row,
  Relationships extends Relationship<string, string[], string, string[], boolean>[] = [],
  InsertRow = Pick<Row, Required> & Partial<Omit<Row, Required>>,
> = {
  Row: Row;
  Insert: InsertRow;
  Update: Partial<Pick<Row, Editable>>;
  Relationships: Relationships;
};
export type CompanyRole = "recruiter" | "viewer";
export type BehaviorRating = "insufficient_data" | "below" | "meets" | "above";
export type PositionSnapshot = {
  title: string;
  description: string | null;
  tasks: string[];
  kpis: string[];
  autonomy_level: number | null;
  required_competencies: string[];
  required_behaviors: string[];
};
export type Company = Timestamps & { id: string; name: string; owner_id: string };
export type CompanyMember = Timestamps & { company_id: string; user_id: string; role: CompanyRole };
export type CompanyProfile = Timestamps & {
  company_id: string; industry: string | null; description: string | null;
  website: string | null; size_band: "1-10" | "11-50" | "51-200" | "201-500" | "501+" | null;
  work_environment: string | null; company_values: string[];
};
export type Position = Entity & {
  title: string; description: string | null; tasks: string[]; kpis: string[];
  autonomy_level: number | null; required_behaviors: string[]; required_competencies: string[];
  status: "draft" | "active" | "archived";
};
export type Recruitment = Entity & {
  position_id: string; name: string; status: "draft" | "open" | "paused" | "closed";
  opened_at: string | null; closed_at: string | null;
};
export type CandidateRetentionRule = {
  data_class: 'candidate' | 'assessment' | 'screening' | 'communication' | 'audit' | 'external' | 'backup' | 'exports';
  trigger_event: 'record_created' | 'process_closed' | 'consent_revoked';
  duration_days: number; hold_review_days: number;
};
export type CandidateRetentionPolicy = {
  id: string | null; revision: number; rules: CandidateRetentionRule[];
  configured: boolean; owner_current: boolean; execution_enabled: false;
};
export type RetentionScheduleStatus = {
  revision: number; delegation_id: string | null; policy_revision: number | null;
  execution_mode: 'suggest_only' | 'automatic'; max_batch: number; revoked: boolean;
  owner_current: boolean; authorization_enabled: boolean; production_ready: false; blockers: string[]; last_tick_at: string | null;
  suggestions: number; authorized: number; holds?: number; blocked?: number; lag_seconds?: number | null; oldest_pending_at?: string | null; expired_leases?: number;
};
export type ErasureSubjectResolution = { id: string | null; revision: number; candidate_ids: string[]; owner_current: boolean };
export type CandidateErasurePreview = {
  scope_kind: 'candidate_record' | 'confirmed_subject'; candidate_count: number;
  counts: Record<string, number>; blockers: string[]; policy_revision: number; resolution_revision: number;
  manifest_hash: string; schema_signature: string; generated_at: string; expires_at: string; execution_enabled: false;
};
export type ContactChannel = "email" | "sms" | "voice";
export type ContactPermission = Entity & {
  candidate_id: string; recruitment_id: string | null; purpose: "verification_invitation";
  channel: ContactChannel; state: "unverified" | "revoked" | "blocked"; revision: number; source: "operator_recorded";
};
export type ContactWeekdayWindow = { weekday: number; start_minute: number; end_minute: number };
export type ContactPreferences = Entity & {
  candidate_id: string; revision: number; timezone: string; source: "operator_recorded";
  weekday_windows: ContactWeekdayWindow[]; blocked_channels: ContactChannel[];
};
export type CandidateCommunication = Entity & {
  recruitment_id: string; candidate_id: string; application_id: string; shortlist_entry_id: string;
  channel: ContactChannel; purpose: "verification_invitation"; state: "draft" | "cancelled";
  version: number; created_by: string; cancelled_at: string | null;
};
export type CandidateCommunicationEvent = {
  id: string; company_id: string; communication_id: string; actor_id: string; created_at: string;
  event_type: "draft_created" | "cancelled" | "permission_denied" | "preferences_changed";
};
export type CandidateCommunicationApproval = {
  id: string; company_id: string; communication_id: string; communication_version: number;
  receipt_id: string; contact_version: number; shortlist_entry_id: string; analysis_id: string;
  review_id: string; ranking_policy_version: string; approved_by: string; approved_at: string;
};
export type CommunicationApprovalStatus = { approval_id: string | null; is_current: boolean; reason: string };
export type Candidate = Entity & { first_name: string; last_name: string; email: string | null; phone: string | null };
export type Application = Entity & {
  recruitment_id: string; candidate_id: string;
  status: "new" | "in_progress" | "rejected" | "withdrawn" | "hired";
};
export type AssessmentStage = Entity & { recruitment_id: string; name: string; description: string | null; sequence: number };
export type CandidateAssessment = Entity & {
  recruitment_id: string; application_id: string; stage_id: string;
  status: "pending" | "in_progress" | "completed" | "skipped";
  score: number | null; notes: string | null; completed_at: string | null;
};
export type CandidateDocument = Entity & {
  candidate_id: string; source_text: string; redacted_text: string; version: number;
  status: "draft" | "reviewed"; reviewed_by: string | null; reviewed_at: string | null;
};
export type BehaviorAssessmentEntry = {
  id: string; company_id: string; recruitment_id: string; application_id: string;
  area_key: BehaviorAreaKey; version: number; rating: BehaviorRating; evidence: string;
  required_level: RequiredBehaviorLevel; position_id: string; position_updated_at: string;
  position_snapshot: PositionSnapshot;
  author_id: string; created_at: string;
};
export type ExerciseDefinitionEntry = {
  id: string; exercise_id: string; company_id: string; recruitment_id: string;
  version: number; definition: ExerciseDefinition; position_id: string; position_updated_at: string;
  position_snapshot: BehaviorAssessmentEntry['position_snapshot']; author_id: string; created_at: string;
};
/** One immutable AI proposal revision returned by the recruiter-only public RPC. */
export type ExerciseAiProposalReview = {
  definitionEntry: ExerciseDefinitionEntry;
  proposal: {
    id: string; provenance: Json; createdBy: string; createdAt: string;
    approvedBy: string | null; approvedAt: string | null; approvalMode: 'manual' | 'auto' | null;
  };
};
export type ExerciseObservationEntry = {
  id: string; company_id: string; recruitment_id: string; application_id: string;
  definition_entry_id: string; version: number; work_sample: string;
  observations: { criterionIndex: number; rating: BehaviorRating; evidence: string }[];
  author_id: string; created_at: string;
};
export type ScreeningRating = "insufficient_data" | "below" | "meets" | "above";
export type ScreeningEvidence = { start: number; end: number; quote: string };
export type ScreeningCriterionSnapshot = {
  id: string;
  kind: "task" | "kpi" | "competency";
  text: string;
};
export type ScreeningBindingSnapshot = {
  company_id: string;
  application_id: string;
  application_updated_at: string;
  recruitment_id: string;
  recruitment_updated_at: string;
  position_id: string;
  position_updated_at: string;
  document_id: string;
  document_version: number;
};
export type ScreeningAnalysisVersion = {
  id: string; company_id: string; recruitment_id: string; application_id: string;
  position_id: string; candidate_document_id: string; candidate_document_version: number;
  analysis_version: number; input_fingerprint: string; analysis_contract_hash: string;
  payload_schema_version: number; result_schema_version: number; prompt_version: string;
  provider: string; model: string; model_revision: string | null;
  execution_status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  input_cv_text_snapshot: string; criteria_snapshot: ScreeningCriterionSnapshot[];
  binding_snapshot: ScreeningBindingSnapshot; result_summary: Record<string, unknown> | null;
  overall_score: number | null; stale_at: string | null; stale_reason:
    | "application_changed" | "recruitment_changed" | "position_changed"
    | "candidate_document_changed" | "candidate_document_unreviewed"
    | "screening_contract_changed" | "manual_invalidation"
    | "input_changed_during_processing" | null;
  superseded_by_analysis_id: string | null; failure_code: string | null;
  failure_message: string | null; created_by: string; created_at: string;
  processing_started_at: string | null; completed_at: string | null;
  failed_at: string | null; updated_at: string; latest_review_version: number;
};
export type ScreeningAnalysisAttempt = {
  id: string; company_id: string; analysis_id: string; attempt_no: number;
  idempotency_key: string; status: "pending" | "processing" | "completed" | "failed" | "abandoned";
  lease_token_hash: string | null; lease_expires_at: string | null;
  provider_request_id: string | null; provider_response_id: string | null;
  input_tokens: number | null; output_tokens: number | null; cached_input_tokens: number | null;
  cost_amount: number | null; cost_currency: string | null; error_code: string | null;
  finalization_hash: string | null; created_at: string; started_at: string | null;
  finished_at: string | null;
};
export type ScreeningCriterionResult = {
  id: string; company_id: string; analysis_id: string; criterion_id: string;
  criterion_kind: "task" | "kpi" | "competency"; criterion_order: number;
  criterion_text_snapshot: string; rating: ScreeningRating; evidence: ScreeningEvidence[];
  explanation: string | null; confidence: number | null; created_at: string;
  verdict: "supported" | "partial" | "missing" | "contradicted" | null;
  missing_info: string | null; suggested_question: string | null;
  human_status: "unreviewed" | "accepted" | "rejected" | "edited";
  human_note: string | null; human_verdict: "supported" | "partial" | "missing" | "contradicted" | null;
  human_missing_info: string | null; human_suggested_question: string | null;
  human_evidence: ScreeningEvidence[] | null; updated_by: string | null; updated_at: string | null;
};
export type ScreeningResultReview = {
  id: string; company_id: string; analysis_id: string; review_version: number;
  reviewer_id: string; disposition: "approved" | "approved_with_changes" | "needs_reanalysis";
  review_note: string | null; created_at: string;
};
export type ScreeningCriterionReviewOverride = {
  id: string; company_id: string; review_id: string; criterion_result_id: string;
  rating_override: ScreeningRating | null; evidence_override: ScreeningEvidence[] | null;
  explanation_override: string | null; created_at: string;
};
export type ScreeningFindingInput = {
  criterion_id: string; rating: ScreeningRating; evidence: ScreeningEvidence[];
  explanation?: string | null; confidence?: number | null;
};
export type ScreeningReviewOverrideInput = {
  criterion_result_id: string; rating_override?: ScreeningRating | null;
  evidence_override?: ScreeningEvidence[] | null; explanation_override?: string | null;
};
export type ScreeningRankingEligibility =
  | "eligible" | "insufficient_evidence" | "result_incomplete" | "review_inconsistent"
  | "no_human_review" | "needs_reanalysis" | "processing" | "pending" | "failed"
  | "cancelled" | "stale" | "no_completed_result";
export type ScreeningRankingRow = {
  application_id: string; analysis_id: string | null; review_id: string | null;
  rank: number | null; rankable: boolean; eligibility_reason: ScreeningRankingEligibility;
  raw_score: number | null; coverage: number | null; total_criteria: number; known_criteria: number;
  below_count: number; meets_count: number; above_count: number; insufficient_data_count: number;
  suggested_shortlist: boolean; ranking_policy_version: string;
  shortlist_entry_id: string | null; shortlist_snapshot_current: boolean;
};
export type RecruitmentShortlistEntry = {
  id: string; company_id: string; recruitment_id: string; application_id: string;
  selected_by: string; selected_at: string; source: "manual" | "suggested";
  analysis_id: string; review_id: string; ranking_policy_version: string;
  raw_score_snapshot: number | null; coverage_snapshot: number; note: string | null;
  removed_at: string | null; removed_by: string | null;
};
export type RecruitmentShortlistRow = Omit<RecruitmentShortlistEntry, "id" | "company_id" | "recruitment_id"> & {
  entry_id: string; snapshot_current: boolean; policy_current: boolean;
};
export type Database = {
  public: {
    Tables: {
      candidate_contact_permissions: { Row: ContactPermission; Insert: never; Update: never; Relationships: [] };
      candidate_contact_preferences: { Row: ContactPreferences; Insert: never; Update: never; Relationships: [] };
      candidate_communication_approvals: { Row: CandidateCommunicationApproval; Insert: never; Update: never; Relationships: [] };
      candidate_communications: { Row: CandidateCommunication; Insert: never; Update: never; Relationships: [] };
      candidate_communication_events: { Row: CandidateCommunicationEvent; Insert: never; Update: never; Relationships: [] };
      recruitment_shortlist_entries: {
        Row: RecruitmentShortlistEntry;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"recruitment_shortlist_application_fkey", ["company_id", "recruitment_id", "application_id"], "applications", ["company_id", "recruitment_id", "id"]>,
          Relationship<"recruitment_shortlist_recruitment_fkey", ["company_id", "recruitment_id"], "recruitments", ["company_id", "id"]>,
          Relationship<"recruitment_shortlist_analysis_fkey", ["company_id", "analysis_id"], "screening_analysis_versions", ["company_id", "id"]>,
          Relationship<"recruitment_shortlist_review_fkey", ["company_id", "review_id"], "screening_result_reviews", ["company_id", "id"]>,
        ];
      };
      sales_leads: { Row: SalesLead; Insert: never; Update: never; Relationships: [] };
      platform_operators: { Row: PlatformOperator; Insert: never; Update: never; Relationships: [] };
      screening_criterion_review_overrides: {
        Row: ScreeningCriterionReviewOverride;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"screening_override_review_fkey", ["company_id", "review_id"], "screening_result_reviews", ["company_id", "id"]>,
          Relationship<"screening_override_criterion_fkey", ["company_id", "criterion_result_id"], "screening_criterion_results", ["company_id", "id"]>,
        ];
      };
      screening_result_reviews: {
        Row: ScreeningResultReview;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"screening_review_analysis_fkey", ["company_id", "analysis_id"], "screening_analysis_versions", ["company_id", "id"]>,
        ];
      };
      screening_criterion_results: {
        Row: ScreeningCriterionResult;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"screening_criterion_analysis_fkey", ["company_id", "analysis_id"], "screening_analysis_versions", ["company_id", "id"]>,
        ];
      };
      screening_analysis_attempts: {
        Row: ScreeningAnalysisAttempt;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"screening_attempt_analysis_fkey", ["company_id", "analysis_id"], "screening_analysis_versions", ["company_id", "id"]>,
        ];
      };
      screening_analysis_versions: {
        Row: ScreeningAnalysisVersion;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"screening_analysis_application_fkey", ["company_id", "recruitment_id", "application_id"], "applications", ["company_id", "recruitment_id", "id"]>,
          Relationship<"screening_analysis_recruitment_fkey", ["company_id", "recruitment_id"], "recruitments", ["company_id", "id"]>,
          Relationship<"screening_analysis_position_fkey", ["company_id", "position_id"], "positions", ["company_id", "id"]>,
          Relationship<"screening_analysis_document_fkey", ["company_id", "candidate_document_id"], "candidate_documents", ["company_id", "id"]>,
          Relationship<"screening_analysis_superseded_fkey", ["company_id", "superseded_by_analysis_id"], "screening_analysis_versions", ["company_id", "id"]>,
        ];
      };
      exercise_observation_entries: {
        Row: ExerciseObservationEntry;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"exercise_observation_entries_company_id_recruitment_id_app_fkey", ["company_id", "recruitment_id", "application_id"], "applications", ["company_id", "recruitment_id", "id"]>,
          Relationship<"exercise_observation_entries_company_id_recruitment_id_def_fkey", ["company_id", "recruitment_id", "definition_entry_id"], "exercise_definition_entries", ["company_id", "recruitment_id", "id"]>,
        ];
      };
      exercise_definition_entries: {
        Row: ExerciseDefinitionEntry;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"exercise_definition_entries_company_id_recruitment_id_fkey", ["company_id", "recruitment_id"], "recruitments", ["company_id", "id"]>,
          Relationship<"exercise_definition_entries_company_id_position_id_fkey", ["company_id", "position_id"], "positions", ["company_id", "id"]>,
        ];
      };
      behavior_assessment_entries: {
        Row: BehaviorAssessmentEntry;
        Insert: never;
        Update: never;
        Relationships: [
          Relationship<"behavior_assessment_entries_company_id_recruitment_id_appl_fkey", ["company_id", "recruitment_id", "application_id"], "applications", ["company_id", "recruitment_id", "id"]>,
          Relationship<"behavior_assessment_entries_company_id_position_id_fkey", ["company_id", "position_id"], "positions", ["company_id", "id"]>,
        ];
      };
      candidate_documents: {
        Row: CandidateDocument;
        Insert: Pick<CandidateDocument, "company_id" | "candidate_id" | "source_text" | "redacted_text">;
        Update: Pick<Partial<CandidateDocument>, "redacted_text">;
        Relationships: [
          Relationship<"candidate_documents_company_id_candidate_id_fkey", ["company_id", "candidate_id"], "candidates", ["company_id", "id"]>,
        ];
      };
      companies: Table<Company, "name" | "owner_id", "name", [], never>;
      company_members: Table<
        CompanyMember,
        "company_id" | "user_id",
        "role",
        [Relationship<"company_members_company_id_fkey", ["company_id"], "companies", ["id"]>]
      >;
      company_profiles: Table<
        CompanyProfile,
        "company_id",
        "industry" | "description" | "website" | "size_band" | "work_environment" | "company_values",
        [Relationship<"company_profiles_company_id_fkey", ["company_id"], "companies", ["id"], true>],
        never
      >;
      positions: Table<
        Position,
        "company_id" | "title",
        "title" | "description" | "tasks" | "kpis" | "autonomy_level" | "required_behaviors" | "required_competencies" | "status",
        [Relationship<"positions_company_id_fkey", ["company_id"], "companies", ["id"]>]
      >;
      recruitments: Table<
        Recruitment,
        "company_id" | "position_id" | "name",
        "name" | "status" | "opened_at" | "closed_at",
        [
          Relationship<"recruitments_company_id_fkey", ["company_id"], "companies", ["id"]>,
          Relationship<"recruitments_company_id_position_id_fkey", ["company_id", "position_id"], "positions", ["company_id", "id"]>,
        ]
      >;
      candidates: Table<
        Candidate,
        "company_id" | "first_name" | "last_name",
        "first_name" | "last_name" | "email" | "phone",
        [Relationship<"candidates_company_id_fkey", ["company_id"], "companies", ["id"]>]
      >;
      applications: Table<
        Application,
        "company_id" | "recruitment_id" | "candidate_id",
        "status",
        [
          Relationship<"applications_company_id_fkey", ["company_id"], "companies", ["id"]>,
          Relationship<"applications_company_id_recruitment_id_fkey", ["company_id", "recruitment_id"], "recruitments", ["company_id", "id"]>,
          Relationship<"applications_company_id_candidate_id_fkey", ["company_id", "candidate_id"], "candidates", ["company_id", "id"]>,
        ]
      >;
      assessment_stages: Table<
        AssessmentStage,
        "company_id" | "recruitment_id" | "name" | "sequence",
        "name" | "description" | "sequence",
        [
          Relationship<"assessment_stages_company_id_fkey", ["company_id"], "companies", ["id"]>,
          Relationship<"assessment_stages_company_id_recruitment_id_fkey", ["company_id", "recruitment_id"], "recruitments", ["company_id", "id"]>,
        ]
      >;
      candidate_assessments: Table<
        CandidateAssessment,
        "company_id" | "recruitment_id" | "application_id" | "stage_id",
        "status" | "score" | "notes" | "completed_at",
        [
          Relationship<"candidate_assessments_company_id_fkey", ["company_id"], "companies", ["id"]>,
          Relationship<"candidate_assessments_company_id_recruitment_id_applicatio_fkey", ["company_id", "recruitment_id", "application_id"], "applications", ["company_id", "recruitment_id", "id"]>,
          Relationship<"candidate_assessments_company_id_recruitment_id_stage_id_fkey", ["company_id", "recruitment_id", "stage_id"], "assessment_stages", ["company_id", "recruitment_id", "id"]>,
        ]
      >;
    };
    Views: {
      latest_exercise_observations: { Row: ExerciseObservationEntry; Relationships: [] };
      latest_behavior_assessments: { Row: BehaviorAssessmentEntry; Relationships: [] };
      latest_exercise_definitions: { Row: ExerciseDefinitionEntry; Relationships: [] };
    };
    Functions: {
      /** SC-PROCESS / #277 part A recruitment diagnostics (20261112140000_sc_process_diagnostics.sql).
       * The table lives in schema `process`, closed to API roles; these functions are
       * the only way in. Reads: any company member. Recording a diagnostic: owner or
       * recruiter of that company (42501 otherwise). A `change_budget` recommendation is
       * refused (22023) while any checklist area is `not_checked`.
       * Shapes: lib/process-diagnostics.ts, lib/process-metrics.ts. */
      /** SC-015-D candidate report CSV export audit (20261116120000_sc015d_candidate_report_export_audit.sql).
       * Re-checks company membership (viewer included), that the application belongs to
       * that company and recruitment (42501 otherwise, same error for foreign records)
       * and that the candidate is not withdrawn or frozen for erasure (55000). Appends
       * one row to `report_audit.candidate_report_exports` and returns its id. */
      record_candidate_report_export: {
        Args: {
          target_company: string; target_recruitment: string; target_application: string;
          export_kind: 'candidate_report_csv'; analysis_version?: number | null;
        };
        Returns: string;
      };
      /** SC-015-D2 read-only export history (20261116210000_sc015d2_candidate_report_export_history.sql).
       * Same membership and company -> recruitment -> application binding as
       * record_candidate_report_export (42501 otherwise, same error for foreign records).
       * At most 50 rows, newest first; no candidate data. */
      list_candidate_report_exports: {
        Args: { target_company: string; target_recruitment: string; target_application: string };
        Returns: { exported_at: string; actor_id: string; actor_role: 'owner' | 'recruiter' | 'viewer' | 'former_member'; is_me: boolean }[];
      };
      /** SC-015-D3 company-level export history (20261117090000_sc015d3_company_report_export_history.sql).
       * Company owner only (42501 for everyone else, same error for foreign or missing companies).
       * Default 100, at most 200 rows, newest first; keyset paging with before_at + before_id
       * (both or neither, 22023 otherwise). No e-mail and no candidate data. */
      list_company_report_exports: {
        Args: { target_company: string; row_limit?: number; before_at?: string; before_id?: string };
        Returns: {
          export_id: string; exported_at: string; actor_id: string;
          actor_role: 'owner' | 'recruiter' | 'viewer' | 'former_member'; is_me: boolean;
          recruitment_id: string; application_id: string;
        }[];
      };
      /** R6 #542 voice transcript reader (20261120180000_r6_voice_transcript_reader.sql). Security definer;
       * company owner or recruiter only, application bound to that company and recruitment (42501
       * otherwise, same error for foreign or missing records); withdrawn or frozen candidate 55000.
       * Completed calls of that application only; utterances only when transcript_state='available'
       * (past the 90-day retention: 'erased_retention'). Logs every read in report_audit.voice_transcript_reads. */
      read_voice_interview_transcripts: {
        Args: { target_company: string; target_recruitment: string; target_application: string };
        Returns: {
          call_no: number; call_at: string;
          transcript_state: 'available' | 'erased_retention' | 'not_received';
          utterances: { speaker: 'agent' | 'candidate'; text: string }[] | null;
        }[];
      };
      /** SC-AC-EXPORT-AUDIT (20261117120000_sc_ac_session_export_audit.sql). Security definer;
       * re-checks that the caller is the company owner or a recruiter and that the session
       * belongs to that company and recruitment (42501 otherwise, same error for foreign or
       * missing records). Appends one row to `report_audit.assessment_center_session_exports`
       * (identifiers, actor and role only) and returns its id. */
      record_assessment_center_session_export: {
        Args: { target_company: string; target_recruitment: string; target_session: string; export_kind: 'ac_session_csv' };
        Returns: string;
      };
      /** R0 SC-009a (20261127140000_sc009a_screening_report_export_audit.sql). Security definer; caller
       * must be a member of the company (owner, recruiter or viewer) and the recruitment must belong to
       * it (42501 otherwise, same error for foreign or missing records; 22023 for a wrong kind or a
       * shortlist size outside 5–10). Appends one row to `report_audit.screening_report_exports`
       * (company, recruitment, actor, role, kind, size only) and returns its id. */
      record_screening_report_export: {
        Args: { target_company: string; target_recruitment: string; export_kind: 'screening_report_csv'; target_size: number };
        Returns: string;
      };
      /** R3-AC-NAMES (20261117213000_ac_assessor_display_names.sql). Security definer; caller must be
       * the company owner or a recruiter and the recruitment must belong to the company (42501
       * otherwise, same error for foreign or missing records). Returns the account e-mail as
       * display name only for the company owner and current recruiters of that company. */
      ac_assessor_display_names: {
        Args: { target_company: string; target_recruitment: string };
        Returns: { user_id: string; display_name: string }[];
      };
      process_followup_create: {
        Args: { target_application: string; purpose: string; start_date: string; criteria: string; initial_result: string };
        Returns: string;
      };
      process_followup_grant: {
        Args: { target_case: string; target_user: string; allowed: boolean };
        Returns: undefined;
      };
      process_followup_record: {
        Args: { target_case: string; checkpoint: number; observation: Json };
        Returns: string;
      };
      process_followup_recruitment_metrics: {
        Args: { target_company: string; target_recruitment: string; checkpoint: number };
        Returns: Json;
      };
      process_followup_read: { Args: { target_application: string }; Returns: Json };
      process_record_diagnostic: {
        Args: {
          target_company: string; target_recruitment: string; diagnostic: Json;
          recommendation_kind: string; recommendation: string; expected_record_no: number;
        };
        Returns: number;
      };
      process_diagnostics_state: {
        Args: { target_company: string; target_recruitment: string };
        Returns: Json;
      };
      process_recruitment_metrics: {
        Args: { target_company: string; target_recruitment: string };
        Returns: Json;
      };
      /** SC-METHOD / #275 method profile (20261112100000_sc_method_profile.sql).
       * Tables live in schema `method`, closed to API roles; these functions are the
       * only way in. Reads: any company member. Draft, approval and binding: owner
       * or recruiter of that company (42501 otherwise). Shapes: lib/method-profile.ts. */
      method_profile_save_draft: {
        Args: { target_company: string; target_position: string; draft_content: Json; expected_revision: number };
        Returns: number;
      };
      method_profile_approve: {
        Args: { target_company: string; target_position: string; expected_revision: number };
        Returns: string;
      };
      method_profile_state: {
        Args: { target_company: string; target_position: string };
        Returns: Json;
      };
      method_profile_version: {
        Args: { target_company: string; target_version: string };
        Returns: Json | null;
      };
      method_bind_definition: {
        Args: { target_company: string; target_definition: string };
        Returns: string | null;
      };
      method_bind_recruitment_definitions: {
        Args: { target_company: string; target_recruitment: string };
        Returns: number;
      };
      method_definition_binding: {
        Args: { target_company: string; target_definition: string };
        Returns: Json | null;
      };
      /** SC-020-A brand configuration (20261109190000_sc020_brand_configuration.sql).
       * Writes and the editor state are owner-only (42501 otherwise); published
       * reads are for any company member. */
      brand_register_asset: {
        Args: { target_company: string; asset_kind: string; object_path: string; asset_mime: string; asset_size: number; asset_sha256: string };
        Returns: string;
      };
      brand_save_draft: {
        Args: { target_company: string; draft_config: Json; logo: string | null; favicon: string | null };
        Returns: string;
      };
      brand_publish_draft: {
        Args: { target_company: string; expected_draft: string; expected_updated_at: string };
        Returns: string;
      };
      brand_rollback: {
        Args: { target_company: string; target_version: string };
        Returns: string;
      };
      brand_published: {
        Args: { target_company: string };
        Returns: { version_id: string; version_no: number; config: Json; logo_asset_id: string | null;
          favicon_asset_id: string | null; published_at: string }[];
      };
      brand_asset: {
        Args: { target_company: string; target_asset: string };
        Returns: { object_path: string; mime: string; kind: string; byte_size: number; sha256: string }[];
      };
      brand_editor_state: {
        Args: { target_company: string };
        Returns: Json;
      };
      // SC-020-B: domeny klienta. Weryfikacja DNS/TLS celowo poza API (rola tenant_domain_verifier).
      tenant_domain_claim: {
        Args: { target_company: string; target_hostname: string; target_kind: "subdomain" | "custom" };
        Returns: { domain_id: string; status: string; verification_token: string }[];
      };
      tenant_domain_activate: { Args: { target_company: string; target_domain: string }; Returns: string };
      tenant_domain_deactivate: { Args: { target_company: string; target_domain: string }; Returns: string };
      tenant_domain_revoke: { Args: { target_company: string; target_domain: string }; Returns: string };
      tenant_domain_state: { Args: { target_company: string }; Returns: Json };
      tenant_domain_resolve: { Args: { target_host: string }; Returns: string | null };
      // SC-021-D: operator-only AI cost and margin reads (each re-checks the operator in the database).
      sc021_operator_ai_costs: {
        Args: { from_month: string; to_month: string; group_by: string };
        Returns: { group_key: string; group_label: string; company_id: string | null; company_name: string | null;
          attempts: number; operations: number; confirmed_count: number; placeholder_count: number; unpriced_count: number;
          unknown_count: number; released_count: number; reserved_count: number; bounds_exceeded_count: number;
          cost_micros: Json; confirmed_pln_minor: number | null; placeholder_pln_minor: number | null;
          fx_missing: boolean; fx_placeholder: boolean; fx_stale: boolean;
          live_reservations: number; reservations_unused_micros: Json }[];
      };
      sc021_operator_margin: {
        Args: { from_month: string; to_month: string; group_by: string };
        Returns: { group_key: string; group_label: string; company_id: string | null; company_name: string | null;
          paid_orders: number; revenue_gross_minor: number; revenue_net_minor: number; payments_without_amount: number;
          ai_cost_pln_minor: number | null; other_costs_minor: number; margin_minor: number | null;
          margin_status: 'confirmed' | 'estimated' | 'unavailable'; reasons: string[] }[];
      };
      sc021_operator_fx_rates: {
        Args: Record<PropertyKey, never>;
        Returns: { id: string; base_currency: 'USD' | 'EUR'; quote_currency: 'PLN'; rate_micros: number; valid_from: string;
          placeholder: boolean; source_note: string; created_at: string; from_migration: boolean }[];
      };
      sc021_operator_add_fx_rate: {
        Args: { request_key: string; base_currency: string; rate_micros: number; valid_from: string; source_note: string; placeholder: boolean };
        Returns: string;
      };
      sc021_operator_other_costs: {
        Args: { from_month: string; to_month: string; target_company?: string | null; page_offset?: number; page_size?: number };
        Returns: { id: string; period_month: string; company_id: string; company_name: string | null; package_code: string | null;
          category: 'payment_fee' | 'sms' | 'email' | 'other'; amount_minor: number; note: string | null; supersedes: string | null;
          superseded: boolean; created_at: string }[];
      };
      /** R7 (20261121140000_r7_voice_cost_cap_operator_view.sql): operator only (42501 otherwise), read only. */
      r7_operator_voice_cost_cap: {
        Args: Record<PropertyKey, never>;
        Returns: { month: string; cap_grosze: number; call_reserve_grosze: number; recorded_cost_grosze: number;
          in_flight_grosze: number; month_to_date_grosze: number; remaining_grosze: number; new_calls_blocked: boolean;
          reserve_exceeded: boolean; alert_recorded_at: string | null }[];
      };
      r7_operator_voice_owner_alerts: {
        Args: { result_limit?: number };
        Returns: { month: string; cause: 'dispatch' | 'call_cost' | 'reserve_exceeded'; cap_grosze: number;
          month_to_date_grosze: number; recorded_at: string }[];
      };
      sc021_operator_add_other_cost: {
        Args: { request_key: string; period_month: string; target_company: string; package_code: string | null; category: string;
          amount_minor: number; note: string | null; supersedes: string | null };
        Returns: string;
      };
      read_exercise_ai_proposal: {
        Args: { target_company: string; target_recruitment: string; target_definition: string };
        Returns: ExerciseAiProposalReview;
      };
      reserve_exercise_ai_generation: {
        Args: {target_company:string;target_recruitment:string;request_key:string;expected_position_updated_at:string;expected_company_updated_at:string|null;input_fingerprint:string};
        Returns: Json;
      };
      record_screening_ai_attempt: {
        Args: {attempt:Json};
        Returns: Json;
      };
      screening_attempt_tenant: {
        Args: {target_attempt:string};
        Returns: string;
      };
      finish_exercise_ai_generation: {
        Args: {target_company:string;target_recruitment:string;request_key:string;input_fingerprint:string;new_definition:Json|null;new_provenance:Json|null;error_code:string|null};
        Returns: Json;
      };
      edit_exercise_ai_proposal: {
        Args: {target_company:string;target_recruitment:string;target_definition:string;expected_position_updated_at:string;new_definition:Json;expected_current_position_updated_at:string};
        Returns:string;
      };
      reject_exercise_ai_proposal: {
        Args: {target_company:string;target_recruitment:string;target_definition:string;expected_position_updated_at:string;rejection_reason:string};
        Returns:string;
      };
      approve_exercise_ai_proposal: {
        Args: { target_company: string; target_recruitment: string; target_definition: string; expected_position_updated_at: string };
        Returns: string;
      };
      /** R1-SWITCH (20261117150000_exercise_ai_auto_release_api.sql). Security definer; owner or
       * recruiter of the company only, recruitment bound to the company (42501 otherwise, same error
       * for foreign or missing records). True = AI-drafted tasks are approved automatically. */
      read_exercise_ai_settings: {
        Args: { target_company: string; target_recruitment: string };
        Returns: boolean;
      };
      /** R1-SWITCH. Same access check as read_exercise_ai_settings; 55000 when the recruitment is
       * not draft/open or the position is archived. Delegates to exercise_ai.set_auto_release. */
      set_exercise_ai_auto_release: {
        Args: { target_company: string; target_recruitment: string; enabled: boolean };
        Returns: boolean;
      };
      /** R1-AUTO-ACCESS (20261117220000_r1_auto_competency_access.sql). Same access check as
       * read_exercise_ai_settings (42501). In auto mode only, issues competency test access for released
       * AI tests to shortlisted applications (R1 in the database); never returns a link secret. The
       * jsonb result is validated in lib/exercise-ai-auto-access.ts. */
      issue_exercise_ai_auto_access: {
        Args: { target_company: string; target_recruitment: string };
        Returns: Json;
      };
      ac_assign_pair: {Args:{application:string;revision:string;first_id:string;second_id:string};Returns:string};
      ac_find_pair: {Args:{application:string;revision:string};Returns:string|null};
      ac_read_pair: {Args:{pair_id:string};Returns:Json};
      ac_submit_sheet: {Args:{pair_id:string;sheet:Json};Returns:undefined};
      // SC-AC-SESSION (#276, 20261112120000_sc_ac_session_inventory_r16.sql). jsonb results are
      // validated in lib/assessment-center-session.ts; the tables are private and RPC-only.
      ac_session_create: {Args:{recruitment:string;session_title:string;competencies:string[]};Returns:string};
      ac_session_add_stage: {Args:{session:string;kind:string;stage_title:string;revision:string;counterpart:string|null};Returns:string};
      ac_session_remove_last_stage: {Args:{session:string};Returns:undefined};
      ac_session_add_finalist: {Args:{session:string;application:string};Returns:string};
      ac_session_remove_finalist: {Args:{session:string;application:string};Returns:undefined};
      ac_session_set_status: {Args:{session:string;next_status:string};Returns:undefined};
      ac_session_assign_pair: {Args:{session:string;stage:string;application:string;first_id:string;second_id:string};Returns:string};
      ac_record_reconciliation: {Args:{pair_id:string;decisions:Json};Returns:string};
      ac_confirm_reconciliation: {Args:{pair_id:string;verdict:string;note:string|null};Returns:undefined};
      ac_session_record_entry: {Args:{session:string;application:string;stage:string|null;entry_kind:string;entry:Json};Returns:string};
      ac_session_find: {Args:{recruitment:string};Returns:string|null};
      ac_session_read: {Args:{session:string};Returns:Json};
      /** SC-014ag: [{applicationId, state}] of the current shortlist, checked in lib/shortlist-test-states.ts. */
      list_recruitment_competency_test_states: { Args:{target:string}; Returns:Json };
      list_competency_test_access: { Args:{target:string}; Returns:Json };
      create_competency_test_grant: { Args:{target_application:string;target_definition:string;start_by:string;request_key:string}; Returns:Json };
      rotate_competency_test_grant: { Args:{target:string;expected_revision:number;request_key:string}; Returns:Json };
      revoke_competency_test_grant: { Args:{target:string;request_key:string}; Returns:Json };
      /** SC-014b: the app only ever sends the `application` scope; the database picks the candidate. */
      withdraw_competency_test_access: { Args:{scope:{kind:'application';application_id:string;reason:'candidate_withdrawn'};request_key:string}; Returns:Json };
      save_competency_test_review: { Args:{target:string;expected_version:number;observations:Json}; Returns:string };
      list_competency_test_attempts: { Args: { target:string }; Returns:Json };
      read_competency_test_response: { Args: { target:string }; Returns:Json };
      // SC-BULK-001 bulk CV intake (jsonb results are validated in lib/cv-bulk-runner.ts).
      cv_bulk_create_batch: { Args: { target_recruitment: string; request_key: string; files: Json }; Returns: Json };
      cv_bulk_register_item: { Args: { target_item: string; extracted: Json }; Returns: Json };
      cv_bulk_fail_item: { Args: { target_item: string; reason: string }; Returns: boolean };
      cv_bulk_close_upload: { Args: { target_batch: string }; Returns: number };
      cv_bulk_pump: { Args: { target_batch: string; contract?: Json | null; pricing?: Json | null }; Returns: Json };
      cv_bulk_worker_pump: {
        Args: { request_id: string; issued_at_ms: number; request_signature: string; contract?: Json | null; pricing?: Json | null };
        Returns: Json;
      };
      cv_bulk_finish_notification: {
        Args: { target_batch: string; outcome: string; request_id?: string | null; issued_at_ms?: number | null; request_signature?: string | null };
        Returns: boolean;
      };
      cv_bulk_batch_status: { Args: { target_batch: string }; Returns: Json };
      cv_bulk_recruitment_batches: { Args: { target_recruitment: string }; Returns: Json };
      get_preselection_groups: { Args: { target_recruitment: string }; Returns: Json };
      move_preselection_group: {
        Args: { target_application: string; new_group: string; expected_updated_at: string; move_note?: string | null };
        Returns: string;
      };
      get_preselection_group_history: { Args: { target_application: string }; Returns: Json };
      cv_ai_usage_stats: { Args: { since_days?: number }; Returns: Json };
      sc19_claim_trial: { Args: { target_company: string; supplied_nip: string }; Returns: number };
      // SC-FREE-AUTO-001 (20261103090000): automatic FREE from the MF VAT register.
      sc19_auto_claim_trial: {
        Args: {
          target_company: string; supplied_nip: string;
          mf_request_id: string; mf_status: string; mf_name: string;
          request_id: string; issued_at_ms: number; request_signature: string;
        };
        Returns: { outcome: 'granted' | 'refused'; available: number | null; reason: string | null }[];
      };
      sc19_auto_record_failure: {
        Args: {
          target_company: string; supplied_nip: string;
          failure_outcome: 'refused' | 'unavailable'; failure_code: string;
          request_id: string; issued_at_ms: number; request_signature: string;
        };
        Returns: undefined;
      };
      sc19_auto_free_precheck: {
        Args: { target_company: string; supplied_nip: string };
        Returns: { allowed: boolean; reason: string | null }[];
      };
      sc19_operator_set_auto_free: { Args: { enabled: boolean }; Returns: boolean };
      sc19_operator_auto_free_settings: {
        Args: Record<PropertyKey, never>;
        Returns: { auto_free_enabled: boolean; secret_configured: boolean; updated_at: string }[];
      };
      sc19_operator_auto_free_grants: {
        Args: Record<PropertyKey, never>;
        Returns: {
          company_id: string; company_name: string; nip: string; checked_at: string;
          outcome: 'granted' | 'refused' | 'unavailable'; error_code: string | null;
          granted_credits: number | null; used_credits: number | null; mf_status: string | null;
        }[];
      };
      sc19_operator_taken_trial_nips: {
        // Searchable by NIP, company name or company id: the listing is capped
        // at 200 rows and carries the only release form in the panel.
        Args: { search: string | null };
        Returns: {
          nip: string; company_id: string; company_name: string;
          approved_at: string | null; free_claimed: boolean; source: string;
        }[];
      };
      sc19_operator_release_trial_nip: {
        // `expected_company` is the company the operator was looking at. The
        // release is refused unless that company still holds the NIP.
        Args: { supplied_nip: string; release_reason: string; expected_company: string };
        Returns: { released_company_id: string; released_at: string }[];
      };
      sc19_operator_trial_nip_releases: {
        Args: Record<PropertyKey, never>;
        Returns: {
          nip: string; released_company_id: string | null; company_name: string | null;
          reason: string; released_at: string;
        }[];
      };
      // SC-CONSENT-001 (20261103090000): consent to commercial contact.
      // The source is NOT a parameter: this one always records 'company_panel'.
      marketing_consent_grant: {
        Args: { target_company: string; consent_version: string };
        Returns: string;
      };
      // 'registration' is written only here, and only against a server signature.
      // `declared_at` is when the customer ticked the box at sign-up (null when
      // the snapshot carried no usable time); it is inside the signature, and the
      // ledger stores it as the event time instead of the onboarding moment.
      marketing_consent_grant_registration: {
        Args: {
          target_company: string; consent_version: string; declared_at: string | null;
          request_id: string; issued_at_ms: number; request_signature: string;
        };
        Returns: string;
      };
      marketing_consent_withdraw: { Args: { target_company: string }; Returns: string };
      marketing_consent_state: {
        Args: { target_company: string };
        Returns: { event: 'granted' | 'withdrawn'; consent_version: string; consent_text: string; occurred_at: string }[];
      };
      sc19_operator_marketing_consents: {
        Args: { search?: string | null };
        Returns: { company_id: string; event: 'granted' | 'withdrawn'; consent_version: string; occurred_at: string }[];
      };
      // SC-DIGEST-001 (20261103090000): counts only, signed, no personal data.
      sc19_daily_digest: {
        Args: { window_start: string; window_end: string; request_id: string; issued_at_ms: number; request_signature: string };
        Returns: { registered: number; auto_free: number; awaiting_manual: number; marketing_consents: number }[];
      };
      sc19_get_balance: {
        Args: { target_company: string };
        Returns: { plan: 'FREE' | 'PRESELEKCJA'; available: number; free_claimed: boolean }[];
      };
      sc19_package_sizes: {
        Args: Record<PropertyKey, never>;
        Returns: { plan: 'FREE' | 'PRESELEKCJA'; credits: number }[];
      };
      pricing_published_packages: {
        Args: Record<PropertyKey, never>;
        Returns: { package_code: string; gross_minor: number; cv_included: number; cv_step: number;
          cv_max: number; overage_gross_per_cv_minor: number; sellable: boolean; vat_basis_points: number }[];
      };
      pricing_published_addons: {
        Args: Record<PropertyKey, never>;
        Returns: { code: string; name: string; unit: string; gross_minor: number }[];
      };
      /** Read-only checkout catalog. Requires an authenticated owner of a company
       * with an approved trial; raises 42501 otherwise. Creates no order. */
      sc19_checkout_offers: {
        Args: { target_company: string };
        Returns: {
          id: string; revision: string; plan: 'PRESELEKCJA'; amount_minor: number; currency: 'PLN';
          credits: number; terms_revision: string; terms_text: string; valid_until_ms: number;
        }[];
      };
      sc19_operator_companies: {
        Args: { search?: string | null };
        Returns: { company_id: string; company_name: string; created_at: string; plan: 'FREE' | 'PRESELEKCJA' | null; available: number | null; free_claimed: boolean; approved_nip: string | null; approved_at: string | null }[];
      };
      sc19_operator_package_policy: {
        Args: Record<PropertyKey, never>;
        Returns: { plan: 'FREE' | 'PRESELEKCJA'; credits: number; updated_at: string }[];
      };
      sc19_operator_set_package_policy: { Args: { target_plan: 'FREE' | 'PRESELEKCJA'; target_credits: number }; Returns: number };
      /** SC-019 offer publication. The reviewed offer (price, CV count, terms) is a
       * constant in the migration, so neither RPC takes an economic argument: the
       * operator decides whether to publish, never what. `published_*` is null
       * until something is published; `refusal` names why publishing is refused. */
      sc19_operator_published_offer: {
        Args: Record<PropertyKey, never>;
        Returns: {
          published_offer_id: string | null; published_revision: string | null;
          published_terms_revision: string | null; published_amount_minor: number | null;
          published_credits: number | null; published_valid_until_ms: number | null;
          published_at: string | null; expires_in_days: number | null; expiring_soon: boolean | null;
          revision_offer_id: string; revision_revision: string; revision_terms_revision: string;
          revision_amount_minor: number; revision_credits: number; revision_valid_until_ms: number;
          catalog_gross_minor: number | null; catalog_cv_included: number | null;
          catalog_sellable: boolean | null; policy_credits: number | null;
          publishable: boolean; refusal: string | null;
        }[];
      };
      sc19_operator_publish_offer: {
        Args: Record<PropertyKey, never>;
        Returns: {
          offer_id: string; revision: string; amount_minor: number; credits: number;
          terms_revision: string; valid_until_ms: number; published_at: string; withdrawn: number;
        }[];
      };
      sc19_operator_approve_trial: { Args: { target_company: string; supplied_nip: string; proof: string }; Returns: string };
      sc19_operator_grant_paid: { Args: { target_company: string; settlement_reference: string }; Returns: number };
      sc19_catalog_order_options: { Args: { target_company: string }; Returns: Json };
      sc19_catalog_orders: { Args: { target_company?: string }; Returns: Json };
      sc19_catalog_entitlements: { Args: { target_company: string }; Returns: Json };
      sc19_create_catalog_order: { Args: { target_company: string; request_key: string; expected_quote: Json; accepted: boolean }; Returns: string };
      sc19_cancel_catalog_order: { Args: { target_company: string; target_order: string }; Returns: undefined };
      sc19_settle_catalog_order: { Args: { target_order: string; settlement_reference: string; confirmed_gross: number; confirmed_currency: string }; Returns: undefined };
      configure_retention_schedule: {
        Args: { target_company: string; expected_revision: number; policy_revision: number; execution_mode?: 'suggest_only' | 'automatic'; max_batch?: number; request_key?: string | null };
        Returns: string;
      };
      revoke_retention_schedule: { Args: { target_company: string; expected_revision: number; request_key: string }; Returns: string };
      get_retention_suggestions: {
        Args: { target_company: string; before_created_at?: string; before_id?: string; page_size?: number };
        Returns: { id: string; anchor_candidate_id: string; status: 'suggested' | 'blocked' | 'authorized'; due_at: string | null; blockers: string[]; created_at: string; request_id: string | null }[];
      };
      get_retention_schedule: { Args: { target_company: string }; Returns: RetentionScheduleStatus };

      configure_candidate_retention_policy: {
        Args: { target_company: string; expected_revision: number; policy_rules: CandidateRetentionRule[]; request_key: string };
        Returns: string;
      };
      get_candidate_retention_policy: { Args: { target_company: string }; Returns: CandidateRetentionPolicy };
      confirm_erasure_subject: {
        Args: { target_candidate: string; candidate_ids: string[]; expected_revision: number; request_key: string };
        Returns: string;
      };
      get_erasure_subject_resolution: { Args: { target_candidate: string }; Returns: ErasureSubjectResolution };
      set_candidate_erasure_hold: { Args: { target_request: string; reason: 'legal_review' | 'active_purpose' | 'owner_review'; review_at: string; expires_at: string; request_key: string }; Returns: string };
      release_candidate_erasure_hold: { Args: { target_hold: string }; Returns: string };
      issue_candidate_erasure_preview: {
        Args: { target_candidate: string; scope_kind?: 'candidate_record' | 'confirmed_subject'; resolution_id?: string | null };
        Returns: CandidateErasurePreview & { preview_ticket_id: string };
      };
      request_candidate_erasure: { Args: { preview_ticket_id: string; request_key: string }; Returns: string };
      cancel_candidate_erasure: { Args: { target_request: string; expected_generation: number; request_key: string }; Returns: string };
      get_erasure_status: { Args: { target_request: string }; Returns: CandidateErasureStatus };
      get_candidate_erasure_status: { Args: { target_candidate: string }; Returns: CandidateErasureStatus | null };
      list_candidate_erasure_requests: {
        Args: { target_company: string; before_created_at?: string | null; before_id?: string | null; page_size?: number };
        Returns: CandidateErasureStatus[];
      };
      preview_candidate_erasure: {
        Args: { target_candidate: string; scope_kind?: 'candidate_record' | 'confirmed_subject'; resolution_id?: string | null };
        Returns: CandidateErasurePreview;
      };
      save_sales_pipeline: { Args: { target_lead: string; expected_version: number; new_stage: string; new_note: string; next_contact: string | null; linked_company: string | null }; Returns: string };
      list_sales_pipeline: { Args: { stage_filter?: string; due_filter?: string; page_offset?: number; target_lead?: string }; Returns: SalesPipelineRow[] };
      sales_pipeline_history: { Args: { target_lead: string; before_version?: number }; Returns: Pick<SalesPipelineRow, 'version' | 'stage' | 'note' | 'next_contact_on' | 'company_id' | 'created_at'>[] };
      find_sales_companies: { Args: { search_text: string }; Returns: { id: string; name: string }[] };
      approve_candidate_communication: {
        Args: { target_communication: string; expected_version: number; receipt_id: string; request_key: string };
        Returns: string;
      };
      get_communication_approval_status: {
        Args: { target_communication: string };
        Returns: CommunicationApprovalStatus[];
      };
      record_contact_permission: {
        Args: { target_candidate: string; target_recruitment: string | null; contact_channel: ContactChannel;
          permission_state: ContactPermission["state"]; evidence_ref: string | null; expected_revision: number; request_key: string };
        Returns: string;
      };
      set_contact_preferences: {
        Args: { target_candidate: string; contact_timezone: string; weekday_windows: ContactWeekdayWindow[];
          blocked_channels: ContactChannel[]; expected_revision: number; request_key: string };
        Returns: string;
      };
      prepare_candidate_communication: {
        Args: { target_application: string; target_shortlist: string; contact_channel: ContactChannel; request_key: string };
        Returns: string;
      };
      cancel_candidate_communication: {
        Args: { target_id: string; expected_version: number; request_key: string }; Returns: string;
      };
      get_candidate_communications: {
        Args: { target_application: string; after_created_at?: string | null; after_id?: string | null; page_size?: number };
        Returns: CandidateCommunication[];
      };
      get_candidate_communication_history: {
        Args: { target_id: string; after_created_at?: string | null; after_id?: string | null; page_size?: number };
        Returns: CandidateCommunicationEvent[];
      };
      get_screening_ranking: {
        Args: { target_recruitment: string; target_size?: number | null };
        Returns: ScreeningRankingRow[];
      };
      get_recruitment_shortlist: {
        Args: { target_recruitment: string; include_removed?: boolean | null };
        Returns: RecruitmentShortlistRow[];
      };
      add_recruitment_shortlist_entry: {
        Args: {
          target_application: string; entry_source: RecruitmentShortlistEntry["source"];
          expected_analysis_id: string; expected_review_id: string; expected_policy_version: string;
          entry_note?: string | null; target_size?: number | null;
        };
        Returns: string;
      };
      remove_recruitment_shortlist_entry: { Args: { target_entry: string }; Returns: string };
      claim_sales_mail: {
        Args: { target_lead: string | null; request_id: string; issued_at_ms: number; request_signature: string };
        Returns: { lead_id: string; email: string; template_version: string; lease_id: string }[];
      };
      finish_sales_mail: {
        Args: { target_lead: string; request_id: string; issued_at_ms: number; outcome: string; provider_id: string | null; request_signature: string };
        Returns: boolean;
      };
      submit_sales_lead: { Args: {
        idempotency_key: string; first_name: string; company_name: string; email: string;
        phone: string | null; needs: string; source_ip: string; issued_at_us: number; request_signature: string;
      }; Returns: { lead_id: string | null; result_code: string }[] };
      list_sales_leads: { Args: { result_limit?: number }; Returns: SalesLead[] };
      list_sales_leads_inbox: { Args: { result_limit?: number }; Returns: (Omit<SalesLead, 'idempotency_key' | 'fingerprint_hash'> & { closed_at: string | null })[] };
      close_sales_lead: { Args: { target_lead: string }; Returns: string };
      platform_operator_status: { Args: Record<PropertyKey, never>; Returns: boolean };
      grant_platform_operator: { Args: { target_user: string }; Returns: string };
      revoke_platform_operator: { Args: { target_user: string }; Returns: string };
      review_screening_result: {
        Args: {
          target_analysis: string;
          expected_review_version: number;
          new_disposition: ScreeningResultReview["disposition"];
          new_review_note: string | null;
          new_overrides?: ScreeningReviewOverrideInput[];
        };
        Returns: string;
      };
      retry_screening_analysis: {
        Args: { target_analysis: string; request_idempotency_key: string };
        Returns: { analysis_id: string; attempt_id: string; analysis_version: number }[];
      };
      fail_screening_attempt: {
        Args: {
          target_attempt: string;
          provided_lease_token: string;
          expected_input_fingerprint: string;
          expected_analysis_contract_hash: string;
          new_error_code: string;
          new_error_message?: string | null;
          new_provider_request_id?: string | null;
          new_input_tokens?: number | null;
          new_output_tokens?: number | null;
          new_cached_input_tokens?: number | null;
          new_cost_amount?: number | null;
          new_cost_currency?: string | null;
        };
        Returns: string;
      };
      review_screening_evidence_row: {
        Args: {
          target_company: string; target_analysis: string; target_criterion: string;
          expected_updated_at: string | null; next_status: "unreviewed" | "accepted" | "rejected" | "edited";
          next_note?: string | null; next_verdict?: "supported" | "partial" | "missing" | "contradicted" | null;
          next_missing_info?: string | null; next_question?: string | null;
          next_evidence?: ScreeningEvidence[] | null;
        };
        Returns: string;
      };
      complete_screening_evidence: {
        Args: {
          target_attempt: string; provided_lease_token: string;
          expected_input_fingerprint: string; expected_analysis_contract_hash: string;
          findings: unknown[]; new_provider_request_id?: string | null;
          new_provider_response_id?: string | null; new_input_tokens?: number | null;
          new_output_tokens?: number | null; new_cached_input_tokens?: number | null;
          new_cost_amount?: number | null; new_cost_currency?: string | null;
        };
        Returns: string;
      };
      complete_screening_analysis: {
        Args: {
          target_attempt: string;
          provided_lease_token: string;
          expected_input_fingerprint: string;
          expected_analysis_contract_hash: string;
          findings: ScreeningFindingInput[];
          new_provider_request_id?: string | null;
          new_provider_response_id?: string | null;
          new_input_tokens?: number | null;
          new_output_tokens?: number | null;
          new_cached_input_tokens?: number | null;
          new_cost_amount?: number | null;
          new_cost_currency?: string | null;
        };
        Returns: string;
      };
      claim_screening_attempt: {
        Args: { target_attempt: string };
        Returns: {
          analysis_id: string;
          attempt_id: string;
          lease_token: string;
          lease_expires_at: string;
          input_fingerprint: string;
          analysis_contract_hash: string;
          payload_schema_version: number;
          result_schema_version: number;
          prompt_version: string;
          provider: string;
          model: string;
          model_revision: string | null;
          input_cv_text_snapshot: string;
          criteria_snapshot: ScreeningCriterionSnapshot[];
        }[];
      };
      claim_screening_attempt_v2: {
        Args: { target_attempt: string };
        Returns: {
          analysis_id: string;
          candidate_document_id: string;
          attempt_id: string;
          lease_token: string;
          lease_expires_at: string;
          input_fingerprint: string;
          analysis_contract_hash: string;
          payload_schema_version: number;
          result_schema_version: number;
          prompt_version: string;
          provider: string;
          model: string;
          model_revision: string | null;
          input_cv_text_snapshot: string;
          criteria_snapshot: ScreeningCriterionSnapshot[];
        }[];
      };
      screening_attempt_result_schema_version: {
        Args: { target_attempt: string };
        Returns: number | null;
      };
      start_screening_analysis: {
        Args: {
          target_application: string;
          expected_input_fingerprint: string;
          expected_payload_schema_version: number;
          requested_result_schema_version: number;
          requested_prompt_version: string;
          requested_provider: string;
          requested_model: string;
          requested_model_revision: string | null;
          request_idempotency_key: string;
          force_reanalysis?: boolean;
        };
        Returns: {
          analysis_id: string;
          attempt_id: string | null;
          analysis_version: number;
          execution_status: ScreeningAnalysisVersion["execution_status"];
          reused: boolean;
        }[];
      };
      save_exercise_observations: { Args: { target_application: string; target_definition: string; expected_version: number; new_work_sample: string; new_observations: ExerciseObservationEntry['observations'] }; Returns: string };
      save_exercise_definition: { Args: { target_recruitment: string; target_exercise: string;
        new_definition: ExerciseDefinition; expected_version: number; expected_position_id: string;
        expected_position_updated_at: string }; Returns: string };
      save_behavior_assessment: { Args: { target_application: string; target_area: BehaviorAreaKey; new_rating: BehaviorRating;
        new_evidence: string; expected_version: number; expected_position_updated_at: string; expected_position_id: string }; Returns: string };
      review_candidate_document: { Args: { document_id: string; expected_version: number }; Returns: boolean };
      create_company: { Args: { company_name: string }; Returns: string };
      ensure_initial_company: { Args: { company_name: string }; Returns: string };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};
export type TableName = keyof Database["public"]["Tables"];
export type ViewName = keyof Database["public"]["Views"];
export type FunctionName = keyof Database["public"]["Functions"];
export type RelationName = TableName | ViewName;
export type Row<T extends RelationName> =
  T extends TableName
    ? Database["public"]["Tables"][T]["Row"]
    : T extends ViewName
      ? Database["public"]["Views"][T]["Row"]
      : never;
export type Insert<T extends TableName> = Database["public"]["Tables"][T]["Insert"];
export type Update<T extends TableName> = Database["public"]["Tables"][T]["Update"];

export type SalesLead = {
  id: string; idempotency_key: string; first_name: string; company_name: string;
  email: string; phone: string | null; needs: string; status: 'received';
  submitted_by: string | null; fingerprint_hash: string; created_at: string;
};
export type PlatformOperator = {
  user_id: string; granted_at: string; granted_by: string | null; revoked_at: string | null;
};

export type SalesPipelineRow = {
 id: string; first_name: string; company_name: string; email: string; phone: string | null;
 needs: string; created_at: string; stage: import('../sales-pipeline').SalesStage;
 note: string; next_contact_on: string | null; company_id: string | null;
 linked_company_name: string | null; version: number; closed_at: string | null; total_count: number;
};

export type CandidateErasureStatus = {
  request_id: string;
  company_id: string;
  status: 'authorized' | 'cancelled' | 'erasing' | 'active_data_erased';
  generation: number;
  scope_kind: 'candidate_record' | 'confirmed_subject';
  candidate_count: number;
  created_at: string;
  cancelled_at: string | null;
  execution_enabled: false;
  phase: 'local_frozen' | 'authorized' | 'cancelled' | 'erasing' | 'active_data_erased' | 'cancellation_pending' | 'ledger_pending';
  ledger_sequence?: number;
  pending_phase?: string | null;
  local_purged?: boolean;
  can_cancel: boolean;
  blockers: string[];
};
