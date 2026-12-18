-- =============================================================================
-- Automatic renewal for B2B plans, and no grace period (Customer Data
-- Protection Terms and privacy policy, Dec 17, 2026: "Businesses subscribe to a
-- monthly plan that renews automatically each month until it is cancelled" and
-- "There is no grace period"). Idempotent; run in the Supabase SQL editor AFTER
-- b2b-topup-rules.sql. The API tolerates this file not being applied yet
-- (automatic renewal then reports itself as not switched on).
--
-- How it works (backend/lib/autopay.mjs):
--   1. The first month is paid as today: a one-time Cashfree order.
--   2. The store turns on automatic renewal once: a Cashfree subscription
--      (ON_DEMAND mandate, capped at its plan's price incl. GST), authorised by
--      the store through UPI AutoPay, a card or a bank mandate (eNACH).
--   3. In the renewal window (the last 3 days of the cycle) the daily job raises
--      ONE charge for the renewal, scheduled for the day the cycle ends. Each
--      charge is a b2b_payments row (kind 'plan', autopay_subscription_id set),
--      applied by apply_b2b_payment() like any other plan payment.
--   4. Cancelling the plan cancels the mandate at Cashfree.
-- =============================================================================

-- ── 1. The store's mandate (service role only: no policies) ─────────────────
create table if not exists public.b2b_autopay (
  store_id            text primary key references public.b2b_stores (store_id) on delete cascade,
  subscription_id     text not null unique,       -- ours, sent to Cashfree
  cf_subscription_id  text,
  -- pending: waiting for the store or its bank; active: renewals are charged;
  -- on_hold: Cashfree or the customer paused it; ended: cancelled or expired.
  status              text not null default 'pending' check (status in ('pending', 'active', 'on_hold', 'ended')),
  cf_status           text,                       -- Cashfree's subscription_status, as last seen
  plan_id             text,                       -- the plan it was set up for
  max_amount_inr      numeric not null,           -- the mandate's cap (plan price + GST)
  payment_method      text,
  terms_version       text,                       -- the B2B Terms accepted when it was set up
  set_up_by           uuid,                       -- the store login that set it up
  last_error          text,                       -- why the last renewal couldn't be charged
  created_at          timestamptz not null default now(),
  authorized_at       timestamptz,
  ended_at            timestamptz,
  updated_at          timestamptz not null default now()
);
alter table public.b2b_autopay enable row level security;

-- ── 2. Renewal charges are plan payments with two extra fields ──────────────
alter table public.b2b_payments add column if not exists autopay_subscription_id text;
-- The cycle end (b2b_stores.renewal_at) the charge renews: one charge per cycle.
alter table public.b2b_payments add column if not exists renews_cycle_end timestamptz;
create unique index if not exists b2b_payments_autopay_cycle_uidx
  on public.b2b_payments (store_id, renews_cycle_end)
  where autopay_subscription_id is not null and status <> 'failed';

-- ── 3. No grace period ───────────────────────────────────────────────────────
-- consume_store_credit() and expire_b2b_stores() read b2b_grace_days: at 0, a
-- plan that isn't renewed stops when its cycle ends, as a cancelled one already
-- did. Unused top-up credits stay on the account for when a plan is active again.
insert into public.app_settings (key, value) values ('b2b_grace_days', '0')
on conflict (key) do update set value = excluded.value;

notify pgrst, 'reload schema';
