-- =============================================================================
-- Google Play Billing and Google's user choice billing (2026-12-24).
-- Idempotent; run against RDS as postgres, then database/rds/after-migrations.sql.
--
-- In the Android app every purchase starts in Google Play's billing flow.
-- Google Play either takes the payment itself, or (users in India, user choice
-- billing) the user picks Cashfree and Play hands the app a token that we must
-- report to Google within 24 hours of the payment. Both are recorded here:
--
--   play_purchases         one row per Google Play purchase token we verified with
--                          Google (backend/lib/playBilling.mjs). It points at the
--                          row that granted the purchase: purchases.cashfree_order_id
--                          (shopper credit packs) or b2b_payments.order_id (store
--                          plans and top-ups), so credits are granted at most once
--                          by the existing apply_purchase() / apply_b2b_payment().
--                          A subscription keeps one row per token; each renewal is
--                          a new b2b_payments row (play_orders below).
--   play_orders            one row per Google Play order id (GPA.…): a one-time
--                          purchase or one subscription period. Unique, so a
--                          notification and the app's check can't apply it twice.
--   external_transactions  a Cashfree payment made after the user chose Cashfree on
--                          Google's choice screen (backend/lib/alternativeBilling.mjs):
--                          the token, the order it paid, and whether it was reported
--                          to Google (POST …/externalTransactions).
--
-- Only the API (service role) reads or writes these tables. Until this runs, the
-- API refuses Google Play purchases with "not set up" and the app says buying
-- isn't available; nothing else changes.
-- =============================================================================

create table if not exists public.play_purchases (
  purchase_token   text primary key,
  product_id       text not null,
  product_type     text not null check (product_type in ('inapp', 'subs')),
  -- What it bought: a shopper credit pack, a store top-up, or a store plan.
  item_kind        text not null check (item_kind in ('credit_pack', 'store_topup', 'store_plan')),
  item_id          text not null,
  user_id          uuid references auth.users (id) on delete set null,
  store_id         text references public.b2b_stores (store_id) on update cascade on delete set null,
  -- 'pending' (Google is still waiting for the money), 'granted', 'review' (a person
  -- must look), 'refunded' (voided by Google), 'ended' (a subscription that expired).
  status           text not null default 'pending'
                   check (status in ('pending', 'granted', 'review', 'refunded', 'ended')),
  -- The row that granted it (purchases.cashfree_order_id or b2b_payments.order_id).
  granted_order_id text,
  -- A subscription upgrade or downgrade replaces an older token.
  linked_token     text,
  test_purchase    boolean not null default false,
  region_code      text,
  expires_at       timestamptz,
  auto_renewing    boolean,
  last_state       text,
  result           jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists play_purchases_store_idx on public.play_purchases (store_id, item_kind, status);
create index if not exists play_purchases_user_idx on public.play_purchases (user_id);

create table if not exists public.play_orders (
  play_order_id   text primary key,          -- Google's order id, e.g. GPA.1234-5678-9012-34567..1
  purchase_token  text not null references public.play_purchases (purchase_token) on delete cascade,
  granted_order_id text not null,            -- purchases.cashfree_order_id or b2b_payments.order_id
  created_at      timestamptz not null default now()
);
create index if not exists play_orders_token_idx on public.play_orders (purchase_token);

create table if not exists public.external_transactions (
  -- Sent to Google as externalTransactionId: our order id (letters, digits, _ and -, at most 63).
  external_transaction_id  text primary key check (external_transaction_id ~ '^[A-Za-z0-9_-]{1,63}$'),
  -- The token from Google's choice screen. A renewal has none: it names the first
  -- payment of its subscription in initial_transaction_id instead.
  external_token           text,
  initial_transaction_id   text references public.external_transactions (external_transaction_id) on delete set null,
  item_kind                text not null check (item_kind in ('credit_pack', 'store_topup', 'store_plan')),
  item_id                  text not null,
  user_id                  uuid references auth.users (id) on delete set null,
  store_id                 text references public.b2b_stores (store_id) on update cascade on delete set null,
  order_id                 text,             -- the Cashfree order (purchases / b2b_payments)
  -- 'chosen' (token received, not paid yet), 'paid' (paid, to report), 'reported',
  -- 'failed' (Google refused it; a person must look), 'abandoned' (never paid).
  status                   text not null default 'chosen'
                           check (status in ('chosen', 'paid', 'reported', 'failed', 'abandoned')),
  pre_tax_inr              numeric(12, 2),
  tax_inr                  numeric(12, 2),
  region_code              text not null default 'IN',
  administrative_area      text,             -- Google's state name, e.g. MAHARASHTRA (required for India)
  transaction_time         timestamptz,
  reported_at              timestamptz,
  attempts                 int not null default 0,
  last_error               text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
-- One token is one choice: it can pay for only one order.
create unique index if not exists external_transactions_token_key
  on public.external_transactions (external_token) where external_token is not null;
create index if not exists external_transactions_order_idx on public.external_transactions (order_id);
create index if not exists external_transactions_status_idx on public.external_transactions (status, created_at);

alter table public.play_purchases enable row level security;
alter table public.play_orders enable row level security;
alter table public.external_transactions enable row level security;
revoke all on public.play_purchases from anon, authenticated;
revoke all on public.play_orders from anon, authenticated;
revoke all on public.external_transactions from anon, authenticated;
