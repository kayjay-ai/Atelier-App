-- =============================================================================
-- Customer Data Protection Terms acceptance (2026-12-07).
--
-- A business (organization = b2b_companies) accepts the Customer Data
-- Protection Terms through its owner in the owner portal. Each acceptance is
-- kept as a record: which organization, which version, who accepted (name and
-- email as they were then), when, and from where. A new version of the terms
-- (backend/lib/ownerAuth.mjs DATA_TERMS) asks every organization again; older
-- acceptances stay as history.
--
-- Not to be confused with b2b_terms_acceptances (b2b-payments.sql): that one is
-- the payment Terms & Conditions a store ticks at each checkout.
--
-- Until this runs, the portal still works; it just can't take acceptances yet.
-- Only the API (service role) reads or writes this table.
-- Idempotent — safe to re-run. Run AFTER owner-portal.sql.
-- =============================================================================

create table if not exists public.b2b_data_terms_acceptances (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.b2b_companies (company_id) on delete cascade,
  owner_id        uuid references public.b2b_owners (owner_id) on delete set null,
  document        text not null check (document in ('data_protection')),
  version         text not null,
  accepted_name   text not null,
  accepted_email  text not null,
  ip              text,
  user_agent      text,
  accepted_at     timestamptz not null default now()
);

-- One acceptance per organization per version (accepting twice is a no-op).
create unique index if not exists b2b_data_terms_acceptances_once
  on public.b2b_data_terms_acceptances (company_id, document, version);

alter table public.b2b_data_terms_acceptances enable row level security;
-- No policies: the app's own logins can't read or write it; the API uses the service role.
revoke all on public.b2b_data_terms_acceptances from anon, authenticated;

notify pgrst, 'reload schema';
