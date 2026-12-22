-- =============================================================================
-- Mandates left behind when a store is deleted. A b2b_autopay row goes with its
-- store (on delete cascade), for example when the admin portal deletes a store,
-- but the mandate stays registered at Cashfree and with the customer's bank.
-- This trigger saves every deleted row that wasn't ended. The API's 30-minute
-- job (jobs/reconcile.mjs, cancelOrphanMandates in lib/autopay.mjs) cancels the
-- mandate at Cashfree, with any renewal charge on it not debited yet, and marks
-- it done. Our own code never deletes b2b_autopay rows (it updates them), so
-- only a deleted store puts a mandate here.
-- Idempotent; run after b2b-autopay.sql.
-- =============================================================================

create table if not exists public.b2b_autopay_cancellations (
  subscription_id    text primary key,
  deleted_store_id   text not null,            -- no link: the store is usually gone
  cf_subscription_id text,
  queued_at          timestamptz not null default now(),
  done_at            timestamptz,              -- cancelled at Cashfree (or nothing left to cancel)
  attempts           integer not null default 0,
  last_error         text
);
-- Named deleted_store_id, not store_id: the admin delete (dm_delete) checks that no
-- store_id column still holds a deleted store's id. A copy made by an earlier
-- version of this file is renamed.
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public'
               and table_name = 'b2b_autopay_cancellations' and column_name = 'store_id')
     and not exists (select 1 from information_schema.columns where table_schema = 'public'
               and table_name = 'b2b_autopay_cancellations' and column_name = 'deleted_store_id') then
    alter table public.b2b_autopay_cancellations rename column store_id to deleted_store_id;
  end if;
end $$;
create index if not exists b2b_autopay_cancellations_open_idx
  on public.b2b_autopay_cancellations (queued_at) where done_at is null;
-- Service role (the API) only: no policies for app users.
alter table public.b2b_autopay_cancellations enable row level security;

create or replace function public.b2b_autopay_queue_cancel()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.status is distinct from 'ended' then
    insert into public.b2b_autopay_cancellations (subscription_id, deleted_store_id, cf_subscription_id)
    values (old.subscription_id, old.store_id, old.cf_subscription_id)
    on conflict (subscription_id) do nothing;
  end if;
  return old;
end;
$$;

revoke execute on function public.b2b_autopay_queue_cancel() from public, anon, authenticated;

drop trigger if exists b2b_autopay_queue_cancel on public.b2b_autopay;
create trigger b2b_autopay_queue_cancel
  after delete on public.b2b_autopay
  for each row execute function public.b2b_autopay_queue_cancel();

notify pgrst, 'reload schema';
