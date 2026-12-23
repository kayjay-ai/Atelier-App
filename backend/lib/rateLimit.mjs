// =============================================================================
// In-memory rate limits (one API process on the Droplet). A limit is a name, a
// count and a window; keys are an IP or an email. Memory stays bounded.
// =============================================================================

/**
 * The caller's IP. Behind the reverse proxy (Caddy) the right-most
 * X-Forwarded-For entry is the one the proxy added (the caller can't forge it).
 */
export function clientIp(req) {
  const fwd = String(req.headers?.['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return fwd[fwd.length - 1] || req.socket?.remoteAddress || 'unknown'
}

const buckets = new Map() // `${name}:${key}` → { hits: timestamps, windowMs, limit }
const MAX_KEYS = 50_000

/**
 * Keep memory bounded without forgetting the limits that matter. In order:
 * keys whose window has passed, then the least recently used keys that are not
 * blocked right now, and blocked keys only as a last resort. Clearing everything
 * (or evicting blindly) would let a flood of new keys unblock an attacker.
 */
function prune(now) {
  const target = MAX_KEYS * 0.9
  const live = (b) => b.hits.filter((t) => now - t < b.windowMs).length
  for (const [id, b] of buckets) {
    if (live(b) === 0) buckets.delete(id)
  }
  // Map order = least recently touched first (touched keys are re-inserted).
  for (const [id, b] of buckets) {
    if (buckets.size <= target) return
    if (live(b) < b.limit) buckets.delete(id)
  }
  for (const id of buckets.keys()) {
    if (buckets.size <= target) return
    buckets.delete(id)
  }
}

/**
 * Count one attempt. Returns false when the key already used `limit` attempts
 * inside `windowMs` (the attempt is then not counted).
 */
export function allow(name, key, limit, windowMs) {
  const id = `${name}:${String(key).toLowerCase()}`
  const now = Date.now()
  const hits = (buckets.get(id)?.hits ?? []).filter((t) => now - t < windowMs)
  buckets.delete(id) // re-inserted below, so it counts as recently used
  if (hits.length >= limit) {
    buckets.set(id, { hits, windowMs, limit })
    return false
  }
  hits.push(now)
  buckets.set(id, { hits, windowMs, limit })
  if (buckets.size > MAX_KEYS) prune(now)
  return true
}

/** True when the key already used `limit` attempts inside `windowMs`. Counts nothing. */
export function blocked(name, key, limit, windowMs) {
  const b = buckets.get(`${name}:${String(key).toLowerCase()}`)
  if (!b) return false
  const now = Date.now()
  return b.hits.filter((t) => now - t < windowMs).length >= limit
}

/** Forget a key's attempts (e.g. after a successful sign-in). */
export function reset(name, key) {
  buckets.delete(`${name}:${String(key).toLowerCase()}`)
}
