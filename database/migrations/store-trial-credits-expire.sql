-- =============================================================================
-- Trial credits end with the trial (2026-12-20). Idempotent; run against RDS
-- as postgres (the view's owner) AFTER store-pause-plan-credits.sql.
--
-- The bug: b2b_store_credits counted a store's plan credits as usable until
-- renewal_at passed, but a store on a free trial has no renewal_at, only
-- trial_ends_at. So after a trial ended the view still reported the unspent
-- trial credits as usable (e.g. 97), while consume_store_credit() and the API
-- refused every try-on ("Your plan has ended"). The app showed credits left on a
-- store whose trial had ended.
--
-- Now: plan credits are 0 once the cycle has ended, whichever kind of cycle it
-- was: a paid plan (renewal_at passed) or a free trial that was never followed
-- by a plan (no renewal_at, trial_ends_at passed). Top-up credits are counted
-- as before. Only the plan_credits rule changes (marked NEW); the columns and
-- every other rule are store-pause-plan-credits.sql's version.
--
-- Before running, check the live view still matches that version:
--   select pg_get_viewdef('public.b2b_store_credits'::regclass, true);
-- =============================================================================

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
  case when s.paused_at is not null then c.topup_credits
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
      -- NEW: a free trial that ended without a plan after it.
      when s.renewal_at is null and s.trial_ends_at is not null and s.trial_ends_at <= now() then 0
      else s.credits_balance - least(s.topup_credits, s.credits_balance)
    end as plan_credits
) c
cross join lateral (
  select least(public.store_reserve_held(s.reserved_credits, s.reserved_for, s.renewal_at),
               c.plan_credits) as held_credits
) h;

revoke all on public.b2b_store_credits from anon;
grant select on public.b2b_store_credits to authenticated, service_role;
