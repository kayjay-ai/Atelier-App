import { serviceDb, isMissingSchema } from './db.mjs'

// =============================================================================
// The prompt wording the admin portal publishes (database/migrations/
// prompts-admin.sql, table prompt_versions). One published row per feature is
// "current"; its `wording` replaces the default wording in lib/prompts.mjs and
// the locked parts are added in code as always. Drafts are never read.
//
// No row, no database, the table missing, a slow or failed query: null, so the
// caller uses the wording in the code. Read once a minute at most, for all
// features in one query.
// =============================================================================

export const PROMPT_FEATURES = ['style', 'size_catalog', 'size_photo', 'tryon']
export const WORDING_MIN = 20
export const WORDING_MAX = 20000
const CACHE_MS = 60_000
const QUERY_TIMEOUT_MS = 2_000

let cache = { at: 0, rows: null }
let loading = null

/** The published wording for one feature, or null to use the code's own. */
export async function currentWording(feature) {
  if (!PROMPT_FEATURES.includes(feature)) throw new Error(`Unknown prompt feature: ${feature}`)
  const rows = await loadCurrent()
  return rows[feature] ?? null
}

/** A wording the prompts can use: a trimmed string of the allowed length, or null. */
export function cleanWording(w) {
  const s = typeof w === 'string' ? w.replace(/\r\n?/g, '\n').trim() : ''
  return s.length >= WORDING_MIN && s.length <= WORDING_MAX ? s : null
}

/** Forget the cached rows (tests; a publish could call it too). */
export function resetWordingCache() {
  cache = { at: 0, rows: null }
  loading = null
}

async function loadCurrent() {
  if (cache.rows && Date.now() - cache.at < CACHE_MS) return cache.rows
  loading ??= fetchCurrent().finally(() => { loading = null })
  return loading
}

async function fetchCurrent(db = serviceDb()) {
  if (!db) return remember({})
  try {
    const query = db.from('prompt_versions').select('feature, wording').eq('is_current', true).eq('status', 'published')
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('prompt_versions query timed out')), QUERY_TIMEOUT_MS).unref())
    const { data, error } = await Promise.race([query, timeout])
    if (error) throw error
    const rows = {}
    for (const r of data ?? []) {
      const w = cleanWording(r?.wording)
      if (w && PROMPT_FEATURES.includes(r.feature)) rows[r.feature] = w
    }
    return remember(rows)
  } catch (err) {
    if (!isMissingSchema(err)) console.warn('[Atelier] prompt wording unavailable, using the built-in prompts:', err?.message)
    // Keep the last good wording through a passing failure; none yet → the code's.
    return remember(cache.rows ?? {})
  }
}

function remember(rows) {
  cache = { at: Date.now(), rows }
  return rows
}

export const _test = { fetchCurrent }
