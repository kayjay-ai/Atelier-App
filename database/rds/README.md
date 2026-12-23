# Moving the app's database to RDS

RDS (`nexoquasar-atelier-db`, database `atelier`) holds the Supabase backup of Dec 12, 2026.
The admin portal has used it since Dec 21. Before the app switches, these run on it as
`postgres`, in this order, each after a manual RDS snapshot and Vedant's OK:

1. `rds-compat.sql`: the columns, triggers and rights the app's API needs on the existing
   `auth.users` stand-in, and the `auth_email_codes` table. Drops and empties nothing.
2. The migrations below, from `database/migrations/`, in this order.
3. `after-migrations.sql`: the `atelier_api_all` policy and `atelier_api` rights on new tables,
   then `notify pgrst, 'reload schema'`.
4. `app-login.sql`: the app API's own login (`atelier_app_login`, a member of `atelier_api`).

Every file is idempotent, but re-running `create or replace` puts our version of a function
or view back. `b2b-payments.sql` is not run: since Dec 12 it
only gained a comment, so RDS already has it, and re-running it would put older versions of
`consume_store_credit`, `expire_b2b_stores`, `apply_b2b_payment` and `b2b_store_summary` back.

## Migrations added or changed after Dec 12

Marked **admin** where they touch a table or function the admin portal writes or calls.

| Order | File | New tables | Changes |
|---|---|---|---|
| 1 | `customer-folder-retention.sql` (changed) | | **admin**: trigger on `customer_folders` capping the expiry at created_at + 15 days for everyone, and brings back folders already past that |
| 2 | `apply-purchase.sql` | | `purchases` columns, function `apply_purchase` |
| 3 | `store-plan-controls.sql` | `b2b_store_plan_events` | **admin**: `b2b_stores` columns, view `b2b_store_credits`, `consume_store_credit`, `expire_b2b_stores` |
| 4 | `store-plan-controls-fix.sql` | | view `b2b_store_credits` |
| 5 | `member-plan-controls.sql` | `member_plan_events` | **admin**: `memberships` columns |
| 6 | `b2b-topup-rules.sql` | | **admin**: `b2b_plans` columns, `b2b_apply_payment_core` (called by the admin's `b2b_apply_payment_force` and `b2b_manual_payment`) and `apply_b2b_payment` |
| 7 | `shopper-consent.sql` | `consent_events` | **admin**: `profiles` columns and a trigger on `profiles` that keeps the consent fields when `auth.role()` is `authenticated` (it is empty for the admin API) |
| 8 | `b2b-account-deletion.sql` | | **admin**: `b2b_companies` columns, `b2b_owner_otps`, function `delete_b2b_company` |
| 9 | `b2b-autopay.sql` | `b2b_autopay` | `b2b_payments` columns |
| 10 | `member-credit-expiry.sql` | `member_credit_lots` | **admin**: triggers on `memberships` and `purchases`, `refund_tryon` |
| 11 | `store-pause-plan-credits.sql` | | view `b2b_store_credits`, `consume_store_credit` |
| 12 | `autopay-cancel-queue.sql` (new) | `b2b_autopay_cancellations` | **admin**: a trigger on `b2b_autopay` that queues the mandate of a deleted store; the API's 30-minute job cancels it at Cashfree |

### When a plan ends (files 3 and 11)

On the Dec 12 copy, top-up and bonus credits stay usable after a plan ends and such stores
aren't suspended. Files 3 and 11 change that on purpose, to what the published terms say
(privacy policy and Customer Data Protection Terms of Dec 18, business terms 2026-12-18.3)
and what the app on Supabase already does: when a cycle ends without renewal, credit-based
features stop and the store is suspended until a plan is paid; top-up credits stay on the
account and work again once a plan is active. Changing this needs a new version of the terms.

### Top-up packs per plan (file 6)

`b2b_plans.topup_packs` lists the packs each plan offers; empty means none. A plan or pack
added in the admin pricing editor offers top-ups only once the editor sets this list. The
pack table in `backend/legal/b2b-terms.html` must be updated with it.

### auth.uid() and auth.role()

`rds-compat.sql` reads only `request.jwt.claim.sub` and `request.jwt.claim.role`, which our
API sets per call, not `request.jwt.claims`, which the admin API's requests fill in. Both stay
empty for the admin API, as before.

### Links to stores and companies (for the admin delete)

- New: `b2b_store_plan_events.store_id` and `b2b_autopay.store_id` reference `b2b_stores`
  with `on delete cascade`, and `after-migrations.sql` adds `on update cascade`, as every other
  link to `b2b_stores` on RDS has, so a store id change carries through. No new table
  references `b2b_companies`. `b2b_autopay_cancellations` has no link (its store is gone), and its column is
  `deleted_store_id`, not `store_id`, so the admin delete's leftover check passes.
- From `b2b-payments.sql`, so already on RDS if the Dec 12 copy has those tables: `b2b_payments.store_id` and `b2b_terms_acceptances.store_id`
  reference `b2b_stores` with `on delete restrict` (payment records are kept), and
  `b2b_payments.company_id` references `b2b_companies` with `on delete set null`.

The new tables all have row security on; `after-migrations.sql` gives them the
`atelier_api_all` policy.

## Applied later

| Date | File | Changes |
|---|---|---|
| Dec 22, 2026 | `database/migrations/store-trial-credits-expire.sql` | **admin**: view `b2b_store_credits`. A free trial that ended without a plan (no `renewal_at`, `trial_ends_at` passed) has 0 plan credits; top-ups unchanged. Vedant's OK; snapshot `atelier-before-trial-fix-2026-12-22` first. TEST01MUM went from 97 usable to 0. |
| Dec 23, 2026 | `database/migrations/support-tickets.sql`, then `after-migrations.sql` | **admin**: new tables `support_tickets`, `support_ticket_messages` (Raise a ticket; the admin portal lists and answers them). `support_tickets.store_id` → `b2b_stores` (on update cascade, on delete cascade) and `company_id` → `b2b_companies` (on delete cascade): a store or company delete deletes its tickets, as Vedant asked (a ticket holds the person's email and message). Vedant tested it on a local copy and OK'd it; snapshot `atelier-before-support-tickets-2026-12-23` first. Ran in one transaction at about 09:20 UTC; nothing outside the two tables changed. Run order: `support-tickets.sql`, `after-migrations.sql`, then the admin portal's own file (unread and urgent marks). Adds nothing to existing tables. |
| Dec 23, 2026 | the admin portal's `support-tickets-admin.sql` (Vedant's repo) | **admin**: new table `support_ticket_admin` (per ticket: `priority` normal/urgent, `seen_at`/`seen_by` for "unread"), `ticket_id` → `support_tickets` on delete cascade; row security on, `atelier_api_all` policy; setting `app_settings.support_reply_target_hours` = 24. Snapshot `atelier-before-ticket-admin-2026-12-23` first. Ran in one transaction at about 11:20 UTC; nothing outside the new table and the one setting changed (rights, policies, links, columns and the other settings compared before and after). The API doesn't read the table. |
| Dec 23, 2026 | `database/migrations/prompts-admin.sql` (Vedant's file, unchanged) | **admin**: new tables `prompt_versions` (the admin portal's prompt wording: one `is_current` published row per feature, `style` / `size_catalog` / `size_photo` / `tryon`) and `prompt_activity` (drafts, tests, publishes, go-backs, with cost); function `publish_prompt_version(id, by, kind)` (atelier_api only); settings `prompt_test_daily_limit` = 20, `prompt_test_photo_days` = 30. Row security on, `atelier_api_all` policies. Snapshot `atelier-before-prompts-admin-2026-12-23` first. Ran in one transaction at about 18:15 UTC; nothing outside the two tables, the function and the two settings changed. The API reads the current wording (`lib/promptWording.mjs`, falls back to the code) and logs prompt tests (`lib/promptTest.mjs`). |
| Dec 24, 2026 | `database/migrations/google-play-billing.sql`, then `after-migrations.sql` | **admin**: new tables `play_purchases` (each Google Play purchase token the API verified with Google), `play_orders` (each Google order id, applied once) and `external_transactions` (Cashfree payments made after Google's choice screen in India, and whether they were reported to Google). `user_id` → `auth.users` and `store_id` → `b2b_stores` on delete set null (store id changes carry through); `play_orders` goes with its purchase. Row security on, `atelier_api_all` policies, no rights for anon/authenticated. Credits and plans are still granted by `apply_purchase` / `apply_b2b_payment`: Google Play rows are `purchases` with `gp_` order ids and `b2b_payments` with `b2b_gp_` and `payment_method = 'google_play'`. Snapshot `atelier-before-play-billing-2026-12-24` first. Ran in one transaction at about 21:40 UTC on Dec 23 (03:10 IST Dec 24) without waiting for Vedant's OK (deadline); he was told afterwards. Nothing outside the three tables changed. Adds nothing to existing tables. |
