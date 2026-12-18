-- R7 SC-019c (issue #656, docs/ROADMAP.md R7, „Prawdziwe płatności Stripe…”):
-- WERYFIKACJA and ASSESSMENT CENTER may be bought for REAL money through Stripe,
-- with a Fakturownia VAT invoice after the payment and a correction after a refund
-- (owner decision 20.11.2026, 18:29, point 5, docs/DECYZJE.md). The application
-- sells them LIVE only with SC19_LIVE_EXTENDED_PACKAGES_ENABLED=true (default off;
-- switching it on is the owner's decision). With the flag off nothing changes: the
-- application lists no LIVE package offer and refuses a LIVE package offer id, so no
-- LIVE package order is ever written.
--
-- ADDITIVE ONLY. New policies for the payment adapter's existing restricted roles
-- (sc19_p24_preview on skillcheck-preview, sc19_p24_checkout on production; each only
-- where it exists) and four function bodies redefined with the same signatures,
-- owner, grants, security definer and empty search_path. No table, column,
-- constraint, index, existing policy or row is changed or removed; the SC-010
-- erasure schema signature stays exactly the same (checked below).
--  * policy stripe_live_package_orders_<role> on sc19_stripe.package_orders: the roles
--    may also create, read and settle LIVE Stripe package orders of the KTIG account.
--    The TEST policy stays (policies are permissive, OR-ed). Prices stay pinned by the
--    existing check constraint package_orders_price_list (docs/cennik-2026-11-02.md:
--    WERYFIKACJA 615,00 zł / 60 CV, ASSESSMENT CENTER 1 499,00 zł / 50 CV, plus the
--    CV pool above the base from 20261121190000): no price changes here.
--  * sc19_stripe.grant_package: also grants a paid LIVE order (same receipt rules:
--    one grant per payment key, a key of a PRESELEKCJA order is refused).
--  * sc19_stripe.buyer: an unpaid LIVE package order counts for the checkout form.
--  * sc19_stripe.close_expired_order: the package branch also closes a LIVE order.
--  * sc19_stripe.invoice_buyer: company name and NIP also for a PAID LIVE package
--    order (VAT invoice and correction; the roles still have no direct access to NIP).
-- The invoice tables (sc19_stripe.invoices / refunds / invoice_corrections) already
-- take any LIVE order id; nothing to change there. Nothing deducts CV analyses on a
-- refund (as for PRESELEKCJA, the operator corrects a pool by hand).
--
-- Nothing here publishes an offer, grants credits, sets a price, stores a key or
-- switches sales on.
--
-- Code compatibility: the code shipped with this change works on the pre-migration
-- schema. With the flag on but without this migration a LIVE package checkout is
-- refused by the TEST-only policy (permission denied → SC19_PAYMENT_RETRY, nothing
-- charged: the order row is written before any Stripe session), and the invoice store
-- finds no LIVE package order.
-- Production: applied only through db-migrate-production after the owner's approval.
-- Rollback: supabase/rollbacks/20261218090000_r7_live_extended_packages_down.sql.
begin;

do $preflight$
begin
 if to_regclass('sc19_stripe.package_orders') is null or to_regclass('sc19_stripe.package_grants') is null
  or to_regclass('sc19_stripe.invoices') is null or to_regclass('sc19_stripe.order_closures') is null
  or to_regprocedure('sc19_stripe.grant_package(uuid,text)') is null
  or to_regprocedure('sc19_stripe.invoice_buyer(uuid)') is null
  or to_regprocedure('sc19_stripe.close_expired_order(uuid,text)') is null then
  raise exception 'r7_live_extended_packages_requires_r7_stripe_live' using errcode='55000';end if;
 if obj_description('sc19_stripe.grant_package(uuid,text)'::regprocedure, 'pg_proc') = 'r7_live_extended_packages' then
  raise exception 'r7_live_extended_packages_already_installed' using errcode='55000';end if;
 perform set_config('r7_live_extended_packages.signature_before', private.erasure_schema_signature(), true);
end $preflight$;

-- The ONE grant path for a paid package; TEST or LIVE. Otherwise the body of
-- 20261121150000_r7_stripe_packages.sql.
create or replace function sc19_stripe.grant_package(target_order uuid, payment_key text) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare o sc19_stripe.package_orders; prior uuid; ref text;
begin
 if payment_key is null or length(payment_key) not between 1 and 1024 then
  raise exception 'stripe_package_grant_invalid' using errcode='22023';end if;
 select * into o from sc19_stripe.package_orders where id=target_order for update;
 if not found or o.mode not in ('test','live') or o.status<>'awaiting_payment' or o.session_id is null then
  raise exception 'stripe_package_grant_invalid' using errcode='22023';end if;
 select g.order_id into prior from sc19_stripe.package_grants g where g.payment_key=grant_package.payment_key;
 if prior is not null then return prior;end if;
 if exists(select 1 from private.sc19_payment_grants g where g.payment_key=grant_package.payment_key) then
  raise exception 'stripe_package_receipt_reused' using errcode='23505';end if;
 insert into sc19_stripe.package_grants(payment_key, order_id) values (grant_package.payment_key, o.id);
 ref:='settlement:sc19:'||encode(sha256(convert_to(grant_package.payment_key,'UTF8')),'hex');
 insert into private.sc19_credit_journal(company_id, reason, delta, reference)
 values (o.company_id, 'paid_grant', o.credits, ref);
 insert into private.sc19_balances(company_id, plan, available) values (o.company_id, 'PRESELEKCJA', o.credits)
 on conflict (company_id) do update set plan='PRESELEKCJA',
  available=private.sc19_balances.available+excluded.available, updated_at=now();
 insert into sc19_commerce.entitlements(company_id, code, available) values (o.company_id, 'package:'||o.package_code, 1)
 on conflict (company_id, code) do update set available=sc19_commerce.entitlements.available+1;
 return null;
end;$$;
revoke all on function sc19_stripe.grant_package(uuid, text) from public, anon, authenticated;
comment on function sc19_stripe.grant_package(uuid, text) is 'r7_live_extended_packages';

-- Buyer data for the Stripe checkout form: an unpaid LIVE package order counts too.
-- Otherwise the body of 20261121180000_r7_stripe_expired_session.sql.
create or replace function sc19_stripe.buyer(target_company uuid)
returns table(company_name text, nip text)
language sql stable security definer set search_path='' as $$
 select c.name, a.nip from public.companies c
 left join private.sc19_trial_approvals a on a.company_id=c.id
 where c.id=target_company and (
  exists(select 1 from private.sc19_payment_orders o
   where o.company_id=target_company and o.provider='stripe' and o.status='awaiting_payment'
    and o.checkout_url is distinct from 'sc19:expired')
  or exists(select 1 from sc19_stripe.package_orders p
   where p.company_id=target_company and p.provider='stripe' and p.mode in ('test','live') and p.status='awaiting_payment'))
$$;
revoke all on function sc19_stripe.buyer(uuid) from public, anon, authenticated;

-- The package branch also closes a LIVE order. Otherwise the body of
-- 20261122090000_r7_stripe_live_invoices.sql.
create or replace function sc19_stripe.close_expired_order(target_order uuid, expired_session text) returns boolean
language plpgsql volatile security definer set search_path='' as $$
declare p private.sc19_payment_orders; k sc19_stripe.package_orders;
begin
 if target_order is null or expired_session is null or length(expired_session) not between 1 and 255 then
  raise exception 'stripe_order_close_invalid' using errcode='22023';end if;
 select * into p from private.sc19_payment_orders where id=target_order for update;
 if found then
  if p.checkout_url is not distinct from 'sc19:expired' then
   if p.session_id=expired_session then return false;end if;
   raise exception 'stripe_order_close_invalid' using errcode='22023';end if;
  if p.provider<>'stripe' or p.account<>'ktig-consulting' or p.mode not in ('test','live') or p.status<>'awaiting_payment'
   or p.session_id is distinct from expired_session
   or exists(select 1 from private.sc19_payment_grants g where g.order_id=p.id) then
   raise exception 'stripe_order_close_invalid' using errcode='22023';end if;
  insert into sc19_stripe.order_closures(order_id, company_id, order_source, session_id, reason)
  values (p.id, p.company_id, 'preselekcja', p.session_id, 'session_expired');
  update private.sc19_payment_orders set checkout_url='sc19:expired' where id=p.id;
  return true;
 end if;
 select * into k from sc19_stripe.package_orders where id=target_order for update;
 if not found then raise exception 'stripe_order_close_invalid' using errcode='22023';end if;
 if k.status='expired' then
  if k.session_id=expired_session then return false;end if;
  raise exception 'stripe_order_close_invalid' using errcode='22023';end if;
 if k.provider<>'stripe' or k.account<>'ktig-consulting' or k.mode not in ('test','live') or k.status<>'awaiting_payment'
  or k.session_id is distinct from expired_session
  or exists(select 1 from sc19_stripe.package_grants g where g.order_id=k.id) then
  raise exception 'stripe_order_close_invalid' using errcode='22023';end if;
 insert into sc19_stripe.order_closures(order_id, company_id, order_source, session_id, reason)
 values (k.id, k.company_id, 'package', k.session_id, 'session_expired');
 update sc19_stripe.package_orders set status='expired' where id=k.id;
 return true;
end;$$;
revoke all on function sc19_stripe.close_expired_order(uuid, text) from public, anon, authenticated;

-- Company name and NIP for the VAT invoice of a PAID LIVE Stripe order: PRESELEKCJA
-- (private.sc19_payment_orders) or a package (sc19_stripe.package_orders). Otherwise
-- the body of 20261122090000_r7_stripe_live_invoices.sql.
create or replace function sc19_stripe.invoice_buyer(target_order uuid)
returns table(company_name text, nip text)
language sql stable security definer set search_path='' as $$
 select c.name, a.nip from (
  select o.company_id from private.sc19_payment_orders o
  where o.id=target_order and o.provider='stripe' and o.account='ktig-consulting' and o.mode='live' and o.status='paid'
  union all
  select k.company_id from sc19_stripe.package_orders k
  where k.id=target_order and k.provider='stripe' and k.account='ktig-consulting' and k.mode='live' and k.status='paid'
 ) x
 join public.companies c on c.id=x.company_id
 left join private.sc19_trial_approvals a on a.company_id=c.id
$$;
revoke all on function sc19_stripe.invoice_buyer(uuid) from public, anon, authenticated;

do $roles$
declare r text;
begin
 foreach r in array array['sc19_p24_preview','sc19_p24_checkout'] loop
  continue when not exists(select 1 from pg_roles where rolname=r);
  execute format($p$create policy %I on sc19_stripe.package_orders to %I
   using (mode = 'live' and provider = 'stripe' and account = 'ktig-consulting')
   with check (mode = 'live' and provider = 'stripe' and account = 'ktig-consulting')$p$, 'stripe_live_package_orders_'||r, r);
 end loop;
end $roles$;

do $postflight$
begin
 if private.erasure_schema_signature() is distinct from current_setting('r7_live_extended_packages.signature_before') then
  raise exception 'r7_live_extended_packages_changed_erasure_schema' using errcode='55000';end if;
end $postflight$;

commit;
