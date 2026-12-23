import crypto from 'crypto'
import fs from 'fs'

// =============================================================================
// Google Play Developer API (androidpublisher v3), server to server, no SDK.
// Only lib/playBilling.mjs and lib/alternativeBilling.mjs use it.
//
// Signs in as a Google Cloud service account (OAuth 2.0 JWT bearer, RS256) that
// Play Console has given "View financial data" and "Manage orders and
// subscriptions" (Play Console → Users and permissions).
//
// Env:
//   GOOGLE_PLAY_SERVICE_ACCOUNT  the service account's JSON key: the JSON itself,
//                                the JSON in base64, or a path to the .json file
//   GOOGLE_PLAY_PACKAGE_NAME     defaults to com.quasar.ateliermobile
// =============================================================================

const SCOPE = 'https://www.googleapis.com/auth/androidpublisher'
const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3'
const DEFAULT_PACKAGE = 'com.quasar.ateliermobile'

export class GooglePlayError extends Error {
  constructor(status, message, body) {
    super(message)
    this.status = status
    this.body = body
  }
}

export const packageName = () => (process.env.GOOGLE_PLAY_PACKAGE_NAME || '').trim() || DEFAULT_PACKAGE

let keyCache = { raw: null, key: null }

/** The service account key ({ client_email, private_key, token_uri }), or null when not set. */
export function serviceAccount() {
  const raw = (process.env.GOOGLE_PLAY_SERVICE_ACCOUNT || '').trim()
  if (!raw) return null
  if (keyCache.raw === raw) return keyCache.key
  let text = raw
  if (!raw.startsWith('{')) {
    if (/\.json$/i.test(raw) && fs.existsSync(raw)) text = fs.readFileSync(raw, 'utf8')
    else text = Buffer.from(raw, 'base64').toString('utf8')
  }
  let key = null
  try {
    const j = JSON.parse(text)
    if (j?.client_email && j?.private_key) key = j
  } catch { /* not JSON */ }
  if (!key) console.warn('[Atelier] GOOGLE_PLAY_SERVICE_ACCOUNT is set but is not a service account JSON key.')
  keyCache = { raw, key }
  return key
}

/** True when the server can verify Google Play purchases. */
export function googlePlayConfigured() {
  return !!serviceAccount()
}

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

let tokenCache = { email: null, token: null, expiresAt: 0 }

async function accessToken() {
  const key = serviceAccount()
  if (!key) throw new GooglePlayError(503, 'Google Play billing is not configured on the server.')
  if (tokenCache.email === key.client_email && tokenCache.token && tokenCache.expiresAt - 60_000 > Date.now()) {
    return tokenCache.token
  }
  const aud = key.token_uri || 'https://oauth2.googleapis.com/token'
  const now = Math.floor(Date.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = b64url(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud, iat: now, exp: now + 3600 }))
  const signature = b64url(crypto.sign('RSA-SHA256', Buffer.from(`${head}.${claims}`), key.private_key))
  const res = await fetch(aud, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${head}.${claims}.${signature}`,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.access_token) {
    throw new GooglePlayError(502, `Google sign-in for the Play API failed (${res.status}).`, body)
  }
  tokenCache = { email: key.client_email, token: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000 }
  return body.access_token
}

async function call(method, path, body) {
  const token = await accessToken()
  const res = await fetch(`${API}/applications/${encodeURIComponent(packageName())}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : {} } catch { json = { raw: text.slice(0, 500) } }
  if (!res.ok) {
    const msg = json?.error?.message || `Google Play API ${method} ${path.split('/tokens/')[0]} failed (${res.status})`
    throw new GooglePlayError(res.status, msg, json)
  }
  return json
}

const enc = encodeURIComponent

// ── One-time products (consumables) ──────────────────────────────────────────
// ProductPurchase: purchaseState 0 purchased, 1 cancelled, 2 pending;
// consumptionState 0 not yet consumed, 1 consumed; acknowledgementState 0 / 1;
// purchaseType absent for a real purchase, 0 for a licence tester's test purchase.

/** purchases.products.get */
export const getProductPurchase = (productId, token) =>
  call('GET', `/purchases/products/${enc(productId)}/tokens/${enc(token)}`)

/** purchases.products.consume: the product can be bought again. */
export const consumeProductPurchase = (productId, token) =>
  call('POST', `/purchases/products/${enc(productId)}/tokens/${enc(token)}:consume`)

/** purchases.products.acknowledge (consume also acknowledges). */
export const acknowledgeProductPurchase = (productId, token) =>
  call('POST', `/purchases/products/${enc(productId)}/tokens/${enc(token)}:acknowledge`, {})

// ── Subscriptions ────────────────────────────────────────────────────────────

/** purchases.subscriptionsv2.get: SubscriptionPurchaseV2. */
export const getSubscriptionPurchase = (token) =>
  call('GET', `/purchases/subscriptionsv2/tokens/${enc(token)}`)

/** purchases.subscriptions.acknowledge (unacknowledged subscriptions are refunded after 3 days). */
export const acknowledgeSubscription = (subscriptionId, token) =>
  call('POST', `/purchases/subscriptions/${enc(subscriptionId)}/tokens/${enc(token)}:acknowledge`, {})

/** purchases.subscriptions.cancel: stops renewal; the paid period still runs to its end. */
export const cancelSubscription = (subscriptionId, token) =>
  call('POST', `/purchases/subscriptions/${enc(subscriptionId)}/tokens/${enc(token)}:cancel`)

// ── Alternative billing (user choice) reporting ──────────────────────────────

/** externaltransactions.createexternaltransaction */
export const createExternalTransaction = (externalTransactionId, body) =>
  call('POST', `/externalTransactions?externalTransactionId=${enc(externalTransactionId)}`, body)

/** externaltransactions.getexternaltransaction */
export const getExternalTransaction = (externalTransactionId) =>
  call('GET', `/externalTransactions/${enc(externalTransactionId)}`)

/** externaltransactions.refundexternaltransaction */
export const refundExternalTransaction = (externalTransactionId, body) =>
  call('POST', `/externalTransactions/${enc(externalTransactionId)}:refund`, body)
