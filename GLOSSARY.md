# Glossary

The words the code uses for Atelier's business. Module and variable names follow
these terms; when one changes meaning, update it here.

## Who uses Atelier

- **Member**: a shopper with an Atelier account (B2C). Spends their own credits.
  `memberships` table, `backend/lib/membership.mjs`.
- **Company**: a retail brand that buys Atelier for its stores. `b2b_companies`.
- **Store**: one of a company's shops, signed in on in-store iPads. Its credits are
  shared by every iPad. `b2b_stores`. Older code calls the store the "client"
  (`clientId` is the store id).
- **Device**: one registered tablet of a store. `b2b_devices`, one row per tablet
  per store, found again by the tablet's identifier (`hardware_id`: Android ID, or
  the iPad's IDFV kept in the Keychain), so it keeps its UUID (`device_id`) and its
  6-digit **device code** across sign-ins and reinstalls. `frontend/lib/device.ts`,
  `database/migrations/device-identity.sql`.
- **Owner**: the person who runs a company (the "Organization" in the owner portal
  flow doc). Signs in to the owner portal (`/owner`) to invite stores and follow
  their status, devices, credits and payments. One per company. `b2b_owners`,
  `backend/lib/ownerAuth.mjs`.
- **Store code**: the 4-letter code Atelier gives an owner for activation
  (`b2b_companies.company_code`, the "Organization code"). The owner's registered
  email is `b2b_companies.manager_email`.
- **Store manager**: the person a store's login belongs to. An owner invites them by
  email; the store's login (`b2b_stores.store_email`) is that email, so one email
  manages one store. `b2b_store_invites`, `backend/lib/ownerStores.mjs`.
- **Owner status**: a store as the owner sees it: invited, pending, active, low
  credits, expired, invite expired or deactivated. Computed only by the
  `b2b_owner_stores` view (`database/migrations/owner-portal.sql`).
- **Embed partner**: a website that embeds Atelier (white-label iframe). Pays per AI
  call from its own pool. `companies` + `credit_ledger`, `backend/lib/credits.mjs`.
  (Not the same as a B2B company.)

## Credits

- **Ledger**: where a caller's credits are spent from: partner, store or member.
  `backend/lib/spend.mjs` charges and refunds all three behind one interface.
- **Plan credits**: a store's credits for the current billing cycle. They expire when
  the cycle ends and never carry over.
- **Top-up credits**: credits a store bought on top of its plan. They never expire and
  are spent after plan credits.
- **Usable credits**: what a store can spend right now: plan credits (0 once the
  cycle has ended) plus top-up credits. Computed only by the `b2b_store_credits` view.
- **Effective status**: a store's state as the app shows it: active, trial,
  suspended or revoked. Computed only in the database (`store_effective_status()`).
- **Cancelled plan**: a store's paid plan marked not to continue
  (`b2b_stores.plan_cancelled_at`). It ends at the end of its cycle with no grace
  days; a new plan payment clears it. `database/migrations/store-plan-controls.sql`.
- **Paused store**: turned off by the store or its owner (`paused_at`): every AI
  feature is refused and its credits are on hold. Not a suspension: the cycle
  keeps running and plan credits still expire at its end.
- **Cancelled buying (shopper)**: a shopper turned buying credits off
  (`memberships.cancelled_at`). Packs never renew, so nothing else stops; credits
  already bought stay usable. Undone from the Premium page.
- **Paused account (shopper)**: a shopper turned AI features off
  (`memberships.paused_at`). If still paused when a calendar month ends (India
  time), the credits left expire. `database/migrations/member-plan-controls.sql`.
- **Reserved credits**: credits a store set aside for the last days of its cycle.
  Held (not spendable) until `b2b_reserve_release_days` before the cycle ends.
- **Spendable credits**: what a try-on may spend now: usable credits minus held
  reserved credits, 0 while paused. Computed only by the `b2b_store_credits` view.
- **Credit pack**: a member's one-time credit purchase (₹15 / ₹350 / ₹700).
- **Store billing**: a store's plan payments and top-ups (`backend/lib/b2bBilling.mjs`).
  Credit packs and store billing are the two product kinds in `backend/lib/payments.mjs`.

## AI features

- **Feature**: one AI capability: try-on, style, color, size, verdict, safety. Its
  name in every other vocabulary (embed toggle, store toggle, partner cost) is in
  `backend/lib/features.mjs`.
- **Try-on attempt**: one try-on from the app: call, apply the reported balance,
  read the outcome, save a real image. `frontend/lib/tryOnAttempt.ts`, shared by the
  shopper and store apps.
- **Stand-in** (fallback): the answer an AI feature gives when Gemini is unavailable.
  Marked `fallback: true` by the API; shown, never saved as a real result.
  `backend/lib/ai.mjs` marks it, `frontend/lib/aiOutcome.ts` reads it.
