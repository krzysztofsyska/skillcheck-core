-- Restore the original 20261007000200 operator function bodies without changing grants.
-- Use on isolated Preview (or as an explicitly approved corrective migration); never
-- run this on a live protected operator surface as a response to a lost factor.
begin;

create or replace function public.platform_operator_status() returns boolean language plpgsql security definer set search_path='' as $$
begin return private.is_platform_operator((select auth.uid())); end $$;

create or replace function private.is_platform_operator(target_user uuid) returns boolean language plpgsql security definer set search_path='' as $$
begin return exists(select 1 from public.platform_operators where user_id=target_user and revoked_at is null); end $$;

create or replace function public.grant_platform_operator(target_user uuid) returns text language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(6105,1);
  perform 1 from public.platform_operators where user_id=(select auth.uid()) and revoked_at is null for update;
  if not found then return 'sales_lead_forbidden'; end if;
  if not exists(select 1 from auth.users where id=target_user) then return 'sales_lead_invalid'; end if;
  insert into public.platform_operators(user_id,granted_by) values(target_user,(select auth.uid()))
    on conflict(user_id) do update set revoked_at=null,granted_by=excluded.granted_by;
  return 'ok';
end $$;

create or replace function public.revoke_platform_operator(target_user uuid) returns text language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(6105,1);
  perform 1 from public.platform_operators where user_id=(select auth.uid()) and revoked_at is null for update;
  if not found then return 'sales_lead_forbidden'; end if;
  if exists(select 1 from public.platform_operators where user_id=target_user and revoked_at is null)
    and (select count(*) from public.platform_operators where revoked_at is null)=1 then return 'sales_lead_last_operator'; end if;
  update public.platform_operators set revoked_at=clock_timestamp() where user_id=target_user and revoked_at is null;
  return 'ok';
end $$;

drop function private.platform_operator_assurance_ok(uuid);
drop function private.platform_operator_mfa_required();
drop function private.has_platform_operator_role(uuid);

commit;
