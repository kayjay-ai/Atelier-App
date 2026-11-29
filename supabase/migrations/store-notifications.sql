-- =============================================================================
-- Store notifications (2026-11-29): the store app's Notifications tab.
-- Idempotent; run in the Supabase SQL editor AFTER b2b-integration.sql.
--
-- The tab shows two kinds of item, merged by the API (backend/lib/storeNotify.mjs):
--   • rows here: events the API posts for one store — payments, a new device,
--     customer folders about to be deleted, the plan or trial ending / ended;
--   • the store's existing 'tablet' messages in public.notifications (credit
--     and plan reminders from the daily job, messages from Atelier's admin).
--     Those are only read here; reading one sets its opened_at.
-- Read state is per store (every device of the store sees the same).
-- Written ONLY by the API (service role): RLS on, no client policies.
-- Until this runs, the tab still shows the public.notifications messages.
-- =============================================================================

create table if not exists public.b2b_store_notifications (
  id          uuid primary key default gen_random_uuid(),
  store_id    text not null references public.b2b_stores (store_id) on delete cascade,
  category    text not null check (category in ('credits', 'plan', 'payments', 'customers', 'devices', 'messages')),
  title       text not null,
  body        text not null,
  link        jsonb,                   -- where tapping it goes: { screen: 'plan'|'customers'|'customer'|'company', folderId? }
  dedupe_key  text,                    -- the same event is never posted twice for a store
  is_read     boolean not null default false,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default (now() + interval '60 days')
);

create index if not exists b2b_store_notifications_feed_idx
  on public.b2b_store_notifications (store_id, created_at desc, id desc);
create unique index if not exists b2b_store_notifications_dedupe_idx
  on public.b2b_store_notifications (store_id, dedupe_key) where dedupe_key is not null;

alter table public.b2b_store_notifications enable row level security;
revoke all on public.b2b_store_notifications from anon, authenticated;

-- Make the API see the new table straight away.
notify pgrst, 'reload schema';
