-- Manual rollback ONLY; never placed in supabase/migrations/ (would run forwards).
-- Rollback R1 SC-014k (20261223090000_r1_withdrawal_final_status.sql).
-- Restores the body of 20261106063720_sc_wer_c1_inventory_r12.sql: a withdrawal again
-- overwrites `hired` and `rejected` when the status changes after the application read it.
-- No data is touched: the migration stored nothing. `create or replace` keeps the owner
-- and the EXECUTE grants. Idempotent. Run with `psql -v ON_ERROR_STOP=1`.
begin;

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
 perform private.competency_revoke_applications(tenant,application_ids);
 perform private.competency_write_markers(tenant,ids,application_ids,reason,kind='confirmed_subject',kind='application');
 insert into private.competency_test_cancellations(company_id,candidate_ids,application_id,scope_kind,resolution_id,resolution_revision,reason,actor_id,request_key)
  values(tenant,ids,app.id,kind,resolution_id,expected_revision,reason,auth.uid(),request_key) returning id into result;
 return jsonb_build_object('withdrawn',true,'cancellationId',result,'scope',kind);
exception when invalid_text_representation or numeric_value_out_of_range then raise exception using errcode='PT422',message='Invalid withdrawal scope';
 when lock_not_available or unique_violation then raise exception using errcode='PT409',message='Withdrawal busy';end;$$;

-- The restored body must be exactly the reviewed one.
do $verify$
begin
 if encode(sha256(convert_to((select prosrc from pg_proc where oid='public.withdraw_competency_test_access(jsonb,uuid)'::regprocedure),'UTF8')),'hex')
   is distinct from 'a54952ebfd0abbe566d98a7c61dfdcffe7ca1900d51eedc85ea69dfc4305f275' then
  raise exception 'r1_withdrawal_final_status_rollback_body_mismatch' using errcode='55000';end if;
end $verify$;

commit;
