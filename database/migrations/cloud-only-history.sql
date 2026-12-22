-- =============================================================================
-- Cloud-only persistence — history stores the try-on image PLUS the size result
-- and the buy verdict in one row, and RLS restricts every row to its owner. Run once.
-- =============================================================================

-- ── history columns (try_ons is the per-generation history table) ────────────
alter table public.try_ons add column if not exists size_result          jsonb;
alter table public.try_ons add column if not exists verdict_result       jsonb;
alter table public.try_ons add column if not exists garment_source       text;   -- 'upload' or a URL
alter table public.try_ons add column if not exists garment_name         text;
alter table public.try_ons add column if not exists retailer_product_url text;
alter table public.try_ons add column if not exists updated_at           timestamptz not null default now();

-- ── Row Level Security — users see/modify only their own rows ────────────────
alter table public.try_ons  enable row level security;
drop policy if exists try_ons_own on public.try_ons;
create policy try_ons_own on public.try_ons
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table public.profiles enable row level security;
drop policy if exists profiles_own on public.profiles;
create policy profiles_own on public.profiles
  for all to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Photos are in S3 (backend/lib/objectStore.mjs) under `<uid>/<name>.jpg`; only
-- the API reads and writes them, for the signed-in owner of that folder.

-- Note: credits/premium live in public.memberships (tryon_used / tryon_limit / plan),
-- not on profiles — the app reads them from there, so no duplicate columns added.
