import { getUserFromRequest, membershipEnabled } from './membership.mjs'
import { getClientContext, findDevice, deviceKeyFromRequest } from './clients.mjs'
import { findOwnerSession } from './ownerAuth.mjs'
import { payTokenOf, payerFromToken } from './payLink.mjs'

// =============================================================================
// Who is calling, worked out at most once per request (routes, gates and the
// usage log all ask). Never throws:
//   user         — the signed-in account (lib/auth.mjs), or null (no token / bad token / no DB)
//   tokenInvalid — a Bearer token was sent but didn't verify (with a DB configured)
//   store        — the B2B store this user signs in for (getClientContext), or null
//   storeError   — the store lookup failed (callers choose fail-open or 503)
//   device       — this iPad's b2b_devices row (X-Atelier-Device), stores only
// =============================================================================

const cache = new WeakMap()

/** @returns {Promise<{ user: object|null, tokenInvalid: boolean, store: object|null, storeError: Error|null, device: object|null }>} */
export function callerOf(req) {
  if (!cache.has(req)) cache.set(req, resolve(req))
  return cache.get(req)
}

async function resolve(req) {
  const hasToken = /^Bearer\s+/i.test(req.headers?.authorization || '')
  const user = hasToken ? await getUserFromRequest(req) : null
  let store = null
  let storeError = null
  if (user) {
    try {
      store = await getClientContext(user.id)
    } catch (err) {
      storeError = err
    }
  }
  let device = null
  if (store) {
    try {
      device = await findDevice(store.clientId, deviceKeyFromRequest(req))
    } catch {
      device = null
    }
  }
  return { user, tokenInvalid: hasToken && !user && membershipEnabled(), store, storeError, device }
}

// =============================================================================
// Who is paying, for the payment routes only: the signed-in caller, or someone
// the Android app sent to the website with a payment token (lib/payLink.mjs).
// fromApp is true for the second. Never throws. callerOf() refuses these tokens,
// so they open nothing but the routes that ask here.
// =============================================================================

const payerCache = new WeakMap()

/** @returns {Promise<{ user: object|null, store: object|null, storeError: Error|null, fromApp: boolean }>} */
export function payerOf(req) {
  if (!payerCache.has(req)) payerCache.set(req, resolvePayer(req))
  return payerCache.get(req)
}

async function resolvePayer(req) {
  const token = payTokenOf(req)
  if (!token) return { ...(await callerOf(req)), fromApp: false }
  let user = null
  let store = null
  let storeError = null
  try {
    user = await payerFromToken(token)
  } catch (err) {
    console.warn('[Atelier] payment token check failed:', err?.message)
  }
  if (user) {
    try {
      store = await getClientContext(user.id)
    } catch (err) {
      storeError = err
    }
  }
  return { user, store, storeError, fromApp: true }
}

// =============================================================================
// Owner portal callers (lib/ownerAuth.mjs). A verified Cognito token is an
// owner's only when its sign-in (the token's origin_jti) was started by the
// owner login and is still live. Never throws:
//   ctx    — { user, owner, company, session } or null
//   reason — null | 'signed_out' | 'not_owner' | 'error'
// =============================================================================

const ownerCache = new WeakMap()

/** @returns {Promise<{ ctx: object|null, reason: string|null, error?: Error }>} */
export function ownerOf(req) {
  if (!ownerCache.has(req)) ownerCache.set(req, resolveOwner(req))
  return ownerCache.get(req)
}

async function resolveOwner(req) {
  const { user } = await callerOf(req) // verifies the token's signature first
  if (!user) return { ctx: null, reason: 'signed_out' }
  try {
    const found = await findOwnerSession(user.id, user.session_id)
    return found ? { ctx: { user, ...found }, reason: null } : { ctx: null, reason: 'not_owner' }
  } catch (error) {
    return { ctx: null, reason: 'error', error }
  }
}
