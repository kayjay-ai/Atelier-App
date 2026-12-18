-- =============================================================================
-- Top-up rules for B2B stores (Customer Data Protection Terms and privacy
-- policy, Dec 17, 2026, plus the pack-per-plan table, Dec 2026).
-- Idempotent; run in the Supabase SQL editor AFTER b2b-payments.sql,
-- b2b-store-credits.sql and store-plan-controls.sql.
--
-- A store may buy a top-up only when ALL of these hold:
--   1. It has a paid monthly plan whose cycle is running (no trial, no grace
--      days after a cycle ends), and the store is not suspended or revoked.
--   2. The plan is not cancelled ("no new top-ups can be bought until" it
--      subscribes again).
--   3. The pack is offered with its plan (b2b_plans.topup_packs):
--        Starter   100, 500
--        Pro       100, 500, 1,000
--        Business  100, 500, 1,000, 1,200
--        Scale     100, 500, 1,000, 1,200
--   4. Its previous top-up credits are fully used (topup_credits = 0).
--   5. Its plan credits for the cycle are at 20% or less of the plan's credits.
--   6. It has bought fewer than 2 top-ups in the current billing cycle.
-- The API shows these (backend/lib/b2bBilling.mjs) and checks them before
-- creating an order; apply_b2b_payment() checks them again when the payment
-- arrives and holds a payment they no longer allow (status 'review') for
-- Atelier to refund.
--
-- How credits are spent is unchanged (b2b-payments.sql): one balance
-- (credits_balance) plus a top-up marker (topup_credits). Usage takes plan
-- credits first, and the marker only drops once the balance falls below it, so
-- the marker always equals the unused top-up credits. At the end of the cycle
-- the balance becomes the marker (expire_store_plan_credits): unused plan
-- credits expire, unused top-up credits carry forward and never expire.
--   e.g. 180 plan + 100 top-up = 280.  Used 80  → 200 left, 100 expire, 100 kept.
--                                      Used 180 → 100 left,   0 expire, 100 kept.
--                                      Used 250 →  30 left,   0 expire,  30 kept.
--
-- Top-ups (section 3 change b): only the bought credits are marked as top-up
-- credits. Before this file, a top-up marked the store's whole balance, so its
-- remaining plan credits stopped expiring too.
--
-- Built on the live database as read on 2026-12-18 (apply_b2b_payment,
-- b2b_apply_payment_core, consume_store_credit, expire_store_plan_credits,
-- store_effective_status; plan ids Starter/Pro/Business/Scale; packs
-- topup_100/500/1000/1200). If b2b_apply_payment_core has been edited since,
-- compare before running:
--   select pg_get_functiondef('public.b2b_apply_payment_core(text, boolean)'::regprocedure);
-- =============================================================================

-- ── 1. Which packs each plan offers ──────────────────────────────────────────
-- null = none (the retired Basic and Ultra plans, or a new plan until it is set).
-- Only filled where still empty, so re-running never undoes an admin's change.
alter table public.b2b_plans add column if not exists topup_packs text[];

update public.b2b_plans set topup_packs = array['topup_100', 'topup_500']
  where id = 'Starter' and topup_packs is null;
update public.b2b_plans set topup_packs = array['topup_100', 'topup_500', 'topup_1000']
  where id = 'Pro' and topup_packs is null;
update public.b2b_plans set topup_packs = array['topup_100', 'topup_500', 'topup_1000', 'topup_1200']
  where id in ('Business', 'Scale') and topup_packs is null;

-- ── 2. The rules, in one place ───────────────────────────────────────────────
-- Returns, for the API and apply_b2b_payment():
--   block               null when the store may buy a top-up, else why not:
--                       inactive | no_active_plan | plan_cancelled |
--                       limit_reached | topup_left | plan_credits_left
--   allowed_packs       the packs its plan offers (rule 3 is per pack)
--   plan_credits_left, plan_credits_included, threshold_pct, threshold_credits,
--   topup_credits_left, bought_this_cycle, max_per_cycle, cycle_started_at, renewal_at
-- p_order_id: a payment being applied, left out of bought_this_cycle.
create or replace function public.store_topup_status(p_store_id text, p_order_id text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  c_pct  constant int := 20;  -- rule 5
  c_max  constant int := 2;   -- rule 6
  s       public.b2b_stores;
  p       public.b2b_plans;
  v_cycle boolean;
  v_topup int := 0;
  v_plan  int := 0;
  v_threshold int := 0;
  v_start timestamptz;
  v_bought int := 0;
  v_block text;
  v_status text;
begin
  select * into s from public.b2b_stores where store_id = p_store_id;
  if not found then
    return jsonb_build_object('block', 'inactive', 'allowed_packs', '[]'::jsonb);
  end if;
  select * into p from public.b2b_plans where id = s.subscription_plan;

  v_cycle := s.subscription_plan is not null and s.activated_at is not null
             and s.renewal_at is not null and s.renewal_at > now();
  if v_cycle then
    v_topup := least(s.topup_credits, s.credits_balance);
    v_plan := s.credits_balance - v_topup;
    v_threshold := floor(coalesce(p.credits_included, 0) * c_pct / 100.0)::int;
    -- The billing cycle we are in: the latest one that has started (an admin
    -- renewal can record the next cycle ahead of time).
    select max(sub.started_at) into v_start from public.b2b_subscriptions sub
      where sub.store_id = p_store_id and sub.started_at <= now();
    v_start := coalesce(v_start, s.renewal_at - case when p.cycle = 'annual' then interval '1 year'
                                     else make_interval(days => public.setting_int('b2b_plan_days', 30)) end);
    select count(*) into v_bought from public.b2b_payments pay
      where pay.store_id = p_store_id and pay.kind = 'topup' and pay.status = 'paid'
        and pay.paid_at >= v_start and pay.order_id is distinct from p_order_id;
  end if;

  -- A store suspended only because its trial or plan ran out is reactivated by
  -- paying for a plan (b2b_apply_payment_core), so it reads as no_active_plan
  -- ("choose a plan"), not inactive ("contact support").
  v_status := public.store_effective_status(p_store_id);
  v_block := case
    when v_status = 'revoked'
      or (v_status = 'suspended' and not public.store_suspended_by_expiry(p_store_id)) then 'inactive'
    when not v_cycle or v_status = 'suspended' then 'no_active_plan'
    when s.plan_cancelled_at is not null then 'plan_cancelled'
    when v_bought >= c_max then 'limit_reached'
    when v_topup > 0 then 'topup_left'
    when v_plan > v_threshold then 'plan_credits_left'
  end;

  return jsonb_build_object(
    'block', v_block,
    'allowed_packs', to_jsonb(coalesce(p.topup_packs, array[]::text[])),
    'plan_credits_left', v_plan,
    'plan_credits_included', coalesce(p.credits_included, 0),
    'threshold_pct', c_pct,
    'threshold_credits', v_threshold,
    'topup_credits_left', v_topup,
    'bought_this_cycle', v_bought,
    'max_per_cycle', c_max,
    'cycle_started_at', case when v_cycle then v_start end,
    'renewal_at', s.renewal_at
  );
end;
$$;

revoke execute on function public.store_topup_status(text, text) from public, anon, authenticated;
grant execute on function public.store_topup_status(text, text) to service_role;

-- ── 3. Paying: the live b2b_apply_payment_core() plus the top-up rules ───────
-- The live database pays through apply_b2b_payment() → b2b_apply_payment_core(
-- order, p_force), which was written in the Supabase editor, not in the repo
-- (b2b-payments.sql §8 is older). b2b_apply_payment_force() (the super admin's
-- "Apply anyway") and b2b_manual_payment() (a payment recorded by hand) call it
-- with p_force = true. This is the live function as of 2026-12-18 with only two
-- changes to the top-up branch, marked NEW:
--   a. Without p_force, the rules above are re-checked (store_topup_status) and a
--      top-up they no longer allow is held for review, so Atelier can refund it.
--      This replaces the old "has a running plan" check, which it includes.
--      An admin's forced or hand-recorded top-up still always applies.
--   b. Only the bought credits are marked as top-up credits. The old line
--      (topup_credits = the whole balance) made the store's remaining plan
--      credits never expire too, against rule 1 ("plan credits always expire at
--      month end"): 180 plan + 100 top-up carried 280 instead of 100.
--      Credits already marked that way are left as they are.
-- The plan branch is unchanged.
create or replace function public.b2b_apply_payment_core(p_order_id text, p_force boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  pay       public.b2b_payments;
  s         public.b2b_stores;
  p         public.b2b_plans;
  old_p     public.b2b_plans;
  v_balance int;
  v_topup   int;
  v_end     timestamptz;
  v_action  text;
  v_had     boolean;
  v_result  jsonb;
  v_base    int;
  v_credits int;
  v_carried int := 0;
  v_days    int := public.setting_int('b2b_plan_days', 30);
  v_src     text;
  v_rules   jsonb;
begin
  select * into pay from public.b2b_payments where order_id = p_order_id for update;
  if not found then raise exception 'apply_b2b_payment: unknown order %', p_order_id; end if;
  if pay.status = 'paid' then
    return jsonb_build_object('applied', false, 'already_paid', true, 'result', pay.result);
  end if;
  if pay.status = 'refunded' then
    return jsonb_build_object('applied', false, 'refunded', true, 'result', pay.result);
  end if;
  if pay.status = 'review' and not p_force then
    return jsonb_build_object('applied', false, 'held', true, 'result', pay.result);
  end if;

  -- plan credits whose 30 days are over are wiped first, so they can never be kept by mistake
  perform public.expire_store_plan_credits(pay.store_id);
  select * into s from public.b2b_stores where store_id = pay.store_id for update;
  if not found then raise exception 'apply_b2b_payment: unknown store %', pay.store_id; end if;
  v_src := case when pay.source = 'manual' then 'by hand' else 'Cashfree' end;

  if pay.kind = 'topup' then
    -- NEW (a): the top-up rules, checked again at pay time. The order was checked
    -- when it was created, but two orders can both be paid, or one paid late
    -- after the store's plan changed. (The app checks first; this is the safety net.)
    if not p_force then
      v_rules := public.store_topup_status(s.store_id, pay.order_id);
      if v_rules->>'block' is not null
         or not (pay.item_id = any (array(select jsonb_array_elements_text(v_rules->'allowed_packs')))) then
        v_result := jsonb_build_object('kind', 'topup', 'held', true,
                                       'error', coalesce(v_rules->>'block', 'not_on_plan'), 'pack_id', pay.item_id);
        update public.b2b_payments set status = 'review', result = v_result where order_id = p_order_id;
        return jsonb_build_object('applied', false, 'held', true, 'result', v_result);
      end if;
    end if;
    v_balance := s.credits_balance + pay.credits;
    -- NEW (b): only the bought credits never expire; the plan's own credits still end with the cycle
    v_topup   := least(s.topup_credits + pay.credits, v_balance);
    update public.b2b_stores
       set credits_balance = v_balance, topup_credits = v_topup, updated_at = now()
     where store_id = s.store_id;
    insert into public.b2b_credit_ledger (store_id, delta, balance_after, reason, note, topup_delta)
    values (s.store_id, pay.credits, v_balance, 'topup', pay.item_name || ' · ' || pay.order_id, v_topup - s.topup_credits);
    v_result := jsonb_build_object('kind', 'topup', 'credits_added', pay.credits, 'credits_balance', v_balance,
                                   'never_expiring', v_topup);
  else
    select * into p from public.b2b_plans where id = pay.item_id;
    if not found then raise exception 'apply_b2b_payment: unknown plan %', pay.item_id; end if;
    select * into old_p from public.b2b_plans where id = s.subscription_plan;
    -- the credits the store was sold when the order was made (a price edit in between must not change them)
    v_credits := coalesce(nullif(pay.credits, 0), p.credits_included);
    v_had := s.subscription_plan is not null and s.renewal_at is not null and s.renewal_at > now();
    v_action := case
      when not v_had then 'activated'
      when p.id = s.subscription_plan then 'renewed'
      when p.credits_included > coalesce(old_p.credits_included, 0) then 'upgraded'
      else 'downgraded' end;

    -- a renewal or downgrade outside the renew window would restart a cycle the store just paid for:
    -- hold the money for the super admin (Apply anyway / Mark as refunded)
    if not p_force and v_action in ('renewed', 'downgraded')
       and s.renewal_at - make_interval(days => public.setting_int('b2b_renew_window_days', 3)) > now() then
      v_result := jsonb_build_object('kind', 'plan', 'held', true, 'error', 'cycle_already_active',
                                     'plan_id', p.id, 'renewal_at', s.renewal_at);
      update public.b2b_payments set status = 'review', result = v_result where order_id = p_order_id;
      return jsonb_build_object('applied', false, 'held', true, 'result', v_result);
    end if;

    v_base := coalesce(nullif(round(pay.base_amount_inr), 0), p.price_inr)::int;   -- GST-exclusive
    v_end  := now() + case when p.cycle = 'annual' then interval '1 year' else make_interval(days => v_days) end;
    v_topup := s.topup_credits;
    if v_action = 'upgraded' then
      v_carried := greatest(0, s.credits_balance - s.topup_credits);    -- the old plan's leftover moves into the new 30 days
      v_balance := s.credits_balance + v_credits;
    else
      v_balance := s.topup_credits + v_credits;                         -- plan credits replaced, top-up/free credits kept
    end if;

    update public.b2b_stores
       set subscription_plan = p.id, credits_balance = v_balance, renewal_at = v_end, trial_ends_at = null,
           activated_at = coalesce(activated_at, now()),
           status = case when status = 'suspended' and public.store_suspended_by_expiry(s.store_id)
                         then 'active' else status end,
           updated_at = now()
     where store_id = s.store_id;
    insert into public.b2b_credit_ledger (store_id, delta, balance_after, reason, note, topup_delta)
    values (s.store_id, v_balance - s.credits_balance, v_balance,
            case when v_action = 'renewed' then 'renewal' else 'plan' end,
            p.name || ' · ' || pay.order_id, 0);
    insert into public.b2b_subscriptions
      (store_id, plan_id, cycle, started_at, renewal_at, amount_inr, credits_granted, payment_status, payment_ref, carried_credits)
    values (s.store_id, p.id, p.cycle, now(), v_end, v_base, v_credits, 'paid', pay.order_id, v_carried);
    insert into public.b2b_subscription_log (store_id, action, plan_id, amount_inr, note)
    values (s.store_id, v_action, p.id, v_base,
            'paid ' || v_src || ' · ' || pay.order_id || ' · ₹' || pay.amount_inr || ' incl. GST');
    v_result := jsonb_build_object('kind', 'plan', 'action', v_action, 'plan_id', p.id,
                                   'credits_balance', v_balance, 'renewal_at', v_end, 'carried', v_carried);
  end if;

  update public.b2b_payments set status = 'paid', paid_at = now(), result = v_result where order_id = p_order_id;
  return jsonb_build_object('applied', true, 'result', v_result);
end;
$$;

-- Only the service role (the API) and the definer functions that wrap it may
-- call it: with p_force = true it applies an unpaid order.
revoke execute on function public.b2b_apply_payment_core(text, boolean) from public, anon, authenticated;
grant execute on function public.b2b_apply_payment_core(text, boolean) to service_role;

-- The entry point the API calls, unchanged from the live database.
create or replace function public.apply_b2b_payment(p_order_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.b2b_apply_payment_core(p_order_id, false);
end;
$$;

revoke execute on function public.apply_b2b_payment(text) from public, anon, authenticated;
grant execute on function public.apply_b2b_payment(text) to service_role;
