# Paying from the Android app, Google Play Billing (kept for later) and R8

## How the Android app sells now (from versionCode 5)

Decided on 2026-12-24: the Android app doesn't use Google Play Billing for now. Everything is paid on the website with Cashfree.

1. In the app, "Choose a plan" (shoppers, on Premium) or "Choose a plan or top-up" (stores, on Plan & Credits) asks the server for a link: `POST /api/pay/link`, `backend/lib/payLink.mjs`.
2. The app opens the link in a browser tab: `https://atelierbyquasar.in/checkout`, `frontend/app/checkout.tsx`.
   The link pays for the account used in the app, so nobody signs in again. It works for one hour, and only for paying.
3. The user chooses a pack, plan or top-up there and pays with Cashfree. The server confirms the payment and adds the credits, as on the rest of the website.
4. The page shows "Payment confirmed" and opens the app again, with the new credits showing. If the browser doesn't allow that, the page has an "Open the Atelier app" button.

`APP_WEB_CHECKOUT=off` on the server hides these buttons in the app without a new build.

**Wording (from versionCode 7).** The Android app speaks of plans and top-ups. It shows no prices, amounts, payments, invoices or Automatic renewal section for shoppers and stores; those are on the website, which shows every price before anyone pays. The wording is chosen with `say()` in `frontend/lib/wording.ts`. The web and iPad text is unchanged, but since 2026-12-24 their Plan & Credits page has no Automatic renewal or Invoices section either. Automatic renewal is set up when buying a plan, and can be turned on again only on the checkout page.

**Google Play policy.** Google's [Payments policy](https://support.google.com/googleplay/android-developer/answer/9858738) (section 4) says apps "may not lead users to a payment method other than Google Play's billing system", and names buttons and links.
The exceptions need enrolment in one of Google's programs. The India program we read about ([answer 13306652](https://support.google.com/googleplay/android-developer/answer/13306652)) covers alternative billing inside the app, reported to Google. It doesn't clearly cover a link to our own website.
So Google may reject the app, or remove it later, because of these buttons. If that happens, set `APP_WEB_CHECKOUT=off`, or bring back the flow below.

**Bringing Google Play Billing back.** The server side is still here and is off until its settings are filled in. The app side was removed: get it from commit `533fc3a` (`frontend/lib/playBilling*.ts`, `frontend/lib/cashfreeChoiceSheet.tsx`, their use in `purchaseOptions.tsx` and `store/plan.tsx`, the `expo-iap` package and plugin, and its R8 keep rules).

Sections 1 to 5 below describe that flow, not the current app.

## The Google Play Billing flow (not in use)

In versionCode 4, the Android app sold everything through Google Play.
For users in India, Google's choice screen can offer Cashfree instead (user choice billing).
Users elsewhere only see Google Play: Google decides from the user's Play country.
The web app and the iPad are unchanged and pay with Cashfree.

How it works in the code: `backend/lib/playBilling.mjs` handles Google Play purchases and Google's notifications.
`backend/lib/alternativeBilling.mjs` handles a Cashfree payment made after the choice screen and its report to Google.
In the app, `frontend/lib/playBilling.android.ts` does the purchase flow.
The tables are in `database/migrations/google-play-billing.sql`.

Nothing is unlocked on the app's word. The server checks each purchase token with Google and confirms the purchase was made by this account or store.
Only then does it grant the purchase, once, through the same database functions that Cashfree payments use.
After that it consumes or acknowledges the purchase with Google. Google refunds any purchase that isn't acknowledged within 3 days.

## 1. Products to create in Play Console (Monetize → Products)

The product ids must match exactly, because the server maps them to our items.
Prices in India include GST. Check the store prices against the live `b2b_plans` and `b2b_topup_packs` before you enter them.
The credits a product gives always come from our database, never from Google.

**One-time products** (in-app; the app consumes them, so they can be bought again):

| Product id | What it is | Credits | Price (incl. GST) |
|---|---|---|---|
| `credits_1` | Starter | 1 | ₹15 |
| `credits_30` | Plus | 30 | ₹350 |
| `credits_100` | Pro | 100 | ₹700 |
| `store_topup_100` | Store top-up | 100 | ₹1,062 (₹900 + GST) |
| `store_topup_500` | Store top-up | 500 | ₹5,310 (₹4,500 + GST) |
| `store_topup_1000` | Store top-up | 1,000 | ₹10,620 (₹9,000 + GST) |
| `store_topup_1200` | Store top-up | 1,200 | ₹12,744 (₹10,800 + GST) |

**Subscriptions**: one subscription per store plan. Each has **one auto-renewing base plan with the id `monthly`** (billing period 1 month) and no free trial or other offers.

| Subscription id | Plan | Credits a month | Price a month (incl. GST) |
|---|---|---|---|
| `store_plan_starter` | Starter | 1,000 | ₹9,440 (₹8,000 + GST) |
| `store_plan_pro` | Pro | 2,000 | ₹16,520 (₹14,000 + GST) |
| `store_plan_business` | Business | 3,000 | ₹21,240 (₹18,000 + GST) |
| `store_plan_scale` | Scale | 5,000 | ₹29,500 (₹25,000 + GST) |

Google Play has a maximum price for each country. If Play Console refuses a store plan's price, that plan can't be sold through Google Play.
It still sells on the web, and the app shows "Not available yet" for it.

Activate every product. The app hides prices it can't load from Google Play.

## 2. Let the server talk to Google Play

1. In Google Cloud (the project linked to Play Console), enable the **Google Play Android Developer API**.
2. Create a service account and a JSON key for it.
3. In Play Console → **Users and permissions**, invite the service account's email and give it, for this app: **View financial data**, and **Manage orders and subscriptions**.
4. On the server, in `backend/.env`, set `GOOGLE_PLAY_SERVICE_ACCOUNT` to the key. It can be the JSON itself, the JSON in base64, or a path to the file. The other settings are in `.env.example`.
5. Apply `database/migrations/google-play-billing.sql` on RDS, then `database/rds/after-migrations.sql`.

Until steps 4 and 5 are done, the Android app says buying isn't available. That is deliberate, because the app must not take money it can't verify.

## 3. Real-time developer notifications

These cover renewals, cancellations, refunds, and payments that complete later.

1. In Google Cloud Pub/Sub, create a topic (e.g. `play-billing`). Give `google-play-developer-notifications@system.gserviceaccount.com` the **Pub/Sub Publisher** role on it.
2. Create a **push** subscription on the topic to `https://api.atelierbyquasar.in/api/payments/google/rtdn?token=<GOOGLE_PLAY_RTDN_TOKEN>`. Use a long random token, set the same value on the server, and restart the API.
3. Play Console → **Monetize → Monetization setup** → Real-time developer notifications: enter the topic's full name. Choose **subscriptions, voided purchases and all one-time products**, then press **Send test notification**.
   The API log should show `play rtdn: test notification received`.

The 30-minute job (`npm run job:reconcile`) also re-checks plans that should have renewed and purchases that are still pending, in case a notification is missed.

## 4. User choice billing (Cashfree for users in India)

1. Play Console → **Settings → Alternative billing**: enroll the app in the user choice billing program for India, and accept the terms.
   Add the Cashfree payment method logos. A subscription management link is required: use `https://atelierbyquasar.in/store/plan`.
2. After Google approves it, set `GOOGLE_PLAY_USER_CHOICE=on` on the server. No new app build is needed, because the app reads the setting each time.
3. What happens next:
   - When a user in India chooses Cashfree, the app asks for their mobile number and state, then opens Cashfree as before.
   - Once Cashfree confirms the payment, the server reports it to Google with Google's token.
   - The 30-minute job retries anything not yet reported. Google requires a report **within 24 hours**.
   - The automatic renewals of a store plan bought this way are reported as renewals of the first payment.
4. Watch for `alternative billing: reporting … FAILED (refused — fix by hand within 24 hours)` in the API log. Also check the `external_transactions` table: rows with `status = 'failed'` need a person.
5. **Refunds of these Cashfree payments must also be reported to Google**: externaltransactions `:refund`, with the order id as the transaction id. This isn't automated yet, so after refunding in Cashfree, report the refund by hand (or ask for a script).
6. Shopper prices are treated as including 18% GST when the report is split into pre-tax and tax (`B2C_GST_INCLUDED_RATE` in `backend/lib/pricing.mjs`). Set it to 0 if Atelier doesn't charge GST to shoppers.

## 5. Testing on internal testing

1. Play Console → **Settings → License testing**: add the testers' Google accounts. Their purchases are free and marked as tests (the payment shows "Google Play test purchase").
2. Upload the versionCode 4 `.aab` to **Internal testing** and add the same accounts as internal testers. Install the app from the opt-in link: products only load in a copy installed from Google Play.
3. Test each of these. After each one, check the result in the app and in the database (`play_purchases`, `purchases` / `b2b_payments`):
   - Shopper: buy `credits_1`. The credits are added once, and you can buy it again straight away.
   - Shopper: a slow test card ("Slow test card, approves after a few minutes"). It shows "Payment pending", then the credits arrive by themselves.
   - Store: buy a top-up. Then buy a plan: it shows as the current plan, with "Billed by Google Play".
   - Store: upgrade to a bigger plan. Then cancel it from Manage your plan, and Google Play shows it as cancelled. Restore it in Google Play, and the plan is no longer cancelled.
   - Test subscriptions renew every 5 minutes. Watch the renewals in `b2b_payments`: there should be one row per renewal.
   - With user choice billing on: choose Cashfree on the choice screen, pay a small credit pack, and check that `external_transactions.status` becomes `reported`.

## 6. R8 and the deobfuscation file

R8 is on for release builds: in `frontend/app.json`, `expo-build-properties` has `enableMinifyInReleaseBuilds`, `enableShrinkResourcesInReleaseBuilds` and the keep rules in `extraProguardRules`.

- The keep rules cover the Expo modules used for sign-in and storage, and the React Native libraries that are reached from JS.
- The Gemini calls run on our server, not in the app, so the app has nothing of Gemini for R8 to remove.
- `npm run android:release -w frontend` keeps each build's `mapping.txt` in `~/.atelier/mappings/<version>-<versionCode>/`.
- The `.aab` already contains the mapping file, and Play Console reads it from there. If App bundle explorer → Downloads still says that no deobfuscation file is present, upload the kept `mapping.txt` there by hand.
