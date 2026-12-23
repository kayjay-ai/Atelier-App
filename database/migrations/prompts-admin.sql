-- =============================================================================
-- Prompt editor + prompt testing (2026-12-23). Idempotent. Run on RDS as postgres, after a manual RDS snapshot.
--
-- It adds TWO new tables and ONE function. It changes no existing table.
--
--   prompt_versions   the wording of each AI prompt the admin portal can edit, one row per saved version.
--                     Only the free WORDING is stored here. The locked parts (answer format, catalog, colour, hex code,
--                     garment name, image labels, retry notes) stay in the app's code, so an edit can never break them.
--                     feature: 'style' | 'size_catalog' | 'size_photo' | 'tryon'
--                     status:  'draft' (never read by the app) | 'published'
--                     is_current: true for exactly ONE published version per feature = the one the app uses.
--                     If a feature has no current row (or this table is missing), the app uses the prompt in its code.
--   prompt_activity   one row per draft saved, test run, publish and go-back: who, when, which version, cost.
--                     It feeds the credit/cost counter and the Activity -> Prompts tab. Test photos are kept as private
--                     storage keys in "details", never as image data.
--   publish_prompt_version(id, by)   makes a version the current one for its feature in ONE step (the old one stops
--                     being current in the same transaction), so there is never a moment with two or none.
--
-- The app reads the current wording like this:
--   select wording from public.prompt_versions where feature = 'style' and is_current;
--
-- Two settings are added: prompt_test_daily_limit (20 admin tests a day) and prompt_test_photo_days (30 days).
-- =============================================================================

create table if not exists public.prompt_versions (
  id           uuid primary key default gen_random_uuid(),
  feature      text not null check (feature in ('style', 'size_catalog', 'size_photo', 'tryon')),
  version      integer not null check (version > 0),
  wording      text not null check (char_length(wording) between 20 and 20000),
  note         text check (note is null or char_length(note) <= 500),
  status       text not null default 'draft' check (status in ('draft', 'published')),
  is_current   boolean not null default false,
  created_by   text not null,
  created_at   timestamptz not null default now(),
  published_by text,
  published_at timestamptz,
  unique (feature, version),
  check (not is_current or status = 'published')
);

-- at most ONE current version per feature
create unique index if not exists prompt_versions_one_current
  on public.prompt_versions (feature) where is_current;

create table if not exists public.prompt_activity (
  id         uuid primary key default gen_random_uuid(),
  at         timestamptz not null default now(),
  kind       text not null check (kind in ('draft', 'test', 'publish', 'rollback')),
  feature    text not null check (feature in ('style', 'size_catalog', 'size_photo', 'tryon')),
  version_id uuid references public.prompt_versions (id) on delete set null,
  version_b_id uuid references public.prompt_versions (id) on delete set null,
  by_email   text not null,
  status     text not null default 'ok' check (status in ('ok', 'failed')),
  cost_usd   numeric(12, 6) check (cost_usd is null or cost_usd >= 0),
  credits    numeric(12, 3) check (credits is null or credits >= 0),
  details    jsonb not null default '{}'::jsonb
);

create index if not exists prompt_activity_at_idx on public.prompt_activity (at desc);
create index if not exists prompt_activity_feature_idx on public.prompt_activity (feature, at desc);

alter table public.prompt_versions enable row level security;
alter table public.prompt_activity enable row level security;

-- Make a version the current one for its feature, in one transaction.
create or replace function public.publish_prompt_version(p_id uuid, p_by text, p_kind text default 'publish')
returns uuid
language plpgsql
as $$
declare
  v public.prompt_versions;
begin
  if p_kind not in ('publish', 'rollback') then
    raise exception 'kind must be publish or rollback';
  end if;
  select * into v from public.prompt_versions where id = p_id for update;
  if not found then
    raise exception 'prompt version not found';
  end if;
  -- the old current one stops being current first, so the unique index never sees two
  update public.prompt_versions set is_current = false where feature = v.feature and is_current and id <> p_id;
  update public.prompt_versions
     set status = 'published', is_current = true,
         published_by = p_by, published_at = now()
   where id = p_id;
  insert into public.prompt_activity (kind, feature, version_id, by_email, details)
  values (p_kind, v.feature, p_id, p_by, jsonb_build_object('version', v.version));
  return p_id;
end $$;

-- the same rights and policy every other table has for the API login (atelier_api)
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'atelier_api') then
    grant select, insert, update, delete on public.prompt_versions, public.prompt_activity to atelier_api;
    grant execute on function public.publish_prompt_version(uuid, text, text) to atelier_api;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'prompt_versions' and policyname = 'atelier_api_all') then
      create policy atelier_api_all on public.prompt_versions for all to atelier_api using (true) with check (true);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'prompt_activity' and policyname = 'atelier_api_all') then
      create policy atelier_api_all on public.prompt_activity for all to atelier_api using (true) with check (true);
    end if;
  end if;
end $$;

-- nobody else may run it
revoke all on function public.publish_prompt_version(uuid, text, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'atelier_api') then
    grant execute on function public.publish_prompt_version(uuid, text, text) to atelier_api;
  end if;
end $$;

insert into public.app_settings (key, value) values
  ('prompt_test_daily_limit', '20'),
  ('prompt_test_photo_days', '30')
on conflict (key) do nothing;

notify pgrst, 'reload schema';
