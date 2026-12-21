import { pgClient, pgPool } from './pg.mjs'
import { storage } from './objectStore.mjs'

// =============================================================================
// The server's one database connection: Postgres on AWS RDS (lib/pg.mjs), with
// photo storage on S3 (lib/objectStore.mjs) as `.storage`. The API is the only
// door to the database: the app never reaches it directly.
//
// Env: DATABASE_URL (+ DATABASE_CA_FILE), the S3_BUCKET_* names. Returns null when
// DATABASE_URL is unset; callers then degrade (local dev, tests).
//
//   serviceDb().from('t')…  serviceDb().rpc('fn', args)  serviceDb().storage.from('bucket')…
//   serviceDb().asUser(userId) — the same, with auth.uid() = userId inside SQL functions
// =============================================================================

let client = null
let clientPool = null

/** The shared client, or null when the database isn't configured. */
export function serviceDb() {
  const pool = pgPool()
  if (!pool) return null
  if (!client || clientPool !== pool) {
    client = withStorage(pgClient(pool))
    clientPool = pool
  }
  return client
}

function withStorage(c) {
  const asUser = c.asUser
  return Object.assign(c, { storage, asUser: (id) => withStorage(asUser(id)) })
}

/** True when a Postgres error means a migration hasn't been applied (missing column / table / function). */
export function isMissingSchema(err) {
  return !!err && (/^(42703|42P01|42883|PGRST20[0-5])$/.test(String(err.code ?? '')) ||
    /does not exist|schema cache|could not find the (table|function|column)/i.test(String(err.message ?? '')))
}
