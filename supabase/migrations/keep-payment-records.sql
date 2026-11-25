-- =============================================================================
-- Keep B2C payment records when a shopper deletes their account.
-- Idempotent; run in the Supabase SQL editor after credit-packs.sql.
--
-- Why: purchases.user_id was ON DELETE CASCADE, so "Delete account"
-- (POST /api/account/delete) also erased the shopper's paid orders. Tax law
-- (GST) needs those kept for years. Now the order stays and only loses its link
-- to the person: user_id becomes null. The amount, credits, Cashfree order id and
-- dates remain; nothing personal is stored on the row.
--
-- The backend tolerates either state: grantCredits() skips a paid order whose
-- user is gone (lib/membership.mjs) instead of failing the webhook.
-- =============================================================================

alter table public.purchases alter column user_id drop not null;

-- Replace every foreign key from purchases.user_id to auth.users (its name may
-- differ on the live database) with one that sets null instead of deleting.
do $$
declare
  c record;
begin
  for c in
    select con.conname
      from pg_constraint con
      join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
     where con.conrelid = 'public.purchases'::regclass
       and con.contype = 'f'
       and con.confrelid = 'auth.users'::regclass
       and att.attname = 'user_id'
       and con.confdeltype <> 'n'          -- 'n' = ON DELETE SET NULL already
  loop
    execute format('alter table public.purchases drop constraint %I', c.conname);
  end loop;

  if not exists (
    select 1 from pg_constraint con
     where con.conrelid = 'public.purchases'::regclass
       and con.contype = 'f'
       and con.confrelid = 'auth.users'::regclass
  ) then
    alter table public.purchases
      add constraint purchases_user_id_fkey
      foreign key (user_id) references auth.users (id) on delete set null;
  end if;
end;
$$;
