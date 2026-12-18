-- =============================================================================
-- Shopper consent (the Atelier app, D2C): the privacy policy's "Consent" and
-- "Atelier asks you to confirm that you are 18 or older". Idempotent; run in the
-- Supabase SQL editor after b2c-app.sql and signin-dob.sql.
--
--   profiles.consent_at       when the shopper confirmed they are 18 or older
--                             and agreed to Atelier processing their photos and
--                             measurements; null = not given, or withdrawn
--   profiles.consent_version  the privacy policy version they agreed to
--   consent_events            every grant and withdrawal, kept as the record
--
-- Only the API writes these (POST /api/account/consent grants; Privacy > Delete
-- my photos withdraws, as the policy describes). A signed-in shopper can't set
-- or clear them directly: the trigger below keeps the stored values for the
-- `authenticated` role. Until this runs the app skips the consent step and the
-- API doesn't ask for it.
-- =============================================================================

alter table public.profiles add column if not exists consent_at      timestamptz;
alter table public.profiles add column if not exists consent_version text;

create table if not exists public.consent_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  action     text not null check (action in ('grant', 'withdraw')),
  version    text,
  created_at timestamptz not null default now()
);
create index if not exists consent_events_user_idx on public.consent_events (user_id, created_at desc);
alter table public.consent_events enable row level security;
drop policy if exists consent_events_own on public.consent_events;
create policy consent_events_own on public.consent_events for select to authenticated
  using (user_id = auth.uid());

-- The app writes profiles directly (name, date of birth, measurements...), so
-- the consent columns are protected per column: a signed-in shopper's write
-- keeps what was stored. The API (service role) is not affected.
create or replace function public.profiles_keep_consent()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.consent_at := null;
    new.consent_version := null;
  else
    new.consent_at := old.consent_at;
    new.consent_version := old.consent_version;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_keep_consent on public.profiles;
create trigger profiles_keep_consent
  before insert or update on public.profiles
  for each row execute function public.profiles_keep_consent();
