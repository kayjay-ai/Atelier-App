# Atelier

Virtual try-on and styling for shoppers (B2C) and in-store iPads (B2B).

| Folder | What it is | Deploys to |
|---|---|---|
| [`frontend/`](frontend/) | Expo app (expo-router) for iOS, Android and web | web: Cloudflare · native: EAS |
| [`backend/`](backend/) | Express API: sign-in, data, photos, Gemini AI, credits, Cashfree payments, embed SSO, daily job | DigitalOcean Droplet (data on AWS) |
| [`database/`](database/) | SQL migrations and the schema snapshot; `database/rds/` sets up RDS | psql or a node script, as postgres |
| [`docs/design/`](docs/design/) | Design mockups the app's theme follows | not deployed |

The repo is one npm workspace: a single `npm install` at the root installs both apps, and
there is one lockfile (`package-lock.json`).

## First-time setup

Needs Node 22 or later.

```bash
npm install
cp frontend/.env.example frontend/.env    # public app settings (EXPO_PUBLIC_*)
cp backend/.env.example backend/.env      # server secrets (database, Cognito, S3, Gemini, Cashfree)
```

Fill in both `.env` files. Every backend key is optional: missing keys switch features off
instead of crashing (no database means no sign-in or credit gating, no Gemini means demo images).

**Why two `.env` files:** everything in `frontend/.env` is built into the public app bundle,
so it may only hold `EXPO_PUBLIC_*` values. Secrets live only in `backend/.env`, on the server.

## Daily workflow

| Command (run from the repo root) | Does |
|---|---|
| `npm run dev` | Starts the API (http://localhost:8787, restarts on change) and Expo together |
| `npm run dev:api` | API only |
| `npm run dev:app` | Expo only (interactive: press `w` for web, `i`/`a` for simulators) |
| `npm test` | Backend tests, then the app's unit tests (no database, Gemini or Cashfree needed) |
| `npm run typecheck` | TypeScript check of the app |
| `npm run build:web` | Static web build into `frontend/dist/` |
| `npm start` | Runs the API the way production does |
| `npm run job:daily` | Daily maintenance job (expire folders, suspend lapsed plans, credit emails) |
| `npm run email:test -w backend -- you@example.com` | Sends one test email with the current email settings and says which sender delivered it |

CI (`.github/workflows/ci.yml`) runs `npm test`, `npm run typecheck`, `npm run build:web` and a
critical-only `npm audit` on every push to `main` and every pull request.

On a physical device, set `EXPO_PUBLIC_API_URL=http://<your-LAN-IP>:8787` in `frontend/.env`.
API check: `GET /api/health` returns `{ "ok": true }`.

To add a package, name the workspace: `npm install <pkg> -w backend`, or
`npx expo install <pkg>` from inside `frontend/` (it picks the version matching the Expo SDK).

## Database

The data is in Postgres on AWS RDS; accounts are in Amazon Cognito; photos are in three
private S3 buckets. There is no migration runner: run a file from `database/migrations/`
against RDS as `postgres` (psql, or a node script with `pg`: the RDS console has no query
editor for RDS for PostgreSQL), after a manual RDS snapshot and Vedant's OK. A fresh database first needs
`database/rds/rds-compat.sql` and `database/rds/app-login.sql` (instructions inside). Every migration is idempotent (safe to
re-run), and the backend keeps working when a newer migration hasn't been applied yet. New
migrations must keep both properties.

## How the pieces talk

- The app talks only to the API at `EXPO_PUBLIC_API_URL`: data through `frontend/lib/api.ts`,
  sign-in through `frontend/lib/auth.ts` (`/api/auth/*`). It never reaches the database or S3.
- The API reaches Postgres only through `backend/lib/db.mjs` (`lib/pg.mjs` is a small query
  builder over `pg`: `from().select().eq()`, `rpc()`), Cognito through `lib/auth.mjs`, and S3 through
  `lib/objectStore.mjs`. Photos go out as the API's own signed links (`/f/<token>`).
  It is the only writer of credits, payments and membership.
- Payments: the API creates Cashfree orders and verifies them server-to-server; the app never
  decides an amount. Cashfree calls `<API_PUBLIC_URL>/api/payments/webhook`.
- The product catalog lives in `backend/data/products.json`.

### Backend layout

| Path | What it holds |
|---|---|
| `backend/index.mjs` | Starts the server |
| `backend/app.mjs` | Shared middleware (CORS, webhook raw body, logging, usage log), mounts the routes |
| `backend/routes/` | One file per area: `account`, `payments`, `embed`, `b2b`, `ai`, `admin` |
| `backend/lib/identity.mjs` | Who is calling (user, store, iPad), worked out once per request |
| `backend/lib/features.mjs` | Every AI feature and its toggles and costs |
| `backend/lib/ai.mjs` | Gemini calls and marked stand-in answers |
| `backend/lib/spend.mjs` | Charging and refunding credits on every ledger |
| `backend/lib/payments.mjs` | Cashfree payments for credit packs and store billing, one webhook |
| `backend/test/` | `node:test` suites (`npm test`) |

Business terms (store, plan credits, top-up credits, stand-in, ...) are defined in [`GLOSSARY.md`](GLOSSARY.md).

## Production

**API (`backend/`)**: runs on the DigitalOcean Droplet (Ubuntu) behind Caddy, using RDS, Cognito and S3 in AWS Mumbai; setup, deploy and
rollback are in [`deploy/droplet/README.md`](deploy/droplet/README.md) (`bash deploy/droplet/deploy.sh`).
- Install `npm ci -w backend --omit=dev`, start `npm start` (listens on `0.0.0.0:$PORT`). Node 22.
- Set the variables from `backend/.env.example` on the host, in particular `DATABASE_URL`,
  `DATABASE_CA_FILE`, `COGNITO_*`, `S3_BUCKET_*`, `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`, `OWNER_TOKEN_SECRET`, `CORS_ALLOWED_ORIGINS` (the web app's origin), `API_PUBLIC_URL`
  and `APP_PUBLIC_URL`.
- Register `<API_PUBLIC_URL>/api/payments/webhook` in the Cashfree dashboard.
- Health check: `/health` or `/api/health`.
- Once a day, run `npm run job:daily`, or call `POST /api/jobs/daily` with the `X-Job-Secret` header.

**Web app (`frontend/`)**
- Build `npm ci && npm run build:web`, then serve `frontend/dist/` as static files.
- The `EXPO_PUBLIC_*` values are baked in at build time from `frontend/.env.production`
  (committed; public values only). A variable set in the build environment (e.g. Cloudflare
  → Settings → Build → Variables) overrides it. Node 22 is pinned by `.node-version`.
- Cloudflare: Worker `atelier-web`, builds `main` with `npm run build:web`, deploys with
  `npx wrangler deploy` (`wrangler.jsonc`); live at https://atelierbyquasar.in (custom domain on the
  Worker; www redirects to it; also still at https://atelier-web.team-quasarinnovates.workers.dev).
- Email is sent through Resend from `hello@atelierbyquasar.in` (domain verified; its DNS is on Cloudflare).

**iOS / Android:** EAS Build from `frontend/` (`eas build --profile <name>`); profiles and
their env are in `frontend/eas.json`.

**Android release, built locally (no EAS):** `npm run android:release -w frontend` (`-- aab` or
`-- apk` for just one) regenerates `frontend/android/` and builds a signed Play bundle
(`app-release.aab`) and an installable `app-release.apk`, using `frontend/.env.production`
(the live API) and HTTPS only.
- Needs JDK 17 (`JAVA_HOME`), the Android SDK (`ANDROID_HOME`) and the upload key: its
  `ATELIER_UPLOAD_*` properties go in `~/.gradle/gradle.properties`, never in the repo
  (`frontend/plugins/withAndroidReleaseSigning.js`). Keep the keystore and its password backed up.
- Raise `android.versionCode` in `frontend/app.json` before each Play upload (and `version` for a
  release users see).
- In Play Console, keep Play App Signing on: the key here is only the upload key, so Google can
  reset it if it is ever lost.
