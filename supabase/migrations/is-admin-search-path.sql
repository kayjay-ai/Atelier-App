-- =============================================================================
-- Pin is_admin()'s search path. Idempotent; run in the Supabase SQL editor.
--
-- is_admin() is SECURITY DEFINER (it runs with its owner's rights) and every
-- admin_all policy calls it. Without a fixed search_path, the table it reads
-- ("admins") is looked up through the caller's search path. Nothing in the app
-- lets a caller change that, so this is defence in depth, matching every other
-- definer function here (set search_path = public).
-- The body is unchanged: an admin is a row in public.admins for auth.uid().
-- =============================================================================

alter function public.is_admin() set search_path = public;
