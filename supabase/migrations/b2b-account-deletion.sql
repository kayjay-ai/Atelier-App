-- =============================================================================
-- A business can delete its own account (Customer Data Protection Terms,
-- Dec 17, 2026: "If the Customer deletes its account, all remaining credits,
-- including top-up credits, are lost and cannot be restored or transferred.
-- End-user data is then deleted or returned as described under Requests,
-- incidents and termination."). Idempotent; run in the Supabase SQL editor
-- AFTER owner-profile-code.sql, store-plan-controls.sql and b2b-autopay.sql.
--
-- The owner starts it in the owner portal (Profile → Delete company account),
-- confirmed with the company name and a code emailed to the owner. The API
-- (backend/lib/ownerAccount.mjs) first cancels each store's automatic renewal
-- and deletes its customer folders with their photos and try-ons, then calls
-- delete_b2b_company(), which in one transaction:
--   * removes every store's credits (plan and top-up) with a ledger line,
--   * deactivates every store, signs out its devices and revokes open invites,
--   * marks the company deleted (status 'inactive', deleted_at).
-- Payments, invoices and Terms acceptances are kept: accounting records are
-- retained for eight years (privacy policy). Logins are blocked by the API.
-- =============================================================================

-- ── 1. The owner's confirmation code has its own purpose ────────────────────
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
  check (purpose in ('activation', 'reset', 'profile', 'delete_account'));

-- ── 2. When and by whom the company was deleted ──────────────────────────────
alter table public.b2b_companies add column if not exists deleted_at timestamptz;
alter table public.b2b_companies add column if not exists deleted_by text;

-- ── 3. The database part of the deletion ─────────────────────────────────────
-- Returns { ok, stores, credits_removed } or { ok: false, error }.
create or replace function public.delete_b2b_company(p_company_id uuid, p_by text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  co        public.b2b_companies;
  s         public.b2b_stores;
  n_stores  int := 0;
  n_credits int := 0;
begin
  select * into co from public.b2b_companies where company_id = p_company_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'unknown_company'); end if;

  for s in select * from public.b2b_stores where company_id = p_company_id for update loop
    n_stores := n_stores + 1;
    if s.credits_balance > 0 then
      n_credits := n_credits + s.credits_balance;
      insert into public.b2b_credit_ledger (store_id, delta, balance_after, reason, note, topup_delta)
      values (s.store_id, -s.credits_balance, 0, 'adjustment',
              'company account deleted by its owner: remaining credits are lost', -greatest(s.topup_credits, 0));
    end if;
    update public.b2b_stores
       set credits_balance = 0, topup_credits = 0, reserved_credits = 0, reserved_for = null,
           paused_at = null, plan_cancelled_at = coalesce(plan_cancelled_at, now()),
           status = 'inactive', deactivated_at = coalesce(deactivated_at, now()), updated_at = now()
     where store_id = s.store_id;
    update public.b2b_devices set status = 'sign_out_requested'
     where store_id = s.store_id and status = 'active';
    update public.b2b_store_invites set status = 'revoked'
     where store_id = s.store_id and status = 'sent';
    update public.b2b_autopay set status = 'ended', ended_at = coalesce(ended_at, now()), updated_at = now()
     where store_id = s.store_id;
  end loop;

  update public.b2b_companies
     set status = 'inactive', deleted_at = coalesce(deleted_at, now()), deleted_by = coalesce(deleted_by, p_by)
   where company_id = p_company_id;

  return jsonb_build_object('ok', true, 'stores', n_stores, 'credits_removed', n_credits);
end;
$$;

revoke execute on function public.delete_b2b_company(uuid, text) from public, anon, authenticated;
grant execute on function public.delete_b2b_company(uuid, text) to service_role;

notify pgrst, 'reload schema';
