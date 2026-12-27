-- R1 SC-014k (issue #781): a withdrawal never overwrites a final application status.
--
-- Gap (finding on PR #707): public.withdraw_competency_test_access locked the
-- application but did not look at its status again, and private.competency_write_markers
-- sets 'withdrawn' unconditionally. Only the server action checked the status, before
-- the call, so a `hired` or `rejected` committed in between was overwritten for good.
--
-- Change: one check in the `application` scope. When the locked row is `hired` or
-- `rejected` the function refuses with PT412, 'Application status is final' and the
-- status in DETAIL, before its first write (status, markers, grants, sessions and the
-- cancellation record stay as they were). Everything else is the reviewed body of
-- 20261106063720_sc_wer_c1_inventory_r12.sql, the only earlier definition:
--  * a retry with the request key of a saved withdrawal still returns the first result,
--    whatever the status is now, because the replay is answered before the check;
--  * `new` and `in_progress` work as before; `confirmed_subject` (consent withdrawal)
--    never changes a status and is not checked;
--  * authority is checked first (private.competency_lock_application), so a foreign
--    application still answers exactly like a missing one and its status is not revealed.
--
-- Locks: none added and the order is the same (candidate, application, company), all
-- NOWAIT. READ COMMITTED is enforced by private.erasure_lock_candidate, and SELECT ...
-- FOR UPDATE returns the newest committed row version, not the one of an older snapshot.
--
-- Function body only: same signature, owner, security definer, empty search_path,
-- volatility and EXECUTE grants; no table, column, constraint, trigger or data change,
-- so the SC-010 erasure schema signature stays the same (all checked below).
--
-- Code compatibility: the application code shipped with this change works on the
-- pre-migration schema (it only maps one more error code to an existing Polish message),
-- and the previous code works on the new schema (it shows its generic message).
-- Production: applied only through db-migrate-production after the owner's approval.
-- Rollback: supabase/rollbacks/20261223090000_r1_withdrawal_final_status_down.sql.
begin;

do $preflight$
begin
 -- Replace only the reviewed body, never a later change made elsewhere. The lock helper
 -- is pinned too: the check relies on it returning the row it has just locked.
 if not exists(select 1 from pg_proc where oid=to_regprocedure('public.withdraw_competency_test_access(jsonb,uuid)')
   and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='a54952ebfd0abbe566d98a7c61dfdcffe7ca1900d51eedc85ea69dfc4305f275'
   and pg_get_userbyid(proowner)='postgres' and prosecdef and provolatile='v' and proconfig=array['search_path=""'])
  or not exists(select 1 from pg_proc where oid=to_regprocedure('private.competency_lock_application(uuid,boolean,boolean)')
   and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='549bfbef57f08fd341921a9e3646b8e310879203bb7662e46895b88cd0cb4612') then
  raise exception 'r1_withdrawal_final_status_source_unreviewed' using errcode='55000';end if;
 perform set_config('r1_withdrawal_final_status.acl_before',
  (select coalesce(proacl::text,'<null>') from pg_proc where oid='public.withdraw_competency_test_access(jsonb,uuid)'::regprocedure),true);
 perform set_config('r1_withdrawal_final_status.signature_before',private.erasure_schema_signature(),true);
end $preflight$;

create or replace function public.withdraw_competency_test_access(scope jsonb,request_key uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare kind text;reason text;app public.applications;r private.erasure_subject_resolutions;expected_revision bigint;
 tenant uuid;ids uuid[];subject uuid;application_ids uuid[];application_id uuid;old private.competency_test_cancellations;
 result uuid;resolution_id uuid;
begin
 if request_key is null or jsonb_typeof(scope) is distinct from 'object' then
  raise exception using errcode='PT422',message='Invalid withdrawal scope';end if;
 kind:=scope->>'kind';reason:=scope->>'reason';
 if reason is null or reason not in ('candidate_withdrawn','consent_withdrawn') then
  raise exception using errcode='PT422',message='Invalid withdrawal reason';end if;
 if kind='application' then
  if (scope-array['kind','application_id','reason'])<>'{}'::jsonb or scope->>'application_id' is null
   or reason<>'candidate_withdrawn' then raise exception using errcode='PT422',message='Invalid application withdrawal';end if;
  app:=private.competency_lock_application((scope->>'application_id')::uuid,true,true);
  tenant:=app.company_id;ids:=array[app.candidate_id];application_ids:=array[app.id];
 elsif kind='confirmed_subject' then
  if (scope-array['kind','resolution_id','resolution_revision','reason'])<>'{}'::jsonb or scope->>'resolution_id' is null
   or jsonb_typeof(scope->'resolution_revision') is distinct from 'number' or scope->>'resolution_revision' !~ '^[1-9][0-9]*$' then
   raise exception using errcode='PT422',message='Invalid subject withdrawal';end if;
  resolution_id:=(scope->>'resolution_id')::uuid;expected_revision:=(scope->>'resolution_revision')::bigint;
  select * into r from private.erasure_subject_resolutions where id=resolution_id;
  if not found then raise exception using errcode='PT409',message='Subject resolution required';end if;
  tenant:=r.company_id;ids:=r.candidate_ids;
  if auth.uid() is null or not exists(select 1 from public.companies where id=tenant and owner_id=auth.uid()) then
   raise exception using errcode='PT404',message='Resource unavailable';end if;
  foreach subject in array ids loop
   perform private.erasure_lock_candidate(subject);
   if not exists(select 1 from public.candidates where id=subject and company_id=tenant) then
    raise exception using errcode='PT409',message='Subject resolution changed';end if;
  end loop;
  perform 1 from private.erasure_execution_config where singleton for share nowait;
  if exists(select 1 from private.erasure_execution_config where singleton and restore_isolated) then
   raise exception using errcode='PT409',message='Restore isolation required';end if;
  select * into r from private.erasure_subject_resolutions where id=resolution_id for share nowait;
  if r.id is null or r.company_id<>tenant or r.candidate_ids is distinct from ids or r.revision<>expected_revision
   or r.revision<>(select max(revision) from private.erasure_subject_resolutions where company_id=tenant and anchor_candidate_id=r.anchor_candidate_id)
   or ids is distinct from private.competency_resolution_closure(tenant,ids) then
   raise exception using errcode='PT409',message='Subject resolution changed';end if;
  select coalesce(array_agg(a.id order by a.id),'{}'::uuid[]) into application_ids from public.applications a
   where a.company_id=tenant and a.candidate_id=any(ids);
  foreach application_id in array application_ids loop
   perform 1 from public.applications where id=application_id for update nowait;
  end loop;
  perform private.competency_authority(tenant,true);
  if r.confirmed_by is distinct from auth.uid() then raise exception using errcode='PT409',message='Subject resolution required';end if;
 else raise exception using errcode='PT422',message='Invalid withdrawal scope';
 end if;
 select * into old from private.competency_test_cancellations c where c.company_id=tenant and c.actor_id=auth.uid()
  and c.request_key=withdraw_competency_test_access.request_key;
 if found then
  if old.scope_kind<>kind or old.reason<>reason or old.candidate_ids is distinct from ids
   or old.application_id is distinct from app.id or old.resolution_id is distinct from resolution_id
   or old.resolution_revision is distinct from expected_revision then raise exception using errcode='PT409',message='Request key reused';end if;
  return jsonb_build_object('withdrawn',true,'cancellationId',old.id,'scope',kind);
 end if;
 -- SC-014k: `app` is the row version read by competency_lock_application under FOR UPDATE,
 -- so this is the committed status and nobody can change it before this transaction ends.
 -- After the replay above (a retry gets its first result), before the first write below.
 if kind='application' and app.status in ('hired','rejected') then
  raise exception using errcode='PT412',message='Application status is final',detail=app.status;end if;
 perform private.competency_revoke_applications(tenant,application_ids);
 perform private.competency_write_markers(tenant,ids,application_ids,reason,kind='confirmed_subject',kind='application');
 insert into private.competency_test_cancellations(company_id,candidate_ids,application_id,scope_kind,resolution_id,resolution_revision,reason,actor_id,request_key)
  values(tenant,ids,app.id,kind,resolution_id,expected_revision,reason,auth.uid(),request_key) returning id into result;
 return jsonb_build_object('withdrawn',true,'cancellationId',result,'scope',kind);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='PT422',message='Invalid withdrawal scope';
 when lock_not_available or unique_violation then raise exception using errcode='PT409',message='Withdrawal busy';end;$$;

do $postflight$
begin
 if private.erasure_schema_signature() is distinct from current_setting('r1_withdrawal_final_status.signature_before') then
  raise exception 'r1_withdrawal_final_status_changed_erasure_signature' using errcode='55000';end if;
 if not exists(select 1 from pg_proc where oid='public.withdraw_competency_test_access(jsonb,uuid)'::regprocedure
   and encode(sha256(convert_to(prosrc,'UTF8')),'hex')='919fc23c45629fde37dfcd01796aa61ad4d075083fe7b7ea91380766b95fccd6'
   and pg_get_userbyid(proowner)='postgres' and prosecdef and provolatile='v' and proconfig=array['search_path=""']
   and coalesce(proacl::text,'<null>')=current_setting('r1_withdrawal_final_status.acl_before')) then
  raise exception 'r1_withdrawal_final_status_definition_mismatch' using errcode='55000';end if;
end $postflight$;
commit;
