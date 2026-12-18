-- =============================================================================
-- Walk-in customer folders are deleted 15 days after they were created.
-- Idempotent; run in the Supabase SQL editor after b2b-integration.sql.
--
-- The policy (privacy policy and Customer Data Protection Terms, Dec 17, 2026):
-- "photos and previews are kept for 15 days from upload and are then deleted
-- automatically ... Reusing a photo does not extend its 15-day period." The
-- daily job (backend/jobs/daily.mjs) deletes folders, with their photo and
-- every try-on, once expires_at has passed.
--
-- So a folder's expires_at can never be later than created_at + 15 days, for
-- everyone: store logins, the server and admins alike. A shorter expiry is
-- always allowed. created_at can't be set in the future or moved later.
-- The live database's customer_tryons_extend_folder trigger (function
-- customer_tryons_after_insert, not in this repo) still moves expires_at on
-- each new try-on; this trigger caps it, so a new try-on no longer keeps a
-- folder longer. Matches FOLDER_LIFETIME_DAYS in frontend/lib/b2b.ts.
--
-- History (re-running this file replaces earlier versions):
--   2026-11-25  capped at created_at + 15 days, for store logins only (0b10092)
--   2026-11-25  capped at now() + 15 days, so each try-on extended the folder (937d5f3)
--   2026-12-18  capped at created_at + 15 days for everyone (this version),
--               and folders already extended past that are brought back to it
-- =============================================================================

create or replace function public.customer_folders_cap_expiry()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_cap timestamptz;
begin
  if tg_op = 'INSERT' then
    new.created_at := least(coalesce(new.created_at, now()), now());
  else
    new.created_at := old.created_at; -- a folder's start date can't move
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

-- Folders a try-on already kept past their 15 days: back to created_at + 15
-- days. Any that are now past it are deleted by the next daily job.
update public.customer_folders
  set expires_at = created_at + interval '15 days'
  where expires_at > created_at + interval '15 days';
