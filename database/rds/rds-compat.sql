-- =============================================================================
-- Atelier on AWS RDS: what Supabase provided that the schema relies on.
-- Run on the RDS database as the master user (postgres); safe to run again
-- (idempotent). Then app-login.sql for our API's login.
--
-- It fits what is already on RDS (Dec 2026): auth.users, auth.sessions,
-- auth.uid() and auth.role() exist as stand-ins, the admin API connects as a
-- member of atelier_api, and every table with row security has an
-- "atelier_api_all" policy. Nothing here drops or empties a table.
--
-- 1. auth.users: one row per account. The columns the API needs are added to
--    the stand-in. cognito_sub = the Cognito user (app user pool) that signs in
--    as this account: a new account's id is its sub; an account copied from
--    Supabase keeps its old id and gets linked (backend/lib/auth.mjs). The
--    signup triggers fire only for rows the API adds (cognito_sub set), not for
--    the admin rows the admin API adds.
-- 2. auth.uid() / auth.role() / auth.jwt(): read from settings the API sets per
--    call (lib/pg.mjs asUser), so SQL functions that ask "who is calling" work.
-- 3. The roles anon / authenticated / service_role, so the GRANTs and policies
--    in database/migrations/*.sql still apply cleanly to this database.
-- 4. auth.sessions: an empty stand-in (Cognito keeps sessions), so functions
--    that clean it up still run.
-- 5. public.auth_email_codes: sign-up and password-reset codes (hashed).
-- =============================================================================

create schema if not exists auth;

-- 3. Supabase's role names (no login).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;

-- 1. Accounts.
create table if not exists auth.users (
  id uuid primary key,
  email text,
  email_confirmed_at timestamptz,
  banned_until timestamptz,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  raw_app_meta_data jsonb not null default '{}'::jsonb,
  last_sign_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- A copy of Supabase's own auth.users has these already; a hand-made one may not.
alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table auth.users add column if not exists banned_until timestamptz;
alter table auth.users add column if not exists raw_user_meta_data jsonb default '{}'::jsonb;
alter table auth.users add column if not exists raw_app_meta_data jsonb default '{}'::jsonb;
alter table auth.users add column if not exists last_sign_in_at timestamptz;
alter table auth.users add column if not exists created_at timestamptz default now();
alter table auth.users add column if not exists updated_at timestamptz default now();
alter table auth.users add column if not exists cognito_sub text;
create unique index if not exists users_cognito_sub_key on auth.users (cognito_sub) where cognito_sub is not null;
-- Supabase's generated column; harmless if it already exists.
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'confirmed_at') then
    alter table auth.users add column confirmed_at timestamptz generated always as (email_confirmed_at) stored;
  end if;
end $$;
create unique index if not exists users_email_lower_key on auth.users (lower(email));

-- 4. Sessions stand-in.
create table if not exists auth.sessions (
  id uuid primary key,
  user_id uuid references auth.users (id) on delete cascade,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create table if not exists auth.refresh_tokens (
  id bigserial primary key,
  session_id uuid,
  user_id text,
  revoked boolean default false,
  created_at timestamptz default now()
);

-- 2. Who is calling. Only the two settings our API sets (lib/pg.mjs asUser),
-- not request.jwt.claims: the admin API's requests fill that one in (role
-- atelier_api), and both functions must stay empty for it, as they were.
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create or replace function auth.role() returns text
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.role', true), '')::text
$$;

create or replace function auth.jwt() returns jsonb
language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role(), auth.jwt() to anon, authenticated, service_role;

-- Signup: the profile and membership rows, as on Supabase (the functions come
-- from the copied schema; the triggers on auth.users don't, since pg_dump of
-- public leaves them out).
do $$
begin
  if to_regprocedure('public.handle_new_user()') is not null then
    drop trigger if exists on_auth_user_created on auth.users;
    create trigger on_auth_user_created after insert on auth.users
      for each row when (new.cognito_sub is not null) execute function public.handle_new_user();
  end if;
  if to_regprocedure('public.handle_new_membership()') is not null then
    drop trigger if exists on_auth_user_created_membership on auth.users;
    create trigger on_auth_user_created_membership after insert on auth.users
      for each row when (new.cognito_sub is not null) execute function public.handle_new_membership();
  end if;
end $$;

-- 5. Emailed codes for sign-up and password reset (the code itself is never stored).
create table if not exists public.auth_email_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  purpose text not null check (purpose in ('signup', 'recovery')),
  code_hash text not null,
  attempts int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists auth_email_codes_lookup on public.auth_email_codes (email, purpose, created_at desc);
alter table public.auth_email_codes enable row level security;

-- 6. What the APIs' role (atelier_api) may use: the new codes table (with the
--    same kind of policy as every other table) and the account rows.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'atelier_api') then
    grant usage on schema auth to atelier_api;
    grant select, insert, update, delete on auth.users to atelier_api;
    grant execute on function auth.uid(), auth.role(), auth.jwt() to atelier_api;
    grant select, insert, update, delete on public.auth_email_codes to atelier_api;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'auth_email_codes' and policyname = 'atelier_api_all') then
      create policy atelier_api_all on public.auth_email_codes for all to atelier_api using (true) with check (true);
    end if;
  end if;
end $$;

-- Old codes: a day is plenty (the daily job's retention could also clear them).
delete from public.auth_email_codes where created_at < now() - interval '1 day';
