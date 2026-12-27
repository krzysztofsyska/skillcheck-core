-- Manual rollback ONLY; never placed in supabase/migrations/ (would run forwards).
-- Rollback R1 SC-014l (20261227220000_r1_withdrawal_is_final.sql).
-- Restores the body of 20261106063720_sc_wer_c1_inventory_r12.sql: a direct status write can again
-- replace `withdrawn`. No data is touched: the migration stored nothing. `create or replace` keeps the
-- owner and the grants. Idempotent. Run with `psql -v ON_ERROR_STOP=1`.
begin;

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
 end if;
 return new;
end;$$;

-- The restored body must be exactly the reviewed one.
do $verify$
begin
 if encode(sha256(convert_to((select prosrc from pg_proc where oid='private.competency_marker_guard()'::regprocedure),'UTF8')),'hex')
   is distinct from '39389698d6a0d21680218759ac35dcda1ce53d4e66fc528850403ae44169b656' then
  raise exception 'r1_withdrawal_is_final_rollback_body_mismatch' using errcode='55000';end if;
end $verify$;

commit;
