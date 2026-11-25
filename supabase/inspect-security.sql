-- Read-only security check of the live database, as ONE JSON value. Run it in
-- the Supabase SQL editor and copy the single result cell. Complements
-- inspect-schema.sql (which lists tables, policies and functions):
--   callable_definer_functions  security-definer functions the app's keys can
--                               call (anon = anyone with the public key,
--                               authenticated = any signed-in user). Each one
--                               runs with full rights, so it must check its
--                               caller itself.
--   views                       whether each view applies the caller's
--                               row-level security (security_invoker) and who
--                               may read it
--   storage_policies            who may read / write which Storage files
--   is_admin, extend_folder     definitions of two functions the app relies on
select jsonb_pretty(jsonb_build_object(
  'callable_definer_functions', (
    select jsonb_agg(
      p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
      || case when has_function_privilege('anon', p.oid, 'execute') then '  [anon]' else '' end
      || case when has_function_privilege('authenticated', p.oid, 'execute') then '  [authenticated]' else '' end
      order by p.proname)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
  ),
  'views', (
    select jsonb_agg(jsonb_build_object(
      'view', c.relname,
      'security_invoker', coalesce(array_to_string(c.reloptions, ',') ilike '%security_invoker=true%'
                                   or array_to_string(c.reloptions, ',') ilike '%security_invoker=on%', false),
      'anon_select', has_table_privilege('anon', c.oid, 'select'),
      'authenticated_select', has_table_privilege('authenticated', c.oid, 'select')) order by c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('v', 'm')
  ),
  'storage_policies', (
    select jsonb_agg(jsonb_build_object('name', policyname, 'cmd', cmd, 'roles', roles, 'using', qual, 'check', with_check) order by policyname)
    from pg_policies where schemaname = 'storage' and tablename = 'objects'
  ),
  'is_admin', (select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public' and p.proname = 'is_admin' limit 1),
  'extend_folder', (select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = 'customer_tryons_after_insert' limit 1)
)) as checks;
