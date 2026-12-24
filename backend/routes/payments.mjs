import express from 'express'
import { cashfreeConfigured } from '../lib/cashfree.mjs'
import { pricingPayload } from '../lib/pricing.mjs'
import { getMembership } from '../lib/membership.mjs'
import { BillingError } from '../lib/b2bBilling.mjs'
import { creditPack, handleRtdn, handleWebhook, playInfo, playProductFor, rtdnTokenOk, verifyCreditPack } from '../lib/payments.mjs'
import { callerOf, payerOf } from '../lib/identity.mjs'
import { CHECKOUT_PATH, payLinkFor, webCheckoutOn } from '../lib/payLink.mjs'
import { allow } from '../lib/rateLimit.mjs'

// Orders one account may start per hour (each is a Cashfree order and a row).
const ORDERS_PER_HOUR = 20

// B2C credit packs (the B2B store's plans and top-ups are in routes/b2b.mjs).
// Rules and trust model: lib/payments.mjs.
const router = express.Router()
export default router

/**
 * POST /api/payments/webhook. Mounted by app.mjs BEFORE express.json(), with
 * express.raw(): the signature covers the exact bytes Cashfree sent.
 */
export async function webhookHandler(req, res) {
  const { status, body } = await handleWebhook({
    rawBody: req.body, // Buffer
    timestamp: req.headers['x-webhook-timestamp'],
    signature: req.headers['x-webhook-signature'],
  })
  return res.status(status).json(body)
}

// GET /api/payments/pricing — public pricing (single source of truth) for the UI.
// appCheckout: whether the phone / tablet app may open checkout itself (B2C_APP_CHECKOUT).
// webCheckout: whether the Android app may send people to the website to pay (lib/payLink.mjs).
// play: selling through Google Play in the Android app (lib/playBilling.mjs); each
// option names its Google Play product (playProductId).
router.get('/api/payments/pricing', async (_req, res) => {
  const pricing = await pricingPayload()
  return res.json({
    ...pricing,
    options: pricing.options.map((o) => ({ ...o, playProductId: playProductFor.creditPack(o.type) })),
    appCheckout: creditPack.appCheckout(),
    webCheckout: webCheckoutOn(),
    play: await playInfo(),
  })
})

// POST /api/pay/link — the Android app's "Buy credits": a link to the website's
// /checkout page that pays for this account, shopper or store (lib/payLink.mjs).
router.post('/api/pay/link', async (req, res) => {
  const { user } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in to buy credits.' })
  if (!webCheckoutOn()) return res.status(403).json({ error: 'Buying credits isn’t available right now. Please try again later.' })
  if (!allow('pay-link', user.id, 60, 3_600_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again in a while.' })
  }
  res.setHeader('Cache-Control', 'no-store')
  return res.json(payLinkFor(user.id))
})

// GET /api/pay/session — who the /checkout page is paying for, so the page can say so.
router.get('/api/pay/session', async (req, res) => {
  const { user, store, storeError } = await payerOf(req)
  if (!user) return res.status(401).json({ error: 'This payment link has expired. Go back to the Atelier app and try again.' })
  if (storeError) return res.status(503).json({ error: 'Couldn’t load your account. Please try again.' })
  res.setHeader('Cache-Control', 'no-store')
  return res.json({ kind: store ? 'store' : 'shopper', email: user.email, storeStatus: store?.status ?? null })
})

// POST /api/payments/create { type, phone, platform? } — start checkout for a credit pack.
// platform 'native' (the phone / tablet app) also returns checkoutUrl to open in an in-app browser.
router.post('/api/payments/create', async (req, res) => {
  if (!cashfreeConfigured()) return res.status(400).json({ error: 'Payments are not configured on the server.' })
  const { user, fromApp } = await payerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in to buy credits.' })
  if (!allow('pay-create', user.id, ORDERS_PER_HOUR, 3_600_000)) {
    return res.status(429).json({ error: 'Too many payment attempts — try again in a while.' })
  }
  try {
    return res.json(await creditPack.createOrder({
      user,
      type: req.body?.type,
      phone: req.body?.phone,
      platform: req.body?.platform === 'native' && !fromApp ? 'native' : 'web',
      // Sent here by the app: Cashfree comes back to /checkout, which has no sign-in.
      returnPath: fromApp ? CHECKOUT_PATH : undefined,
      // Android builds that sell through Google Play send os, and the token from
      // Google's choice screen when the shopper picked Cashfree (lib/alternativeBilling.mjs).
      os: req.body?.os === 'android' ? 'android' : null,
      externalTransactionToken: req.body?.externalTransactionToken ?? null,
      state: req.body?.state,
      appUrl: process.env.APP_PUBLIC_URL || req.headers.origin || 'http://localhost:8081',
    }))
  } catch (err) {
    if (err instanceof BillingError) return res.status(err.status).json({ error: err.message })
    console.error('[Atelier] payments/create failed:', err.message, err.body ?? '')
    return res.status(502).json({ error: 'Could not start checkout. Please try again.' })
  }
})

// GET /api/payments/status/:orderId — the app's check after checkout (backup to
// the webhook). Grants the credits if Cashfree says PAID.
router.get('/api/payments/status/:orderId', async (req, res) => {
  if (!cashfreeConfigured()) return res.status(400).json({ error: 'Payments are not configured.' })
  const { user } = await payerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in first.' })
  const { orderId } = req.params
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orderId)) return res.status(404).json({ error: 'Order not found.' })
  try {
    const r = await creditPack.verifyAndApply(orderId, { userId: user.id })
    console.log(`[Atelier] payments/status: order ${orderId} → ${r.orderStatus} (paid=${r.paid})`)
    return res.json({ orderId, orderStatus: r.orderStatus, paid: r.paid, review: r.review, membership: r.membership ?? (await getMembership(user.id)) })
  } catch (err) {
    if (err instanceof BillingError) return res.status(err.status).json({ error: err.message })
    console.error('[Atelier] payments/status failed:', err.message)
    return res.status(502).json({ error: 'Could not check payment status.' })
  }
})

// POST /api/payments/play/verify { productId, purchaseToken } — a credit pack bought
// through Google Play in the Android app. The server asks Google, adds the credits
// once, and consumes the purchase (lib/playBilling.mjs). status: granted | pending
// (Google is still waiting for the money: credits are added when it arrives) |
// review | cancelled.
router.post('/api/payments/play/verify', async (req, res) => {
  const { user } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in first.' })
  if (!allow('play-verify', user.id, 60, 3_600_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again in a while.' })
  }
  try {
    const r = await verifyCreditPack({ userId: user.id, productId: req.body?.productId, purchaseToken: req.body?.purchaseToken })
    return res.json({ ...r, membership: r.membership ?? (await getMembership(user.id)) })
  } catch (err) {
    if (err instanceof BillingError) return res.status(err.status).json({ error: err.message, code: err.code })
    console.error('[Atelier] payments/play/verify failed:', err?.message, err?.body ? JSON.stringify(err.body).slice(0, 300) : '')
    return res.status(502).json({ error: 'Could not check the purchase with Google Play. It will be added automatically once confirmed.' })
  }
})

// POST /api/payments/google/rtdn?token=… — Google Play's real-time developer
// notifications (Pub/Sub push). The token is GOOGLE_PLAY_RTDN_TOKEN; every
// message is re-checked with Google before it changes anything.
router.post('/api/payments/google/rtdn', async (req, res) => {
  if (!rtdnTokenOk(req.query?.token)) return res.status(401).json({ error: 'Unauthorized' })
  const { status, body } = await handleRtdn(req.body)
  return res.status(status).json(body)
})
