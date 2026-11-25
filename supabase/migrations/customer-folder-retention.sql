-- =============================================================================
-- Walk-in customer folders never outlive their 15 days.
-- Idempotent; run in the Supabase SQL editor after b2b-integration.sql.
--
-- Why: the iPad writes customer_folders straight to the database (row-level
-- security: its own store only). The 15-day expiry was only a column default,
-- so a store login could insert or update a folder with any expires_at and keep
-- a customer's photo past what the customer agreed to ("kept for 15 days",
-- app/store/new-customer.tsx). The daily job deletes folders by expires_at.
--
-- Now, for store logins (the `authenticated` role), expires_at is at most
-- created_at + 15 days. The server (service role) and Atelier admins are not
-- limited, e.g. to keep a folder for a dispute.
-- Matches FOLDER_LIFETIME_DAYS in frontend/lib/b2b.ts.
-- =============================================================================

create or replace function public.customer_folders_cap_expiry()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_cap timestamptz;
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
    new.created_at := coalesce(new.created_at, now());
    if new.created_at > now() then new.created_at := now(); end if;
  else
    new.created_at := old.created_at; -- the start of the 15 days can't move
  end if;

  v_cap := new.created_at + interval '15 days';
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
