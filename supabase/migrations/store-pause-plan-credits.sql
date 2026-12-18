-- =============================================================================
-- Pausing pauses PLAN credits (Customer Data Protection Terms and privacy
-- policy, Dec 17, 2026): "A business can pause its plan credits during a billing
-- cycle ... Paused credits cannot be used until they are resumed. Pausing does
-- not carry credits forward: paused plan credits still expire at the end of the
-- same billing cycle." Idempotent; run in the Supabase SQL editor AFTER
-- store-plan-controls.sql (and its fix) and b2b-autopay.sql.
--
-- Before this file a pause refused every try-on, top-up credits included.
-- Now:
--   Paused    plan credits can't be spent; top-up credits still can.
--   Reserved  a reserve holds PLAN credits only (it is a pause of part of them,
--             released automatically b2b_reserve_release_days before the cycle
--             ends, or by the store).
--   Spending  free plan credits first, then top-up credits; paused or reserved
--             plan credits are skipped, never spent in place of a top-up credit.
--
-- consume_store_credit() is the live version read on 2026-12-18 with only the
-- spending part changed (marked NEW). If it has been edited since, compare first:
--   select pg_get_functiondef('public.consume_store_credit(text,text,uuid,uuid)'::regprocedure);
-- =============================================================================

create or replace function public.consume_store_credit(p_store_id text, p_feature text default 'tryon'::text,
                                                       p_device_id uuid default null::uuid, p_request_id uuid default null::uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s           public.b2b_stores;
  v_status    text;
  v_old_topup int;
  v_held      int;
  v_topup     int;
  v_plan      int;
  v_plan_free int;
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
  -- (NEW: a pause no longer refuses everything here; see the spending rule below.)
  if s.activated_at is null then
    return jsonb_build_object('allowed', false, 'reason', 'not_activated', 'credits_balance', s.credits_balance);
  end if;
  if v_status = 'trial' and s.trial_ends_at < now() then
    return jsonb_build_object('allowed', false, 'reason', 'trial_ended', 'credits_balance', s.credits_balance);
  end if;
  -- A cancelled plan ends with its cycle (no grace days); b2b_grace_days is 0 since b2b-autopay.sql.
  if s.renewal_at is not null
     and s.renewal_at + make_interval(days => case when s.plan_cancelled_at is not null then 0
                                                  else public.setting_int('b2b_grace_days', 0) end) < now() then
    return jsonb_build_object('allowed', false, 'reason', 'expired', 'credits_balance', s.credits_balance);
  end if;
  if not public.store_feature_enabled(p_store_id, p_feature) then
    return jsonb_build_object('allowed', false, 'reason', 'feature_disabled', 'credits_balance', s.credits_balance);
  end if;
  if s.credits_balance <= 0 then
    return jsonb_build_object('allowed', false, 'reason', 'no_credits', 'credits_balance', 0);
  end if;

  -- NEW: which credit to spend. Plan credits that aren't paused or reserved go
  -- first, then top-up credits. Paused or reserved plan credits are never spent.
  v_topup     := greatest(least(s.topup_credits, s.credits_balance), 0);
  v_plan      := s.credits_balance - v_topup;
  v_held      := least(public.store_reserve_held(s.reserved_credits, s.reserved_for, s.renewal_at), v_plan);
  v_plan_free := case when s.paused_at is not null then 0 else v_plan - v_held end;
  v_old_topup := s.topup_credits;

  if v_plan_free > 0 then
    -- A plan credit: the top-up credits stay as they are.
    update public.b2b_stores
       set credits_balance = credits_balance - 1,
           topup_credits   = least(topup_credits, credits_balance - 1),
           updated_at      = now()
     where store_id = p_store_id
    returning * into s;
  elsif v_topup > 0 then
    -- A top-up credit: the plan credits (paused or reserved) stay as they are.
    update public.b2b_stores
       set credits_balance = credits_balance - 1,
           topup_credits   = least(topup_credits, credits_balance) - 1,
           updated_at      = now()
     where store_id = p_store_id
    returning * into s;
  else
    return jsonb_build_object('allowed', false,
                              'reason', case when s.paused_at is not null then 'paused' else 'reserved' end,
                              'credits_balance', s.credits_balance);
  end if;

  insert into public.b2b_credit_ledger
    (store_id, delta, balance_after, reason, feature, device_id, topup_delta, request_id)
  values
    (p_store_id, -1, s.credits_balance, 'usage', p_feature, p_device_id,
     s.topup_credits - v_old_topup, p_request_id);

  return jsonb_build_object('allowed', true, 'reason', null, 'credits_balance', s.credits_balance);
end;
$$;

revoke execute on function public.consume_store_credit(text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.consume_store_credit(text, text, uuid, uuid) to service_role;

-- The credits view: same columns, two rules changed (NEW).
--   held_credits       reserved PLAN credits locked right now (no more than the plan credits)
--   spendable_credits  while paused: the top-up credits; otherwise usable - held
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
      else s.credits_balance - least(s.topup_credits, s.credits_balance)
    end as plan_credits
) c
cross join lateral (
  select least(public.store_reserve_held(s.reserved_credits, s.reserved_for, s.renewal_at),
               c.plan_credits) as held_credits
) h;

revoke all on public.b2b_store_credits from anon;
grant select on public.b2b_store_credits to authenticated, service_role;
