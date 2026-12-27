-- R1 SC-014l (issue #787): a recorded withdrawal is never replaced by another application status.
--
-- Gap: `authenticated` may update public.applications.status, and private.competency_marker_guard
-- checked only the change to `withdrawn`, not the change away from it. A direct Data API write could
-- turn `withdrawn` into `hired`, `rejected`, `new` or `in_progress`, so the screens showed that status
-- although the withdrawal record and the test access markers say that the candidate withdrew.
-- SC-014k (20261223090000) covers the opposite direction.
--
-- Change: one check in the trigger function, the only thing added to the reviewed body of
-- 20261106063720_sc_wer_c1_inventory_r12.sql. A change of status away from `withdrawn` is refused with
-- PT412, 'Application withdrawal is final'. Unchanged: other columns of a withdrawn application, a
-- repeated `withdrawn`, every status without a withdrawal, inserts, deletes (erasure) and
-- `confirmed_subject`, which never changes a status. RLS still answers first: another company's row is
-- not visible to the update, so the trigger does not run and nothing is revealed.
--
-- Function body only: same owner, security invoker, empty search_path and no EXECUTE for API roles;
-- the triggers, tables, grants, policies and data stay as they are, so the SC-010 erasure schema
-- signature stays the same (all checked below).
--
-- Code compatibility: no application code writes this column directly, so the released code works
-- before and after this migration.
-- Production: applied only through db-migrate-production after the owner's approval.
-- Rollback: supabase/rollbacks/20261227220000_r1_withdrawal_is_final_down.sql.
begin;

do $preflight$
begin
 -- Replace only the reviewed body, never a later change made elsewhere.
 if not exists(select 1 from pg_proc where oid=to_regprocedure('private.competency_marker_guard()')
   and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='39389698d6a0d21680218759ac35dcda1ce53d4e66fc528850403ae44169b656'
   and pg_get_userbyid(proowner)='postgres' and not prosecdef and provolatile='v' and proconfig=array['search_path=""']) then
  raise exception 'r1_withdrawal_is_final_source_unreviewed' using errcode='55000';end if;
 perform set_config('r1_withdrawal_is_final.acl_before',
  (select coalesce(proacl::text,'<null>') from pg_proc where oid='private.competency_marker_guard()'::regprocedure),true);
 perform set_config('r1_withdrawal_is_final.signature_before',private.erasure_schema_signature(),true);
end $preflight$;

create or replace function private.competency_marker_guard() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.competency_access_cancelled_at is not null or new.competency_access_cancel_reason is not null
   or (tg_table_name='applications' and to_jsonb(new)->>'status'='withdrawn') then
   raise exception using errcode='42501',message='Controlled competency withdrawal required';end if;
 else
  if row(new.competency_access_cancelled_at,new.competency_access_cancel_reason) is distinct from
   row(old.competency_access_cancelled_at,old.competency_access_cancel_reason)
   and (current_user<>'competency_test_marker_writer' or old.competency_access_cancelled_at is not null
    or new.competency_access_cancelled_at is null or new.competency_access_cancel_reason is null) then
   raise exception using errcode='42501',message='Competency withdrawal marker is immutable';end if;
  if tg_table_name='applications' and to_jsonb(new)->>'status'='withdrawn'
   and to_jsonb(old)->>'status' is distinct from 'withdrawn'
   and current_user<>'competency_test_marker_writer' then
   raise exception using errcode='42501',message='Controlled competency withdrawal required';end if;
  -- SC-014l: a recorded withdrawal is final for everyone, the marker writer included. In a
  -- BEFORE ROW trigger `old` is the newest committed row version, also after a lock wait.
  if tg_table_name='applications' and to_jsonb(old)->>'status'='withdrawn'
   and to_jsonb(new)->>'status' is distinct from 'withdrawn' then
   raise exception using errcode='PT412',message='Application withdrawal is final',detail='withdrawn';end if;
 end if;
 return new;
end;$$;

do $postflight$
begin
 if private.erasure_schema_signature() is distinct from current_setting('r1_withdrawal_is_final.signature_before') then
  raise exception 'r1_withdrawal_is_final_changed_erasure_signature' using errcode='55000';end if;
 if not exists(select 1 from pg_proc where oid='private.competency_marker_guard()'::regprocedure
   and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='0beebec1096b553e469831f66070f427ab96b5bad63c14d5f7031d67d2759fcb'
   and pg_get_userbyid(proowner)='postgres' and not prosecdef and provolatile='v' and proconfig=array['search_path=""']
   and coalesce(proacl::text,'<null>')=current_setting('r1_withdrawal_is_final.acl_before'))
  or not exists(select 1 from pg_trigger where tgrelid='public.applications'::regclass and tgname='competency_application_marker_guard'
   and tgfoid='private.competency_marker_guard()'::regprocedure and tgenabled='O') then
  raise exception 'r1_withdrawal_is_final_definition_mismatch' using errcode='55000';end if;
end $postflight$;
commit;
