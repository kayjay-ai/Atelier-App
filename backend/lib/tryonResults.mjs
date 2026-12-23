// =============================================================================
// Try-on answers held for a dropped connection.
//
// A try-on takes 10–25 s, and a phone can lose its connection in that time.
// The credit is spent once generation starts, so the answer must not be lost
// with the connection: the app names each try-on with a requestId, the route
// keeps the answer here under (caller, requestId), and the app asks for it
// again with GET /api/tryon/result/:requestId. A second POST with the same id
// gets the same answer, never a second charge.
//
// Memory only, for a short time: the API is one Node process (pm2, fork mode),
// and the app saves the image itself once it has it. Held answers are capped
// in total size so a burst of try-ons can't push the process to its memory limit.
// =============================================================================

export const HOLD_MS = 10 * 60 * 1000
const MAX_BYTES = 64 * 1024 * 1024
// A try-on still running after this is treated as lost (its own timeouts end far sooner).
const RUNNING_MS = 15 * 60 * 1000

const held = new Map() // key → { done, status, body, bytes, at, promise }
let heldBytes = 0

/** A requestId the app may send: a UUID-like token. Anything else is ignored. */
export function validRequestId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(id)
}

const keyOf = (callerKey, requestId) => `${callerKey}|${requestId}`

function drop(key) {
  const e = held.get(key)
  if (!e) return
  heldBytes -= e.bytes
  held.delete(key)
}

function sweep(now = Date.now()) {
  for (const [key, e] of held) {
    if (now - e.at > (e.done ? HOLD_MS : RUNNING_MS)) drop(key)
  }
  // Oldest first (a Map keeps insertion order) until the answers fit.
  for (const [key, e] of held) {
    if (heldBytes <= MAX_BYTES) break
    if (e.done) drop(key)
  }
}

/**
 * The held try-on for this caller and id: { done: false, promise } while it
 * runs, { done: true, status, body } once answered, or null.
 */
export function heldTryOn(callerKey, requestId) {
  if (!validRequestId(requestId)) return null
  sweep()
  return held.get(keyOf(callerKey, requestId)) ?? null
}

/**
 * Marks a try-on as started. Returns finish(status, body), which stores the
 * answer and wakes anyone waiting on it. Without a valid id it does nothing.
 */
export function startHeldTryOn(callerKey, requestId) {
  if (!validRequestId(requestId)) return () => {}
  const key = keyOf(callerKey, requestId)
  let resolve
  const promise = new Promise((r) => { resolve = r })
  held.set(key, { done: false, bytes: 0, at: Date.now(), promise })
  let finished = false
  return (status, body) => {
    if (finished) return // the first answer is the one the caller was given
    finished = true
    const bytes = JSON.stringify(body ?? null).length
    if (held.get(key)?.promise === promise) {
      held.set(key, { done: true, status, body, bytes, at: Date.now(), promise })
      heldBytes += bytes
    }
    resolve({ status, body })
    sweep()
  }
}

/** For tests. */
export function clearHeldTryOns() {
  held.clear()
  heldBytes = 0
}
