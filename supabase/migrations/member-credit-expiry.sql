-- =============================================================================
-- Shopper credits expire 90 days after the pack is bought (privacy policy,
-- Dec 17, 2026: "Unused credits expire 90 days after the package is bought and
-- are then removed from your account."). Idempotent; run in the Supabase SQL
-- editor AFTER credit-packs.sql, apply-purchase.sql and member-plan-controls.sql.
--
-- Each paid pack becomes a batch (member_credit_lots) with its own expiry date.
-- memberships.credits_balance stays the one number every function spends from;
-- the batches only say which of those credits expire when:
--   * Credits are spent from the batch that expires first; credits that are
--     not from a pack (the free sign-up credits, a grant by Atelier) are spent
--     last and never expire.
--   * A trigger on memberships keeps the batches in step with every spend, so
--     consume_tryon() and apply_purchase() are not replaced (the live database
--     has its own versions). A trigger on purchases opens a batch when a pack
--     is paid.
--   * refund_tryon() (a failed AI call gives its credit back) is replaced: it
--     puts the credit back into the batch it came from.
--   * The daily job (expire_member_credit_lots) removes what is left of a batch
--     on its expiry date and records it in member_plan_events ('expire').
-- Packs bought before the policy took effect (Dec 17, 2026) do not expire.
--
-- BEFORE RUNNING: this file replaces refund_tryon(). Check the live version is
-- still the one-line update from credit-packs.sql:
--   select pg_get_functiondef('public.refund_tryon(uuid)'::regprocedure);
-- =============================================================================

-- ── 1. The batches ───────────────────────────────────────────────────────────
create table if not exists public.member_credit_lots (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users (id) on delete cascade,
  order_id        text unique,                -- purchases.cashfree_order_id
  credits         integer not null check (credits > 0),
  remaining       integer not null check (remaining >= 0),
  bought_at       timestamptz not null default now(),
  expires_at      timestamptz not null,
  expired_at      timestamptz,                -- when the daily job closed it
  expired_credits integer                     -- what it removed then
);
create index if not exists member_credit_lots_open_idx
  on public.member_credit_lots (user_id, expires_at) where expired_at is null;
alter table public.member_credit_lots enable row level security;
drop policy if exists member_credit_lots_own on public.member_credit_lots;
create policy member_credit_lots_own on public.member_credit_lots for select to authenticated
  using (user_id = auth.uid());

create or replace function public.member_credit_days()
returns integer language sql immutable as $$ select 90 $$;

-- ── 2. A paid pack opens a batch ─────────────────────────────────────────────
create or replace function public.purchases_open_credit_lot()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_at timestamptz := coalesce(new.paid_at, now());
begin
  if new.status = 'paid' and (tg_op = 'INSERT' or old.status is distinct from 'paid')
     and coalesce(new.credits_granted, 0) > 0 and new.user_id is not null then
    insert into public.member_credit_lots (user_id, order_id, credits, remaining, bought_at, expires_at)
    values (new.user_id, new.cashfree_order_id, new.credits_granted, new.credits_granted,
            v_at, v_at + make_interval(days => public.member_credit_days()))
    on conflict (order_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists purchases_open_credit_lot on public.purchases;
create trigger purchases_open_credit_lot
  after insert or update of status on public.purchases
  for each row execute function public.purchases_open_credit_lot();

-- ── 3. Every spend takes from the batch that expires first ───────────────────
-- Runs after any drop in credits_balance: a try-on, a paused month's expiry, an
-- admin's correction. The expiry job and refund_tryon() set
-- atelier.credit_lots_managed to adjust the batches themselves.
create or replace function public.memberships_spend_credit_lots()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_left int := old.credits_balance - new.credits_balance;
  l      record;
  v_take int;
begin
  if coalesce(current_setting('atelier.credit_lots_managed', true), '') = 'on' or v_left <= 0 then
    return new;
  end if;
  for l in
    select id, remaining from public.member_credit_lots
     where user_id = new.user_id and expired_at is null and remaining > 0
     order by expires_at, bought_at
     for update
  loop
    exit when v_left <= 0;
    v_take := least(l.remaining, v_left);
    update public.member_credit_lots set remaining = remaining - v_take where id = l.id;
    v_left := v_left - v_take;
  end loop;
  return new;
end;
$$;

drop trigger if exists memberships_spend_credit_lots on public.memberships;
create trigger memberships_spend_credit_lots
  after update of credits_balance on public.memberships
  for each row when (new.credits_balance < old.credits_balance)
  execute function public.memberships_spend_credit_lots();

-- ── 4. A refunded try-on goes back to its batch ──────────────────────────────
-- Same as credit-packs.sql, plus: the credit returns to the batch it was most
-- likely spent from (the first-expiring open batch that isn't full).
create or replace function public.refund_tryon(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lot uuid;
begin
  update public.memberships
    set credits_balance = credits_balance + 1, updated_at = now()
    where user_id = p_user_id;
  select id into v_lot from public.member_credit_lots
   where user_id = p_user_id and expired_at is null and expires_at > now() and remaining < credits
   order by expires_at, bought_at
   limit 1
   for update;
  if v_lot is not null then
    update public.member_credit_lots set remaining = remaining + 1 where id = v_lot;
  end if;
end;
$$;

-- ── 5. Daily job: batches whose 90 days are over ─────────────────────────────
-- Returns how many batches were closed.
create or replace function public.expire_member_credit_lots()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  l       record;
  m       public.memberships;
  v_gone  int;
  n       int := 0;
begin
  for l in
    select id, user_id, remaining from public.member_credit_lots
     where expired_at is null and expires_at <= now()
     order by user_id, expires_at
  loop
    select * into m from public.memberships where user_id = l.user_id for update;
    v_gone := greatest(least(l.remaining, coalesce(m.credits_balance, 0)), 0);
    update public.member_credit_lots
       set remaining = 0, expired_at = now(), expired_credits = v_gone
     where id = l.id and expired_at is null;
    if v_gone > 0 then
      perform set_config('atelier.credit_lots_managed', 'on', true);
      update public.memberships
         set credits_balance = credits_balance - v_gone, updated_at = now()
       where user_id = l.user_id;
      perform set_config('atelier.credit_lots_managed', 'off', true);
      insert into public.member_plan_events (user_id, action, credits) values (l.user_id, 'expire', v_gone);
    end if;
    n := n + 1;
  end loop;
  return n;
end;
$$;

revoke execute on function public.purchases_open_credit_lot() from public, anon, authenticated;
revoke execute on function public.memberships_spend_credit_lots() from public, anon, authenticated;
revoke execute on function public.refund_tryon(uuid) from public, anon, authenticated;
revoke execute on function public.expire_member_credit_lots() from public, anon, authenticated;
grant execute on function public.refund_tryon(uuid) to service_role;
grant execute on function public.expire_member_credit_lots() to service_role;

-- ── 6. Packs paid since the policy took effect ──────────────────────────────
-- Their batches are opened now. The credits a shopper still has are counted as
-- the newest packs' (credits are spent from the oldest pack first); free credits
-- are counted last. Re-running changes nothing: a batch exists once per order.
do $$
declare
  u      record;
  p      record;
  v_left int;
  v_at   timestamptz;
begin
  for u in
    select distinct pu.user_id, m.credits_balance
      from public.purchases pu
      join public.memberships m on m.user_id = pu.user_id
     where pu.status = 'paid' and coalesce(pu.paid_at, pu.created_at) >= timestamptz '2026-12-17 00:00+05:30'
       and coalesce(pu.credits_granted, 0) > 0
       and not exists (select 1 from public.member_credit_lots l where l.order_id = pu.cashfree_order_id)
  loop
    v_left := greatest(coalesce(u.credits_balance, 0), 0);
    for p in
      select cashfree_order_id, credits_granted, coalesce(paid_at, created_at) as at
        from public.purchases
       where user_id = u.user_id and status = 'paid'
         and coalesce(paid_at, created_at) >= timestamptz '2026-12-17 00:00+05:30'
         and coalesce(credits_granted, 0) > 0
       order by coalesce(paid_at, created_at) desc
    loop
      v_at := p.at;
      insert into public.member_credit_lots (user_id, order_id, credits, remaining, bought_at, expires_at)
      values (u.user_id, p.cashfree_order_id, p.credits_granted, least(p.credits_granted, v_left),
              v_at, v_at + make_interval(days => public.member_credit_days()))
      on conflict (order_id) do nothing;
      v_left := greatest(v_left - p.credits_granted, 0);
    end loop;
  end loop;
end $$;

notify pgrst, 'reload schema';
