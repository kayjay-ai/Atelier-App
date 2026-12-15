-- =============================================================================
-- Cancel, pause and reserve for B2B stores: the "Credits, cancellation and
-- pausing" section of the Customer Data Protection Terms and the privacy policy
-- (frontend/lib/legal.ts). Idempotent; run in the Supabase SQL editor AFTER
-- b2b-payments.sql, b2b-store-credits.sql and store-credit-functions.sql.
--
-- Before running: this file replaces consume_store_credit() and
-- expire_b2b_stores(). The live database has been changed outside the repo
-- before, so first compare the live versions with the repo's
-- (store-credit-functions.sql and b2b-payments.sql):
--   select pg_get_functiondef('public.consume_store_credit(text,text,uuid,uuid)'::regprocedure);
--   select pg_get_functiondef('public.expire_b2b_stores()'::regprocedure);
--
-- The rules (business decision, Dec 2026):
--   Cancel   An active paid plan is marked cancelled. Plans are paid one cycle at
--            a time, so nothing is charged again anyway; cancelling means the
--            plan ends at the end of the current cycle with NO grace period
--            (the store keeps using its credits until then). Undo any time
--            before the cycle ends. Paying for any plan starts a new cycle and
--            clears the cancellation.
--   Pause    No one at the store can use Atelier's features (every AI call is
--            refused) and its credits are on hold. Pausing doesn't stop the
--            clock: plan credits still expire at the end of the cycle, as
--            always. Top-up credits are kept (they never expire). Resume any time.
--   Reserve  The store sets aside N credits for the last days of the cycle.
--            Day-to-day use can't spend them; they unlock by themselves
--            b2b_reserve_release_days (default 3) before the cycle ends, or when
--            the store releases them. A new cycle clears the reserve.
-- The store (Plan & Credits) and the company owner (owner portal) can do all
-- three, through the API only (store_plan_control(), service role).
-- =============================================================================

-- ── 1. State on the store row ────────────────────────────────────────────────
alter table public.b2b_stores add column if not exists plan_cancelled_at timestamptz;
alter table public.b2b_stores add column if not exists paused_at         timestamptz;
alter table public.b2b_stores add column if not exists reserved_credits  integer not null default 0;
-- The cycle end (renewal_at) the reserve belongs to: a reserve never outlives its cycle.
alter table public.b2b_stores add column if not exists reserved_for      timestamptz;
do $$ begin
  alter table public.b2b_stores add constraint b2b_stores_reserved_nonneg check (reserved_credits >= 0);
exception when duplicate_object then null; end $$;

insert into public.app_settings (key, value) values ('b2b_reserve_release_days', '3')
on conflict (key) do nothing;

-- ── 2. Who did what (cancel / undo / pause / resume / reserve) ───────────────
create table if not exists public.b2b_store_plan_events (
  id         uuid primary key default gen_random_uuid(),
  store_id   text not null references public.b2b_stores (store_id) on delete cascade,
  action     text not null check (action in ('cancel', 'undo_cancel', 'pause', 'resume', 'reserve')),
  credits    integer,                 -- reserve: the credits set aside (0 = released)
  actor      text not null check (actor in ('store', 'owner', 'admin')),
  actor_id   text,                    -- auth user id (store) or owner id
  created_at timestamptz not null default now()
);
create index if not exists b2b_store_plan_events_store_idx on public.b2b_store_plan_events (store_id, created_at desc);
alter table public.b2b_store_plan_events enable row level security;
drop policy if exists plan_events_own on public.b2b_store_plan_events;
create policy plan_events_own on public.b2b_store_plan_events for select to authenticated
  using (store_id = public.current_store_id() or public.is_admin());

-- ── 3. Reserved credits held right now (one rule, used by the view and consume)
-- Both run as their owner (security definer): the b2b_store_credits view is
-- read by the store app as the signed-in user, who may not call setting_int().
create or replace function public.store_reserve_release_days()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select public.setting_int('b2b_reserve_release_days', 3)
$$;

-- Held while the reserve's cycle is the current one and its last
-- b2b_reserve_release_days haven't started; 0 otherwise.
create or replace function public.store_reserve_held(
  p_reserved integer, p_reserved_for timestamptz, p_renewal_at timestamptz)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select case
    when coalesce(p_reserved, 0) > 0
     and p_reserved_for is not null
     and p_renewal_at = p_reserved_for
     and now() < p_renewal_at - make_interval(days => public.store_reserve_release_days())
    then p_reserved
    else 0
  end
$$;

revoke execute on function public.store_reserve_release_days() from public, anon;
revoke execute on function public.store_reserve_held(integer, timestamptz, timestamptz) from public, anon;
grant execute on function public.store_reserve_release_days() to authenticated, service_role;
grant execute on function public.store_reserve_held(integer, timestamptz, timestamptz) to authenticated, service_role;

-- ── 4. The credits view gains the new state (existing columns unchanged) ─────
--   paused             true while the store is paused
--   paused_at, plan_cancelled_at
--   reserved_credits   what the store set aside (may already be released)
--   held_credits       the part of the reserve locked right now
--   spendable_credits  what a try-on may spend now: usable - held; 0 while paused
--   reserve_releases_at when held credits unlock (null when nothing is held)
create or replace view public.b2b_store_credits
with (security_invoker = true) as
select
  s.store_id,
  c.plan_credits,
  c.topup_credits,
  c.plan_credits + c.topup_credits as usable_credits,
  public.store_effective_status(s.store_id) as effective_status,
  (s.paused_at is not null) as paused,
  s.paused_at,
  s.plan_cancelled_at,
  s.reserved_credits,
  h.held_credits,
  case when s.paused_at is not null then 0
       else c.plan_credits + c.topup_credits - h.held_credits end as spendable_credits,
  case when h.held_credits > 0
       then s.reserved_for - make_interval(days => public.store_reserve_release_days()) end
    as reserve_releases_at
from public.b2b_stores s
cross join lateral (
  select
    least(s.topup_credits, s.credits_balance) as topup_credits,
    case
      when s.renewal_at is not null and s.renewal_at <= now() then 0
      else s.credits_balance - least(s.topup_credits, s.credits_balance)
    end as plan_credits
) c
cross join lateral (
  select least(public.store_reserve_held(s.reserved_credits, s.reserved_for, s.renewal_at),
               c.plan_credits + c.topup_credits) as held_credits
) h;

revoke all on public.b2b_store_credits from anon;
grant select on public.b2b_store_credits to authenticated, service_role;

-- ── 5. Spending: refuse paused stores, keep reserved credits, no grace after cancel
-- store-credit-functions.sql's version plus three checks (marked NEW).
create or replace function public.consume_store_credit(
  p_store_id   text,
  p_feature    text default 'tryon',
  p_device_id  uuid default null,
  p_request_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  s           public.b2b_stores;
  v_status    text;
  v_old_topup int;
  v_held      int;
begin
  perform public.expire_store_plan_credits(p_store_id);
  select * into s from public.b2b_stores where store_id = p_store_id for update;
  if not found then
    return jsonb_build_object('allowed', false, 'reason', 'unknown_store', 'credits_balance', 0);
  end if;

  -- Same request again (a retry): it was already charged.
  if p_request_id is not null and exists (
    select 1 from public.b2b_credit_ledger
     where store_id = p_store_id and request_id = p_request_id and reason = 'usage'
  ) then
    return jsonb_build_object('allowed', true, 'reason', null,
                              'credits_balance', s.credits_balance, 'duplicate', true);
  end if;

  v_status := public.store_effective_status(p_store_id);
  if v_status in ('suspended', 'revoked') then
    return jsonb_build_object('allowed', false, 'reason', 'inactive', 'credits_balance', s.credits_balance);
  end if;
  -- NEW: paused by the store or its owner.
  if s.paused_at is not null then
    return jsonb_build_object('allowed', false, 'reason', 'paused', 'credits_balance', s.credits_balance);
  end if;
  if s.activated_at is null then
    return jsonb_build_object('allowed', false, 'reason', 'not_activated', 'credits_balance', s.credits_balance);
  end if;
  if v_status = 'trial' and s.trial_ends_at < now() then
    return jsonb_build_object('allowed', false, 'reason', 'trial_ended', 'credits_balance', s.credits_balance);
  end if;
  -- NEW: a cancelled plan ends with its cycle (no grace days).
  if s.renewal_at is not null
     and s.renewal_at + make_interval(days => case when s.plan_cancelled_at is not null then 0
                                                  else public.setting_int('b2b_grace_days', 7) end) < now() then
    return jsonb_build_object('allowed', false, 'reason', 'expired', 'credits_balance', s.credits_balance);
  end if;
  if not public.store_feature_enabled(p_store_id, p_feature) then
    return jsonb_build_object('allowed', false, 'reason', 'feature_disabled', 'credits_balance', s.credits_balance);
  end if;
  if s.credits_balance <= 0 then
    return jsonb_build_object('allowed', false, 'reason', 'no_credits', 'credits_balance', 0);
  end if;
  -- NEW: credits set aside for the end of the cycle can't be spent yet.
  v_held := least(public.store_reserve_held(s.reserved_credits, s.reserved_for, s.renewal_at), s.credits_balance);
  if s.credits_balance - v_held <= 0 then
    return jsonb_build_object('allowed', false, 'reason', 'reserved', 'credits_balance', s.credits_balance);
  end if;

  -- Plan credits first: top-up credits only drop once the balance reaches them.
  v_old_topup := s.topup_credits;
  update public.b2b_stores
     set credits_balance = credits_balance - 1,
         topup_credits   = least(topup_credits, credits_balance - 1),
         updated_at      = now()
   where store_id = p_store_id
  returning * into s;
  insert into public.b2b_credit_ledger
    (store_id, delta, balance_after, reason, feature, device_id, topup_delta, request_id)
  values
    (p_store_id, -1, s.credits_balance, 'usage', p_feature, p_device_id,
     s.topup_credits - v_old_topup, p_request_id);

  return jsonb_build_object('allowed', true, 'reason', null, 'credits_balance', s.credits_balance);
end;
$function$;

revoke execute on function public.consume_store_credit(text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.consume_store_credit(text, text, uuid, uuid) to service_role;

-- ── 6. Daily job: a cancelled plan is suspended at the end of its cycle ──────
-- b2b-payments.sql's version; the grace period is 0 days for a cancelled plan.
-- Logged as 'expired', so the store can still pay to start a plan again
-- (store_suspended_by_expiry()).
create or replace function public.expire_b2b_stores()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  n int := 0;
begin
  for r in
    select store_id from public.b2b_stores
    where renewal_at is not null and renewal_at <= now() and credits_balance > topup_credits
  loop
    perform public.expire_store_plan_credits(r.store_id);
  end loop;

  for r in
    select store_id, subscription_plan, plan_cancelled_at,
           (trial_ends_at is not null and renewal_at is null and trial_ends_at < now()) as trial_over
    from public.b2b_stores
    where status = 'active'
      and ((trial_ends_at is not null and renewal_at is null and trial_ends_at < now())
        or (renewal_at is not null
            and renewal_at + make_interval(days => case when plan_cancelled_at is not null then 0
                                                         else public.setting_int('b2b_grace_days', 7) end) < now()))
    for update
  loop
    update public.b2b_stores set status = 'suspended', updated_at = now() where store_id = r.store_id;
    insert into public.b2b_subscription_log (store_id, action, plan_id, note)
    values (r.store_id, case when r.trial_over then 'trial_ended' else 'expired' end, r.subscription_plan,
            case when r.plan_cancelled_at is not null and not r.trial_over
                 then 'plan cancelled — ended at the end of its cycle'
                 else 'auto-suspended by daily job' end);
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke execute on function public.expire_b2b_stores() from public, anon, authenticated;

-- ── 7. A new cycle clears the cancellation and the reserve ───────────────────
-- Any change of renewal_at to a future date is a new cycle: a paid plan
-- (apply_b2b_payment), an upgrade, or an admin renewal.
create or replace function public.b2b_stores_new_cycle()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.renewal_at is distinct from old.renewal_at and new.renewal_at is not null and new.renewal_at > now() then
    new.plan_cancelled_at := null;
    new.reserved_credits  := 0;
    new.reserved_for      := null;
  end if;
  return new;
end;
$$;

drop trigger if exists b2b_stores_new_cycle on public.b2b_stores;
create trigger b2b_stores_new_cycle
  before update of renewal_at on public.b2b_stores
  for each row execute function public.b2b_stores_new_cycle();

-- ── 8. The one way to change it (API, service role only) ─────────────────────
-- p_action: cancel | undo_cancel | pause | resume | reserve (p_credits; 0 releases).
-- Returns { ok: true } or { ok: false, error: <code> } — the API turns the code
-- into a message (backend/lib/b2bBilling.mjs, PLAN_CONTROL_ERRORS).
create or replace function public.store_plan_control(
  p_store_id text,
  p_action   text,
  p_credits  integer default null,
  p_actor    text default 'store',
  p_actor_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s       public.b2b_stores;
  v_cycle boolean;
  v_days  int := public.setting_int('b2b_reserve_release_days', 3);
  v_fail  text;
begin
  if p_action not in ('cancel', 'undo_cancel', 'pause', 'resume', 'reserve') then
    return jsonb_build_object('ok', false, 'error', 'bad_action');
  end if;
  if p_actor not in ('store', 'owner', 'admin') then
    return jsonb_build_object('ok', false, 'error', 'bad_actor');
  end if;

  perform public.expire_store_plan_credits(p_store_id);
  select * into s from public.b2b_stores where store_id = p_store_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown_store');
  end if;
  if public.store_effective_status(p_store_id) = 'revoked' then
    return jsonb_build_object('ok', false, 'error', 'inactive');
  end if;
  -- A paid cycle that is still running (a trial has nothing to cancel or reserve).
  v_cycle := s.subscription_plan is not null and s.renewal_at is not null and s.renewal_at > now();

  if p_action = 'cancel' then
    if not v_cycle then v_fail := 'no_active_plan';
    elsif s.plan_cancelled_at is null then
      update public.b2b_stores set plan_cancelled_at = now(), updated_at = now() where store_id = p_store_id;
      begin
        insert into public.b2b_subscription_log (store_id, action, plan_id, note)
        values (p_store_id, 'cancelled', s.subscription_plan,
                'cancelled by ' || p_actor || ' — ends ' || to_char(s.renewal_at at time zone 'Asia/Kolkata', 'DD Mon YYYY'));
      exception when check_violation then null; -- an older action list: b2b_store_plan_events has it anyway
      end;
    end if;

  elsif p_action = 'undo_cancel' then
    if s.plan_cancelled_at is not null then
      if not v_cycle then v_fail := 'plan_ended';
      else update public.b2b_stores set plan_cancelled_at = null, updated_at = now() where store_id = p_store_id;
      end if;
    end if;

  elsif p_action = 'pause' then
    if s.activated_at is null then v_fail := 'not_activated';
    elsif s.paused_at is null then
      update public.b2b_stores set paused_at = now(), updated_at = now() where store_id = p_store_id;
    end if;

  elsif p_action = 'resume' then
    if s.paused_at is not null then
      update public.b2b_stores set paused_at = null, updated_at = now() where store_id = p_store_id;
    end if;

  else -- reserve
    if p_credits is null or p_credits < 0 then v_fail := 'bad_credits';
    elsif p_credits = 0 then
      update public.b2b_stores set reserved_credits = 0, reserved_for = null, updated_at = now()
       where store_id = p_store_id;
    elsif not v_cycle then v_fail := 'no_active_plan';
    elsif now() >= s.renewal_at - make_interval(days => v_days) then v_fail := 'release_window';
    elsif p_credits > s.credits_balance then v_fail := 'too_many';
    else
      update public.b2b_stores set reserved_credits = p_credits, reserved_for = s.renewal_at, updated_at = now()
       where store_id = p_store_id;
    end if;
  end if;

  if v_fail is not null then
    return jsonb_build_object('ok', false, 'error', v_fail);
  end if;
  insert into public.b2b_store_plan_events (store_id, action, credits, actor, actor_id)
  values (p_store_id, p_action, case when p_action = 'reserve' then p_credits end, p_actor, p_actor_id);
  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.store_plan_control(text, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.store_plan_control(text, text, integer, text, text) to service_role;
