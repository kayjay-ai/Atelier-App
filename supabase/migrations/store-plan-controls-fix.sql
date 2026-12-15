-- =============================================================================
-- Fix for store-plan-controls.sql (2026-12-15): store logins failed with
-- "permission denied for function setting_int". The b2b_store_credits view is
-- read by the store app as the signed-in user, and the first version of that
-- migration called setting_int() (closed to signed-in users) from the view.
-- Now the view calls two security-definer helpers instead. Idempotent; run in
-- the Supabase SQL editor. (store-plan-controls.sql itself is corrected too, so
-- a fresh database only needs that file.)
-- =============================================================================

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

