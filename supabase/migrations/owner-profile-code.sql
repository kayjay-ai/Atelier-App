-- =============================================================================
-- Owner profile codes (2026-11-29): changing the owner's name or phone in
-- Profile → Edit takes a 6-digit code emailed to the owner. Those codes live in
-- b2b_owner_otps with purpose 'profile', so the purpose check must allow it.
-- Until this runs, the API answers "Changing your details isn't available yet".
-- Idempotent — safe to re-run. Run AFTER owner-portal.sql.
-- =============================================================================

-- Replace whichever check limits b2b_owner_otps.purpose (whatever it is named).
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.b2b_owner_otps'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%purpose%'
  loop
    execute format('alter table public.b2b_owner_otps drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.b2b_owner_otps add constraint b2b_owner_otps_purpose_check
  check (purpose in ('activation', 'reset', 'profile'));

notify pgrst, 'reload schema';
