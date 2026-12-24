# Google Play: what to enter in the Play Console

The answers for the Play Console forms, worked out from what the app does (December 2026).
If the app changes what it collects, change the Data safety answers too.

Package name: `com.quasar.ateliermobile` · Organisation developer account · Build: `npm run android:release -w frontend -- aab`
(raise `android.versionCode` in `frontend/app.json` before every upload after the first).

## Store listing

| Field | Value |
|---|---|
| App name | Atelier |
| Short description (80 chars) | Try clothes on with AI, find your size and see what suits you before you buy. |
| App icon | `icon-512.png` (512 × 512) |
| Feature graphic | `feature-graphic.png` (1024 × 500) |
| Phone screenshots | 2–8 portrait screenshots from a phone: Try-on, a try-on result, Find my size, Style report, History |
| Tablet screenshots | 7" and 10" landscape: the store app's try-on screen and a customer folder |
| Category | Shopping (or Lifestyle) |
| Contact email | hello@quasarinnovates.com |
| Privacy policy | https://atelierbyquasar.in/privacy |

Full description (draft, check before pasting):

> Atelier shows you how clothes look on you before you buy them. Add a full-length photo, then add a garment from a photo, a screenshot or a shop's link, and Atelier's AI draws you wearing it.
>
> • AI try-on: see the piece on you, saved to your History.
> • Find my size: your size for that garment, from your measurements and the product's size chart.
> • Should I buy it?: a straight answer on fit and style, with what to wear it with.
> • Style report: your colour season, the palettes that suit you and the shapes to look for. Free.
>
> New accounts get free try-ons. Credit packs are one-time purchases; nothing renews automatically. Your photos stay private: we never sell them or use them to train AI models, and you can delete them or your account at any time in the app.
>
> For stores: Atelier also runs on the shop floor. Staff take a customer's photo, try garments on them and send the result on WhatsApp.

## App access (reviewers need to sign in)

Every feature is behind a sign-in, so choose **All or some functionality is restricted** and give two accounts:

1. **Shopper**: an email + password for a personal account with credits on it, consent given, date of birth over 18.
2. **Store**: the email + password of a store login on a test store with an active plan and credits.

Instructions for the reviewer: “Sign in with the details below. No code is needed. On the Try-On tab, add a garment photo and tap Try it on.”
Create both accounts on the live system (Cognito, after the AWS switch). Turn off email codes for them only if sign-in asks for one.

## Data safety

Data is encrypted in transit: **Yes**. Users can ask for their data to be deleted: **Yes**, in the app (Profile → Delete account) and at
https://atelierbyquasar.in/delete-account.

Collected (none of it is “shared”: Google Gemini, Cashfree, Resend and the hosting companies process it for us as service providers,
which Play does not count as sharing). Every answer here must match the privacy policy (https://atelierbyquasar.in/privacy, the
Dec 23, 2026 version), which names the same providers.

**AI providers:** photos, garment images and measurements are sent to **Google Gemini** only. Atelier does not use Anthropic or any
other AI provider (no code calls one, and the privacy policy doesn't name one), so don't declare one. If that ever changes, the
privacy policy and the consent screens must name it first.

**Sign in with Google** (shoppers): Google gives us the person's name and email address. Those are the Name and Email address rows below;
nothing else is taken from the Google account.

| Play data type | What it is in Atelier | Required? | Purposes |
|---|---|---|---|
| Personal info → Name | Profile name; store customers' names | Optional | App functionality, Account management |
| Personal info → Email address | Sign-in | Required | App functionality, Account management, Developer communications |
| Personal info → Phone number | Mobile number for Cashfree checkout; store customers' numbers for WhatsApp | Optional | App functionality (payments) |
| Personal info → User IDs | Account id | Required | App functionality, Account management |
| Personal info → Other info | Date of birth (18+ check); body measurements (height, weight, chest, waist, hip), usual size, fit preferences | Required (date of birth), optional (the rest) | App functionality |
| Financial info → Purchase history | Credit packs and store plans bought | Optional | App functionality, Account management |
| Photos and videos → Photos | The user's photo, garment photos, try-on results; store customers' photos | Optional | App functionality |
| App activity → App interactions | Feature use and events (usage_events, app_events) | Required | Analytics, App functionality, Fraud prevention / security |
| App activity → Other user-generated content | Reports of AI results (“Report this result”); support tickets (“Raise a ticket”: topic, subject, message, with the app version and OS; support_tickets) | Optional | App functionality, Fraud prevention / security, Developer communications |
| Device or other IDs | Android ID, store tablets only (lib/device.ts) | Required for store tablets | App functionality, Fraud prevention / security |

Not collected: location, contacts, messages, audio, files and docs, calendar, health and fitness, web browsing, crash logs, diagnostics.
Photos are processed ephemerally by Gemini for each AI feature but **stored** by us, so answer “not processed ephemerally”.
Body measurements are clothing sizes, not health or fitness data, so they go under Personal info → Other info, not Health and fitness.

## Other declarations

- **Content rating** (IARC questionnaire): no violence, sexual content, gambling, drugs or bad language. User-generated content: users
  upload their own photos but can't share them with other users in the app. Say yes to “the app has AI-generated content” where asked.
- **Target audience**: 18 and over (the app refuses AI features to under-18s, `lib/consent.mjs`). Not designed for children.
- **Ads**: none.
- **AI-generated content**: the app makes AI images (try-ons) and text. Users can report a result without leaving the app
  (“Report this result” under every AI answer → `POST /api/ai/report`, saved in app_events and emailed to `CONTENT_REPORTS_EMAIL`).
  The server refuses underwear, swimwear and see-through garments on every try-on, whichever app calls it: by name
  (`lib/garmentSafety.mjs`), by looking at the garment and the person's photo (the plan pass in `lib/tryon.mjs`), and it
  never returns a result that shows the person undressed (the QA pass). The app also asks `/api/safety/check` first.
  The consent screens (shopper, and store staff for a walk-in customer) say photos are sent to Google Gemini.
- **Financial features**: none (it takes payments but isn't a financial service).
- **Government app / news / health**: no.
- **Photo and video permissions**: the app picks photos with Android's system photo picker, which needs no permission. The build
  declares no READ_MEDIA_IMAGES, READ_MEDIA_VIDEO or READ_EXTERNAL_STORAGE, and the app never asks for photo or media access on
  Android (`lib/imageInput.ts`, `plugins/withPhotoPermissions.js`). CAMERA is for taking the user's or a customer's photo;
  WRITE_EXTERNAL_STORAGE is declared only up to Android 9, where the camera library needs it. So the Play Console's photo and video
  permissions declaration doesn't apply.
- **Account deletion**: in the app (Profile → Delete account, also on atelierbyquasar.in) and at
  https://atelierbyquasar.in/delete-account, which works without signing in. Deleting removes the sign-in, profile, photos,
  try-on previews, measurements, style report, history, credits, consent records and support tickets; payment records are
  kept unlinked from the person for eight years (the privacy policy says so).

## Before you press “Send for review”

- [ ] API with `POST /api/ai/report` and the try-on safety checks (`lib/garmentSafety.mjs`) deployed, and
      `CONTENT_REPORTS_EMAIL` set in the server's backend.env
- [ ] Store listing screenshots show ordinary clothing only (no swimwear or underwear) and people who agreed to be shown
- [ ] Web app deployed, so https://atelierbyquasar.in/delete-account opens
- [ ] Cashfree production keys on the server (otherwise every purchase says payments aren't configured)
- [ ] The two reviewer accounts work in a release build
- [ ] The upload is `versionCode` 5 or higher (from 5, everything is paid on the website; 4 sold through Google Play Billing)
- [ ] API and web app deployed first: the app's buy buttons open https://atelierbyquasar.in/checkout
- [ ] The team has accepted the Google Play policy risk of paying on the website: see [billing.md](billing.md)
- [ ] The privacy policy names the providers the app uses on the day of review (Amazon Web Services since the Dec 22, 2026 version)
