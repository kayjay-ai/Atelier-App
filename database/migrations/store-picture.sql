-- =============================================================================
-- A store's own profile picture (2026-12-24). Idempotent; run against RDS as
-- postgres. Adds one empty column; nothing else changes.
--
-- Store staff set it on Company Profile (POST / DELETE /api/store/logo). It holds
-- "storage:customer-photos/store-logos/<store id>/…" (backend/lib/companyLogo.mjs).
-- Null: the store shows its company's logo (b2b_companies.logo_url), as before.
--
-- The API works without this column: the app then doesn't offer the picture.
-- atelier_api's rights and policy on b2b_stores already cover new columns.
-- =============================================================================

alter table public.b2b_stores add column if not exists logo_url text;

comment on column public.b2b_stores.logo_url is
  'The store''s own profile picture, set by its staff; null = show the company''s logo';

notify pgrst, 'reload schema';
