-- =============================================================================
-- Walk-in customer folders are kept at most 15 days past their last activity.
-- Idempotent; run in the Supabase SQL editor after b2b-integration.sql.
--
-- Why: the iPad writes customer_folders straight to the database (row-level
-- security: its own store only). The 15-day expiry was only a column default,
-- so a store login could insert or update a folder with any expires_at and keep
-- a customer's photo indefinitely. The daily job deletes folders by expires_at.
--
-- Now, for store logins (the `authenticated` role), a folder can never be set to
-- expire more than 15 days from now. That keeps the live database's
-- customer_tryons_extend_folder trigger working (each new try-on moves the
-- expiry to 15 days from that visit), while a store can't push it further.
-- An expiry the server (service role) or an Atelier admin set later than that
-- is kept when the store edits the folder. Matches FOLDER_LIFETIME_DAYS in
-- frontend/lib/b2b.ts.
--
-- (First version, 2026-11-25: capped at created_at + 15 days, which undid the
-- extend-on-visit trigger. Re-running this file replaces it.)
-- =============================================================================

create or replace function public.customer_folders_cap_expiry()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_cap timestamptz := now() + interval '15 days';
  v_admin boolean := false;
begin
  if coalesce(auth.role(), '') <> 'authenticated' then
    return new;
  end if;
  begin
    v_admin := coalesce(public.is_admin(), false);
  exception when undefined_function then
    v_admin := false;
  end;
  if v_admin then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.created_at := least(coalesce(new.created_at, now()), now());
  else
    new.created_at := old.created_at; -- a folder's start date can't move
    v_cap := greatest(v_cap, old.expires_at); -- keep a longer expiry the server or an admin set
  end if;

  if new.expires_at is null or new.expires_at > v_cap then
    new.expires_at := v_cap;
  end if;
  return new;
end;
$$;

drop trigger if exists customer_folders_cap_expiry on public.customer_folders;
create trigger customer_folders_cap_expiry
  before insert or update on public.customer_folders
  for each row execute function public.customer_folders_cap_expiry();
