-- =============================================================================
-- Run after applying migrations to RDS (as postgres). Safe to run again.
-- Every table with row security gets the same "atelier_api_all" policy the
-- admin API's tables have, and the atelier_api role gets the usual rights on
-- anything new, so both APIs (which work as atelier_api) see the new tables.
-- Nothing is dropped or changed for existing tables that already have it.
-- =============================================================================

do $$
declare t record;
begin
  if not exists (select 1 from pg_roles where rolname = 'atelier_api') then
    raise notice 'No atelier_api role here: nothing to do.';
    return;
  end if;
  for t in
    select c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
       and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.policyname = 'atelier_api_all')
  loop
    execute format('create policy atelier_api_all on public.%I for all to atelier_api using (true) with check (true)', t.relname);
    raise notice 'atelier_api_all added on %', t.relname;
  end loop;
end $$;

grant usage on schema public to atelier_api;
grant select, insert, update, delete on all tables in schema public to atelier_api;
grant usage, select, update on all sequences in schema public to atelier_api;
grant execute on all functions in schema public to atelier_api;

notify pgrst, 'reload schema';
