-- Core #649, operator MFA database boundary. Staged and inactive on install.
-- This changes existing authorization functions. Use production migration path A,
-- not the automatic additive publisher, and never activate this as a side effect.
begin;

-- Keep execution identities and ownership intact. The four existing definer
-- boundaries must run as the owner of the newly private invoker helpers.
do $preflight$
begin
  if exists (
    select 1 from pg_proc p
    where p.oid in (
      'public.platform_operator_status()'::regprocedure,
      'private.is_platform_operator(uuid)'::regprocedure,
      'public.grant_platform_operator(uuid)'::regprocedure,
      'public.revoke_platform_operator(uuid)'::regprocedure
    ) and (not p.prosecdef or pg_get_userbyid(p.proowner) <> current_user)
  ) then
    raise exception 'core_operator_mfa_unexpected_definer_owner' using errcode = '55000';
  end if;
end
$preflight$;

-- Keep enrolment possible with a first-factor session; role membership is not
-- assurance. Only the existing SECURITY DEFINER boundaries call this helper.
create function private.has_platform_operator_role(target_user uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.platform_operators
    where user_id = target_user and revoked_at is null
  );
$$;

-- Deliberately not a request value, GUC, app setting or writable row. Only a
-- separately reviewed database-owner migration can change the constant.
create function private.platform_operator_mfa_required()
returns boolean language sql stable set search_path = '' as $$
  select false;
$$;

create function private.platform_operator_assurance_ok(actor uuid)
returns boolean language plpgsql stable set search_path = '' as $$
begin
  if private.platform_operator_mfa_required() is false then
    return true;
  end if;
  -- The only enabled-state proof is the verified session's exact signed
  -- top-level claim, for the same actor. User/app metadata never counts.
  return coalesce(
    actor = (select auth.uid()) and (select auth.jwt()) -> 'aal' = '"aal2"'::jsonb,
    false
  );
end;
$$;

-- New helpers are internal, including if default privileges grant a broader
-- set of roles on this installation. Preserve existing function grants below.
do $acl$
declare g record;
begin
  revoke all on function private.has_platform_operator_role(uuid),
    private.platform_operator_mfa_required(), private.platform_operator_assurance_ok(uuid) from public;
  for g in
    select p.oid::regprocedure as signature, r.rolname
    from pg_proc p cross join lateral aclexplode(p.proacl) a
    join pg_roles r on r.oid = a.grantee
    where p.oid in (
      'private.has_platform_operator_role(uuid)'::regprocedure,
      'private.platform_operator_mfa_required()'::regprocedure,
      'private.platform_operator_assurance_ok(uuid)'::regprocedure
    ) and a.grantee <> p.proowner
  loop
    execute format('revoke all on function %s from %I', g.signature, g.rolname);
  end loop;
end
$acl$;

create or replace function public.platform_operator_status()
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  return private.has_platform_operator_role((select auth.uid()));
end;
$$;

create or replace function private.is_platform_operator(target_user uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_platform_operator_role(target_user) then
    return false;
  end if;
  return private.platform_operator_assurance_ok(target_user);
end;
$$;

-- These two RPCs intentionally use the live membership test under the existing
-- advisory + row lock, rather than a separate pre-lock read of the operator.
create or replace function public.grant_platform_operator(target_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(6105,1);
  perform 1 from public.platform_operators where user_id=(select auth.uid()) and revoked_at is null for update;
  if not found or not private.platform_operator_assurance_ok((select auth.uid())) then return 'sales_lead_forbidden'; end if;
  if not exists(select 1 from auth.users where id=target_user) then return 'sales_lead_invalid'; end if;
  insert into public.platform_operators(user_id,granted_by) values(target_user,(select auth.uid()))
    on conflict(user_id) do update set revoked_at=null,granted_by=excluded.granted_by;
  return 'ok';
end;
$$;

create or replace function public.revoke_platform_operator(target_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(6105,1);
  perform 1 from public.platform_operators where user_id=(select auth.uid()) and revoked_at is null for update;
  if not found or not private.platform_operator_assurance_ok((select auth.uid())) then return 'sales_lead_forbidden'; end if;
  if exists(select 1 from public.platform_operators where user_id=target_user and revoked_at is null)
    and (select count(*) from public.platform_operators where revoked_at is null)=1 then return 'sales_lead_last_operator'; end if;
  update public.platform_operators set revoked_at=clock_timestamp() where user_id=target_user and revoked_at is null;
  return 'ok';
end;
$$;

commit;
