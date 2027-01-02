-- R1 SC-014ag (issue #1090): one read of the competency test state for the whole shortlist of a recruitment.
--
-- Gap: public.list_competency_test_attempts and public.list_competency_test_access read one application
-- at a time, take row locks on it, and neither tells whether a submitted test was assessed. A recruiter
-- had to open every shortlisted person to learn who already sent the answers.
--
-- Change: one NEW read-only function, public.list_recruitment_competency_test_states(recruitment). For
-- every person who is on the shortlist now (R1: an entry without removed_at) it returns only
-- {"applicationId": uuid, "state": text}. No answers, scores, quotes, reviewers, access codes, access ids
-- or dates.
--
-- States:
--  * withdrawn - the candidate withdrew or withdrew consent (as `cancelled` in list_competency_test_access);
--  * submitted - the answers were sent and nobody assessed them yet;
--  * started   - the candidate is solving the test, the time still runs;
--  * issued    - the access is valid and the test was not started yet;
--  * closed    - as started / issued, but private.competency_eligible refuses every use now, because the
--                application, the recruitment or the position is not active;
--  * assessed  - a person saved an assessment of exactly these answers (same submission digest). Every
--                saved version counts, also `insufficient_evidence`: there are no draft assessments;
--  * expired   - the time to start or to answer passed and nothing was sent;
--  * revoked   - the access was revoked before anything was sent;
--  * none      - no access was ever issued.
-- Sent answers stay `submitted` / `assessed` after a revocation, because staff can still read and assess
-- them (public.read_competency_test_response does not look at the revocation). One test has one access row
-- (a re-issued link only raises its revision), so a rotated access is counted once.
-- With several tests one person gets the state listed first above: what waits for the recruiter, then what
-- is still running, then what is finished.
--
-- Who: exactly the staff who read attempts today (private.competency_authority): the company owner and its
-- recruiters. A viewer, another company, an outsider and an unknown recruitment all get the same PT404.
-- The checks are repeated here without row locks: the helper takes `for share`, and the Data API runs a
-- STABLE function in a read-only transaction. The function writes nothing and never blocks a candidate.
-- Candidates frozen for erasure are left out, as RLS leaves them out of the shortlist on the page. During
-- restore isolation the read is refused with PT409, like the existing competency reads.
--
-- Purely additive: no table, column, policy, trigger, existing function or data changes, so the SC-010
-- erasure schema signature stays the same (checked below).
-- Code compatibility: the released code works before this migration (without the function the page says that
-- the states cannot be shown now) and after it.
-- Production: applied only through db-migrate-production after the owner's approval.
-- Rollback: supabase/rollbacks/20261228180000_r1_shortlist_test_states_down.sql.
begin;

do $preflight$
begin
 if to_regclass('private.competency_test_grants') is null or to_regclass('public.competency_test_attempts') is null
  or to_regclass('public.competency_test_review_entries') is null or to_regclass('public.recruitment_shortlist_entries') is null
  or to_regclass('private.erasure_execution_config') is null or to_regprocedure('private.erasure_candidate_frozen(uuid)') is null then
  raise exception 'r1_shortlist_test_states_dependency_missing' using errcode='55000';end if;
 perform set_config('r1_shortlist_test_states.signature_before',private.erasure_schema_signature(),true);
end $preflight$;

create function public.list_recruitment_competency_test_states(target uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r public.recruitments;process_open boolean;
begin
 select * into r from public.recruitments where id=target;
 if auth.uid() is null or r.id is null or not (
  exists(select 1 from public.companies c where c.id=r.company_id and c.owner_id=auth.uid())
  or exists(select 1 from public.company_members m where m.company_id=r.company_id and m.user_id=auth.uid() and m.role='recruiter')) then
  raise exception using errcode='PT404',message='Resource unavailable';end if;
 if exists(select 1 from private.erasure_execution_config where singleton and restore_isolated) then
  raise exception using errcode='PT409',message='Restore isolation required';end if;
 process_open:=r.status in ('draft','open') and exists(select 1 from public.positions p
  where p.company_id=r.company_id and p.id=r.position_id and p.status<>'archived');
 return (select coalesce(jsonb_agg(jsonb_build_object('applicationId',s.id,'state',s.state) order by s.id),'[]'::jsonb) from (
  select a.id,case
   when a.status='withdrawn' or a.competency_access_cancelled_at is not null or c.competency_access_cancelled_at is not null then 'withdrawn'
   else coalesce((select t.state from (
     select case
      when p.state='submitted' and exists(select 1 from public.competency_test_review_entries v where v.attempt_id=p.id
       and v.company_id=p.company_id and v.submission_digest=p.submission_digest) then 'assessed'
      when p.state='submitted' then 'submitted'
      when g.revoked_at is not null then 'revoked'
      when coalesce(p.deadline_at,g.start_by_at)<=clock_timestamp() then 'expired'
      when not process_open or a.status not in ('new','in_progress') then 'closed'
      when p.id is not null then 'started'
      else 'issued' end as state
     from private.competency_test_grants g
     left join public.competency_test_attempts p on p.grant_id=g.id and p.company_id=g.company_id and p.application_id=g.application_id
     where g.company_id=a.company_id and g.recruitment_id=a.recruitment_id and g.application_id=a.id
    ) t order by array_position(array['submitted','started','issued','closed','assessed','expired','revoked'],t.state) limit 1),'none') end as state
  from public.applications a join public.candidates c on c.company_id=a.company_id and c.id=a.candidate_id
  where a.company_id=r.company_id and a.recruitment_id=r.id
   and exists(select 1 from public.recruitment_shortlist_entries e where e.company_id=a.company_id
    and e.recruitment_id=a.recruitment_id and e.application_id=a.id and e.removed_at is null)
   and not private.erasure_candidate_frozen(a.candidate_id)
 ) s);
end;$$;

-- Strip every default grant (also hostile default ACLs), then the single role that reads attempts today.
do $acl$declare g record;begin
 for g in select distinct a.grantee,r.rolname from pg_proc p
  cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
  left join pg_roles r on r.oid=a.grantee
  where p.oid='public.list_recruitment_competency_test_states(uuid)'::regprocedure and a.grantee<>p.proowner loop
  if g.grantee=0 then revoke all on function public.list_recruitment_competency_test_states(uuid) from public;
  else execute format('revoke all on function public.list_recruitment_competency_test_states(uuid) from %I',g.rolname);end if;
 end loop;
end $acl$;
grant execute on function public.list_recruitment_competency_test_states(uuid) to authenticated;

do $postflight$
begin
 if private.erasure_schema_signature() is distinct from current_setting('r1_shortlist_test_states.signature_before') then
  raise exception 'r1_shortlist_test_states_changed_erasure_signature' using errcode='55000';end if;
 if not exists(select 1 from pg_proc where oid='public.list_recruitment_competency_test_states(uuid)'::regprocedure
   and pg_get_userbyid(proowner)='postgres' and prosecdef and provolatile='s' and proconfig=array['search_path=""']
   and proacl::text='{postgres=X/postgres,authenticated=X/postgres}') then
  raise exception 'r1_shortlist_test_states_definition_mismatch' using errcode='55000';end if;
end $postflight$;
commit;
