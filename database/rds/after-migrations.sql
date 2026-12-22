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

-- The new tables' links to b2b_stores follow a store id change, as every other
-- link to b2b_stores on RDS does (on update cascade), so the admin can still
-- change a store's id. Only re-made when it isn't that way yet.
do $$
declare
  t text;
  c record;
begin
  foreach t in array array['b2b_store_plan_events', 'b2b_autopay'] loop
    for c in
      select con.conname
        from pg_constraint con
       where con.conrelid = to_regclass('public.' || t) and con.contype = 'f'
         and con.confrelid = 'public.b2b_stores'::regclass and con.confupdtype <> 'c'
    loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
      execute format('alter table public.%I add constraint %I foreign key (store_id) references public.b2b_stores (store_id) on update cascade on delete cascade',
                     t, c.conname);
      raise notice '% now follows store id changes', c.conname;
    end loop;
  end loop;
end $$;

grant usage on schema public to atelier_api;
grant select, insert, update, delete on all tables in schema public to atelier_api;
grant usage, select, update on all sequences in schema public to atelier_api;
grant execute on all functions in schema public to atelier_api;

notify pgrst, 'reload schema';
