-- =============================================================================
-- Our API's own database login on RDS, set up the way the admin API's is: a
-- login that is a member of the role atelier_api, so it has that role's
-- rights (read, write, run functions; no changes to the structure) and the
-- "atelier_api_all" row-security policies apply to it. The API also switches
-- to atelier_api on connect (DATABASE_ROLE=atelier_api in backend/.env).
--
-- Run once as the master user (postgres), after rds-compat.sql. Put a long
-- random password in place of <password> (openssl rand -hex 24); it goes only
-- into DATABASE_URL in the server's backend.env, never into git or chat.
-- =============================================================================

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'atelier_app_login') then
    create role atelier_app_login login inherit connection limit 30;
  end if;
end $$;

alter role atelier_app_login password '<password>';
grant atelier_api to atelier_app_login;
grant connect on database atelier to atelier_app_login;
