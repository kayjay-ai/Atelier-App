import { getUserFromPayToken, seal } from './auth.mjs'

// =============================================================================
// Buying on the website from the Android app. The app sells nothing itself: its
// "Buy credits" button asks for a link (POST /api/pay/link) and opens it in the
// browser. The link is the web app's /checkout page with a payment token after
// the # (never sent to a server or logged), so the shopper or store pays for
// the account they use in the app without signing in again.
//
// The token is not a sign-in. Only the payment routes accept it (payerOf in
// lib/identity.mjs): see what can be bought, start an order, check an order, set
// up automatic renewal. Everywhere else it is an invalid token. It runs out after
// an hour, which leaves time for a bank's own approval pages.
//
// Env: APP_WEB_CHECKOUT=off hides the button in the app and refuses new links,
// without a new app build (e.g. if a Google Play review objects).
// =============================================================================

export const PAY_TOKEN_PREFIX = 'atelier-pay.'
export const PAY_TOKEN_MS = 60 * 60_000
/** The web app's page for paying from the app (frontend/app/checkout.tsx). */
export const CHECKOUT_PATH = '/checkout'

function webBase() {
  const base = (process.env.APP_PUBLIC_URL || '').trim().replace(/\/+$/, '')
  if (base) return base
  return process.env.NODE_ENV === 'production' ? null : 'http://localhost:8081'
}

/** True when the Android app may send people to the website to pay. */
export function webCheckoutOn() {
  return !/^(0|false|off|no)$/i.test(String(process.env.APP_WEB_CHECKOUT || '').trim()) && !!webBase()
}

export function payTokenFor(userId, now = Date.now()) {
  return PAY_TOKEN_PREFIX + seal({ use: 'pay', uid: userId, exp: now + PAY_TOKEN_MS })
}

/** @returns {{ url: string, expiresAt: string }} */
export function payLinkFor(userId, now = Date.now()) {
  return { url: `${webBase()}${CHECKOUT_PATH}#pay=${payTokenFor(userId, now)}`, expiresAt: new Date(now + PAY_TOKEN_MS).toISOString() }
}

/** The payment token a request carries, or null (none, or an ordinary sign-in). */
export function payTokenOf(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers?.authorization || '')
  return m && m[1].startsWith(PAY_TOKEN_PREFIX) ? m[1] : null
}

/** The account a payment token pays for, or null (changed, run out, or the account is gone or banned). */
export function payerFromToken(token) {
  return getUserFromPayToken(String(token).slice(PAY_TOKEN_PREFIX.length))
}
