-- =============================================================================
-- Cancel and pause for shoppers (the Atelier app, D2C): the "Credits,
-- cancellation and pausing" section of the privacy policy. Idempotent; run in
-- the Supabase SQL editor after credit-packs.sql.
--
-- Shoppers buy one-time credit packs: nothing renews and nothing is charged
-- automatically. The rules (business decision, Dec 2026):
--   Cancel  Buying credits is turned off for the account until the shopper
--           undoes it. Credits already bought stay usable; nothing expires.
--   Pause   Atelier's AI features are off for the account (the API refuses
--           them) and the credits are on hold. If the account is still paused
--           when a calendar month ends (India time), the credits left expire.
--           Resuming before then gives them back.
-- Only the API changes these (member_plan_control(), service role). The
-- pause check itself is in the API (backend/lib/membership.mjs), so
-- consume_tryon() is unchanged.
-- =============================================================================

alter table public.memberships add column if not exists cancelled_at timestamptz;
alter table public.memberships add column if not exists paused_at    timestamptz;
-- The start of the month the current pause is counted from: paused_at, or the
-- first of a later month once that month's expiry has run.
alter table public.memberships add column if not exists pause_period_start timestamptz;

create table if not exists public.member_plan_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references auth.users (id) on delete cascade,
  action     text not null check (action in ('cancel', 'undo_cancel', 'pause', 'resume', 'expire')),
  credits    integer,                 -- expire: the credits removed
  created_at timestamptz not null default now()
);
create index if not exists member_plan_events_user_idx on public.member_plan_events (user_id, created_at desc);
alter table public.member_plan_events enable row level security;
drop policy if exists member_plan_events_own on public.member_plan_events;
create policy member_plan_events_own on public.member_plan_events for select to authenticated
  using (user_id = auth.uid());

-- The first moment of the calendar month (India time) that p_at falls in.
create or replace function public.ist_month_start(p_at timestamptz default now())
returns timestamptz
language sql
stable
set search_path = public
as $$
  select date_trunc('month', p_at at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'
$$;

-- Expire a paused shopper's credits if a month has ended since the pause was
-- last counted. The caller holds the row lock. Returns the credits removed.
create or replace function public.expire_paused_member_row(m public.memberships)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_month timestamptz := public.ist_month_start();
begin
  if m.paused_at is null or coalesce(m.pause_period_start, m.paused_at) >= v_month then
    return 0;
  end if;
  update public.memberships set credits_balance = 0, pause_period_start = v_month where user_id = m.user_id;
  if m.credits_balance > 0 then
    insert into public.member_plan_events (user_id, action, credits) values (m.user_id, 'expire', m.credits_balance);
  end if;
  return greatest(m.credits_balance, 0);
end;
$$;

-- cancel | undo_cancel | pause | resume. Returns { ok, expired? } or { ok: false, error }.
create or replace function public.member_plan_control(p_user_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  m         public.memberships;
  v_expired integer := 0;
  v_changed boolean := false;
begin
  if p_action not in ('cancel', 'undo_cancel', 'pause', 'resume') then
    return jsonb_build_object('ok', false, 'error', 'bad_action');
  end if;
  -- Same as consume_tryon: an account made before the signup trigger gets its row now.
  if exists (select 1 from auth.users where id = p_user_id) then
    insert into public.memberships (user_id) values (p_user_id) on conflict (user_id) do nothing;
  end if;
  select * into m from public.memberships where user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_account');
  end if;

  if p_action = 'cancel' and m.cancelled_at is null then
    update public.memberships set cancelled_at = now() where user_id = p_user_id;
    v_changed := true;
  elsif p_action = 'undo_cancel' and m.cancelled_at is not null then
    update public.memberships set cancelled_at = null where user_id = p_user_id;
    v_changed := true;
  elsif p_action = 'pause' and m.paused_at is null then
    update public.memberships set paused_at = now(), pause_period_start = now() where user_id = p_user_id;
    v_changed := true;
  elsif p_action = 'resume' and m.paused_at is not null then
    -- A month that ended while paused takes its credits with it.
    v_expired := public.expire_paused_member_row(m);
    update public.memberships set paused_at = null, pause_period_start = null where user_id = p_user_id;
    v_changed := true;
  end if;

  if v_changed then
    insert into public.member_plan_events (user_id, action) values (p_user_id, p_action);
  end if;
  return jsonb_build_object('ok', true, 'expired', v_expired);
end;
$$;

-- Daily job: credits of accounts still paused when a month ended expire.
create or replace function public.expire_paused_member_credits()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  m public.memberships;
  n integer := 0;
begin
  for r in
    select user_id from public.memberships
    where paused_at is not null and coalesce(pause_period_start, paused_at) < public.ist_month_start()
  loop
    select * into m from public.memberships where user_id = r.user_id for update;
    if public.expire_paused_member_row(m) > 0 then n := n + 1; end if;
  end loop;
  return n;
end;
$$;

revoke execute on function public.expire_paused_member_row(public.memberships) from public, anon, authenticated;
revoke execute on function public.member_plan_control(uuid, text) from public, anon, authenticated;
revoke execute on function public.expire_paused_member_credits() from public, anon, authenticated;
grant execute on function public.member_plan_control(uuid, text) to service_role;
grant execute on function public.expire_paused_member_credits() to service_role;
