-- =============================================================================
-- B2C credit packs: grant a paid order's credits in ONE transaction.
-- Idempotent; run in the Supabase SQL editor after credit-packs.sql and
-- keep-payment-records.sql.
--
-- Why: grantCredits() (backend/lib/membership.mjs) flipped the purchases row to
-- 'paid' and then called add_credits() as a second, separate step. If that
-- second step failed (a database blip), the order stayed 'paid' with no credits
-- added, and every retry (webhook, status check, reconcile job) saw 'paid' and
-- did nothing: the shopper was charged and got nothing. apply_purchase() does
-- the check, the flip and the credit grant together, under a row lock, like
-- apply_b2b_payment() does for stores.
--
-- Also adds two statuses:
--   failed — Cashfree never opened the order, or it EXPIRED / was TERMINATED
--            unpaid. Nothing was charged. The reconcile job stops checking it.
--   review — Cashfree says PAID but the amount or currency differs from the
--            order. No credits; check it by hand in the Cashfree dashboard.
-- and a `result` column that keeps the evidence for 'review'.
--
-- The backend tolerates this file not being applied: it then falls back to the
-- old two-step grant.
-- =============================================================================

alter table public.purchases add column if not exists result jsonb;

-- Replace the status check (its name may differ on the live database).
do $$
declare
  c record;
begin
  for c in
    select con.conname
      from pg_constraint con
     where con.conrelid = 'public.purchases'::regclass
       and con.contype = 'c'
       and pg_get_constraintdef(con.oid) ilike '%status%'
  loop
    execute format('alter table public.purchases drop constraint %I', c.conname);
  end loop;
end;
$$;

alter table public.purchases
  add constraint purchases_status_check
  check (status in ('created', 'paid', 'failed', 'review'));

-- Called by the API (service role) only after Cashfree has said, server to
-- server, that the order is PAID. p_paid_amount / p_currency are what Cashfree
-- reported. Safe to call any number of times: only the first call grants.
--
-- Returns jsonb:
--   { applied: true,  user_id, credits }        credits added now
--   { applied: false, reason: 'already_paid', user_id }
--   { applied: false, held: true, reason: 'amount_mismatch' | 'in_review', user_id }
--   { applied: false, reason: 'no_user' }         paid, but the account was deleted
--   { applied: false, reason: 'unknown_order' }
create or replace function public.apply_purchase(p_order_id text, p_paid_amount numeric, p_currency text default 'INR')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.purchases;
begin
  select * into p from public.purchases where cashfree_order_id = p_order_id for update;
  if not found then
    return jsonb_build_object('applied', false, 'reason', 'unknown_order');
  end if;

  if p.status = 'paid' then
    return jsonb_build_object('applied', false, 'reason', 'already_paid', 'user_id', p.user_id);
  end if;
  if p.status = 'review' then
    return jsonb_build_object('applied', false, 'held', true, 'reason', 'in_review', 'user_id', p.user_id);
  end if;

  -- 'created' or 'failed' (Cashfree is the authority: if it says PAID, it is paid).
  if p_paid_amount is null
     or round(p_paid_amount * 100) <> round(p.amount_inr * 100)
     or upper(coalesce(p_currency, 'INR')) <> 'INR' then
    update public.purchases
       set status = 'review',
           result = jsonb_build_object('error', 'amount_mismatch', 'paid', p_paid_amount, 'currency', p_currency, 'expected', p.amount_inr)
     where id = p.id;
    return jsonb_build_object('applied', false, 'held', true, 'reason', 'amount_mismatch', 'user_id', p.user_id);
  end if;

  update public.purchases set status = 'paid', paid_at = now() where id = p.id;

  if p.user_id is null then
    -- The shopper deleted their account after ordering (keep-payment-records.sql).
    -- Recorded as paid; refund by hand from the Cashfree dashboard if needed.
    return jsonb_build_object('applied', false, 'reason', 'no_user');
  end if;

  perform public.add_credits(p.user_id, p.credits_granted, p.type);
  return jsonb_build_object('applied', true, 'user_id', p.user_id, 'credits', p.credits_granted);
end;
$$;

-- Only the server may call it.
revoke execute on function public.apply_purchase(text, numeric, text) from public, anon, authenticated;
grant execute on function public.apply_purchase(text, numeric, text) to service_role;
