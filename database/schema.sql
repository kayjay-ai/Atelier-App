-- Atelier's first tables: profiles and try-on history. The rest of the schema
-- comes from database/migrations/. The RDS database was restored from a backup
-- that already has all of this, so this file is the record, not a setup step.
-- Photos are in S3 (backend/lib/objectStore.mjs), under the paths saved here:
--   user-photos      <user id>/reference.jpg
--   try-on-results   <user id>/<try-on id>.jpg

-- ---------------------------------------------------------------------------
-- Profiles (structured user data — prefer this over auth.user_metadata)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  name text not null,
  measurements jsonb,
  style_profile jsonb,
  color_analysis jsonb,
  photo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create policy "Users read own profile"
  on public.profiles for select
  using (auth.uid() = id);

create policy "Users insert own profile"
  on public.profiles for insert
  with check (auth.uid() = id);

create policy "Users update own profile"
  on public.profiles for update
  using (auth.uid() = id);

-- Auto-create profile row on signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'name', split_part(coalesce(new.email, 'user'), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- Try-on history (metadata in Postgres, images in S3)
-- ---------------------------------------------------------------------------
create table if not exists public.try_ons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  product_id text not null,
  product_name text not null,
  garment_color text,
  storage_path text not null,
  demo boolean not null default false,
  retailer_product_url text,
  created_at timestamptz not null default now()
);

create index if not exists try_ons_user_created_idx
  on public.try_ons (user_id, created_at desc);

alter table public.try_ons enable row level security;

create policy "Users read own try-ons"
  on public.try_ons for select
  using (auth.uid() = user_id);

create policy "Users insert own try-ons"
  on public.try_ons for insert
  with check (auth.uid() = user_id);

create policy "Users delete own try-ons"
  on public.try_ons for delete
  using (auth.uid() = user_id);
