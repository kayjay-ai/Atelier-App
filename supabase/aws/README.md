# Moving the app's database to RDS

RDS (`nexoquasar-atelier-db`, database `atelier`) holds the Supabase backup of Dec 12, 2026.
The admin portal has used it since Dec 21. Before the app switches, these run on it as
`postgres`, in this order, each after a manual RDS snapshot and Vedant's OK:

1. `rds-compat.sql`: the columns, triggers and rights the app's API needs on the existing
   `auth.users` stand-in, and the `auth_email_codes` table. Drops and empties nothing.
2. The migrations below, from `supabase/migrations/`, in this order.
3. `after-migrations.sql`: the `atelier_api_all` policy and `atelier_api` rights on new tables,
   then `notify pgrst, 'reload schema'`.
4. `app-login.sql`: the app API's own login (`atelier_app_login`, a member of `atelier_api`).

Every file is idempotent, so one that was already applied before Dec 12 does no harm.

## Migrations added or changed after Dec 12

Marked **admin** where they touch a table or function the admin portal writes or calls.

| Order | File | New tables | Changes |
|---|---|---|---|
| 1 | `b2b-payments.sql` (changed) | `b2b_payments`, `b2b_terms_acceptances`, `b2b_topup_packs` if missing | **admin**: `b2b_stores` columns; functions `consume_store_credit`, `expire_b2b_stores`, `apply_b2b_payment`, `renew_store_plan` and others; view `b2b_store_summary` |
| 2 | `customer-folder-retention.sql` (changed) | | **admin**: trigger on `customer_folders` capping the expiry at 15 days |
| 3 | `apply-purchase.sql` | | `purchases` columns, function `apply_purchase` |
| 4 | `store-plan-controls.sql` | `b2b_store_plan_events` | **admin**: `b2b_stores` columns, view `b2b_store_credits`, `consume_store_credit`, `expire_b2b_stores` |
| 5 | `store-plan-controls-fix.sql` | | view `b2b_store_credits` |
| 6 | `member-plan-controls.sql` | `member_plan_events` | **admin**: `memberships` columns |
| 7 | `b2b-topup-rules.sql` | | **admin**: `b2b_plans` columns, `b2b_apply_payment_core` and `apply_b2b_payment` (the admin's `b2b_apply_payment_force` / `b2b_manual_payment` may call the core one) |
| 8 | `shopper-consent.sql` | `consent_events` | **admin**: `profiles` columns and a trigger on `profiles` that keeps the consent fields |
| 9 | `b2b-account-deletion.sql` | | **admin**: `b2b_companies` columns, `b2b_owner_otps`, function `delete_b2b_company` |
| 10 | `b2b-autopay.sql` | `b2b_autopay` | `b2b_payments` columns |
| 11 | `member-credit-expiry.sql` | `member_credit_lots` | **admin**: triggers on `memberships` and `purchases`, `refund_tryon` |
| 12 | `store-pause-plan-credits.sql` | | view `b2b_store_credits`, `consume_store_credit` |
| 13 | `store-trial-credits-expire.sql` | | view `b2b_store_credits` |

The new tables all have row security on; `after-migrations.sql` gives them the
`atelier_api_all` policy.
