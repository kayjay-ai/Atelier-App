import crypto from 'crypto'
import { cashfreeConfigured, cashfreeMode, createOrder, getOrder, normalizePhone, verifyWebhookSignature } from './cashfree.mjs'
import { purchaseFor } from './pricing.mjs'
import { createPurchase, getMembership, getPurchaseUser, grantCredits, markPurchaseFailed } from './membership.mjs'
import { BillingError, verifyAndApplyB2BOrder, isB2BOrderId, recordPaymentMethod } from './b2bBilling.mjs'
import { onStorePaymentFailed } from './ownerNotify.mjs'
import { storePaymentFailedNotice } from './storeNotify.mjs'
import { onSubscriptionEvent } from './autopay.mjs'
import { checkAppCashfree, indiaState, onShopperOrderPaid, recordChoice, splitInclusive } from './alternativeBilling.mjs'
import { handleRtdn, playInfo, playProductFor, prepareStorePurchase, rtdnTokenOk, verifyCreditPack, verifyStorePurchase } from './playBilling.mjs'

// Google Play Billing (lib/playBilling.mjs) and Google's user choice billing
// (lib/alternativeBilling.mjs) are reached through this module too.
export { handleRtdn, playInfo, playProductFor, prepareStorePurchase, rtdnTokenOk, verifyCreditPack, verifyStorePurchase }

// =============================================================================
// Cashfree payments, for two kinds of product behind one interface:
//   creditPack   — B2C credit packs (₹15 / ₹350 / ₹700 → +1 / +30 / +100);
//                  purchases table, credits added by apply_purchase (membership.mjs)
//   storeBilling — B2B plans and top-ups; b2b_payments, applied by
//                  apply_b2b_payment (b2bBilling.mjs, which owns its own rules)
//
// Every kind: verifyAndApply(orderId, owner) asks Cashfree server-to-server,
// checks the paid amount, and applies the order at most once (both kinds flip
// created→paid atomically), so the webhook and the app's status check can both
// run. One webhook serves both kinds; the order-id prefix picks the kind.
// Credits are never granted on the client's say-so.
// =============================================================================

// Shoppers' in-app checkout (Android / iOS app) is a server switch, so it can be
// turned off without a new app build (Play / App Store billing rules). On unless
// B2C_APP_CHECKOUT says false / off / no / 0; the web app can always pay.
const appCheckoutOn = () => !/^(0|false|off|no)$/i.test(String(process.env.B2C_APP_CHECKOUT || '').trim())
const webAppBase = () => (process.env.APP_PUBLIC_URL || '').trim().replace(/\/$/, '')

/** Shopper credit packs bought through Google Play: gp_<Google order id> (lib/playBilling.mjs). */
const isPlayCreditOrder = (orderId) => typeof orderId === 'string' && orderId.startsWith('gp_')

export const creditPack = {
  name: 'creditPack',
  owns: (orderId) => typeof orderId === 'string' && !isB2BOrderId(orderId) && !isPlayCreditOrder(orderId),

  /** True when the phone / tablet app may open checkout itself (needs APP_PUBLIC_URL). */
  appCheckout: () => appCheckoutOn() && !!webAppBase(),

  /**
   * Create a Cashfree order for a credit pack. The amount comes from pricing,
   * never from the client.
   * @param {{ platform?: 'web'|'native' }} args  native: the app opens checkoutUrl in
   *   an in-app browser (the web app's /pay pages), which returns to atelier://premium.
   *   returnPath: the web page Cashfree comes back to
   */
  async createOrder({ user, type, appUrl, returnPath = '/premium', phone, platform, os = null, externalTransactionToken = null, state = null }) {
    if (!cashfreeConfigured()) throw new BillingError(400, 'Payments are not configured on the server.', 'not_configured')
    const native = platform === 'native'
    if (native && !creditPack.appCheckout()) {
      throw new BillingError(403, 'Buying credits isn’t available right now. Please try again later.', 'app_checkout_off')
    }
    // Android pays with Cashfree only after choosing it on Google Play's choice screen.
    checkAppCashfree({ os, platform, externalTransactionToken })
    const taxState = externalTransactionToken ? indiaState(state) : null
    if (externalTransactionToken && !taxState) {
      throw new BillingError(400, 'Choose your state to pay.', 'no_state')
    }
    const option = await purchaseFor(type)
    if (!option) throw new BillingError(400, 'Unknown purchase type.', 'unknown_item')
    // Cancelled (member-plan-controls.sql): buying is off until the shopper undoes it.
    if ((await getMembership(user.id))?.cancelledAt) {
      throw new BillingError(409, 'You cancelled buying credits. Undo it on the Premium page to buy again.', 'cancelled')
    }
    // Cashfree requires the customer's mobile number (the app asks for it at checkout).
    const customerPhone = normalizePhone(phone) || normalizePhone(user.phone)
    if (!customerPhone && cashfreeMode() === 'production') {
      throw new BillingError(400, 'Enter a valid 10-digit mobile number to pay.', 'no_phone')
    }

    const orderId = `atelier_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
    const amount = option.amountInr
    const apiUrl = process.env.API_PUBLIC_URL || '' // public https base for the webhook (blank in local dev)
    const webBase = webAppBase()
    // Record the order BEFORE Cashfree knows about it, so a payment can never
    // arrive for an order we have no row for.
    await createPurchase(user.id, { orderId, type: option.type, amountInr: amount, credits: option.credits })
    if (externalTransactionToken) {
      await recordChoice({
        token: externalTransactionToken, orderId, itemKind: 'credit_pack', itemId: option.type, userId: user.id,
        ...splitInclusive(amount), state: taxState,
      })
    }

    let order
    try {
      order = await createOrder({
        orderId,
        amount,
        currency: 'INR',
        customerId: user.id,
        customerEmail: user.email,
        customerPhone,
        orderNote: `Atelier: ${option.label} (${option.credits} credit${option.credits === 1 ? '' : 's'})`,
        returnUrl: native ? `${webBase}/pay/return?order_id={order_id}` : `${appUrl}${returnPath}?order_id={order_id}`,
        notifyUrl: apiUrl ? `${apiUrl}/api/payments/webhook` : undefined,
      })
    } catch (err) {
      // No payment session reached the shopper, so nothing can be paid on it.
      await markPurchaseFailed(orderId, { neverOpened: true })
      throw err
    }
    console.log(`[Atelier] payments/create: order ${orderId} for ${user.id} (${option.type}, ₹${amount} → +${option.credits}, ${native ? 'app' : 'web'}, ${cashfreeMode()})`)
    const checkoutUrl = native
      ? `${webBase}/pay/checkout?session=${encodeURIComponent(order.paymentSessionId ?? '')}&mode=${cashfreeMode()}`
      : null
    return { orderId, paymentSessionId: order.paymentSessionId, mode: cashfreeMode(), type: option.type, amount, credits: option.credits, currency: 'INR', checkoutUrl }
  },

  /**
   * @param {{ userId?: string }} owner  userId: refuse another user's order
   * @returns {Promise<{ paid: boolean, orderStatus: string, granted: boolean, review: boolean, userId: string, membership: object|null }>}
   */
  async verifyAndApply(orderId, { userId } = {}) {
    const rec = await getPurchaseUser(orderId)
    if (!rec) throw new BillingError(userId ? 403 : 404, userId ? 'This order is not yours.' : 'Order not found.', 'unknown_order')
    if (userId && rec.user_id !== userId) throw new BillingError(403, 'This order is not yours.', 'not_yours')
    // Bought through Google Play (lib/playBilling.mjs): Cashfree has never heard of it.
    if (isPlayCreditOrder(orderId)) {
      const paid = rec.status === 'paid'
      return { paid, orderStatus: paid ? 'PAID' : rec.status.toUpperCase(), granted: false, review: rec.status === 'review', userId: rec.user_id, membership: null }
    }
    const order = await getOrder(orderId)
    const status = String(order.orderStatus).toUpperCase()
    const paid = status === 'PAID'
    // grantCredits checks the amount and currency and grants at most once (apply_purchase).
    const r = paid
      ? await grantCredits(orderId, { paidAmount: order.orderAmount, currency: order.raw?.order_currency || 'INR' })
      : null
    if (status === 'EXPIRED' || status === 'TERMINATED') await markPurchaseFailed(orderId)
    // Chosen on Google Play's choice screen: report the payment to Google.
    if (paid) await onShopperOrderPaid(orderId)
    return { paid, orderStatus: order.orderStatus, granted: !!r?.granted, review: !!r?.review, userId: rec.user_id, membership: r?.membership ?? null }
  },
}

export const storeBilling = {
  name: 'storeBilling',
  owns: isB2BOrderId,
  // Plans and top-ups are created in b2bBilling.createB2BOrder (store-scoped rules).
  verifyAndApply: (orderId, { storeId } = {}) => verifyAndApplyB2BOrder(orderId, { storeId }),
}

const KINDS = [storeBilling, creditPack]

/** The product kind an order id belongs to. */
export function kindOf(orderId) {
  return KINDS.find((k) => k.owns(orderId)) ?? null
}

/**
 * POST /api/payments/webhook. Verifies Cashfree's signature over the raw body,
 * then re-checks the order with Cashfree before applying it.
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function handleWebhook({ rawBody, timestamp, signature }) {
  if (!verifyWebhookSignature(rawBody, timestamp, signature)) {
    console.warn('[Atelier] payments/webhook: SIGNATURE VERIFICATION FAILED — rejecting.')
    return { status: 401, body: { error: 'Invalid signature' } }
  }
  let event
  try {
    event = JSON.parse(rawBody.toString('utf8'))
  } catch {
    return { status: 400, body: { error: 'Bad payload' } }
  }

  // Subscriptions (B2B automatic renewal, lib/autopay.mjs) send their own events.
  if (/^SUBSCRIPTION_/i.test(String(event?.type || ''))) return handleSubscriptionEvent(event)

  const order = event?.data?.order ?? {}
  const payment = event?.data?.payment ?? {}
  const orderId = order.order_id
  const success =
    /PAYMENT_SUCCESS/i.test(event?.type || '') ||
    String(payment.payment_status || '').toUpperCase() === 'SUCCESS' ||
    String(order.order_status || '').toUpperCase() === 'PAID'
  console.log(`[Atelier] payments/webhook: verified type=${event?.type} order=${orderId} success=${success}`)

  // Store payments: the owner portal shows how they paid, and hears about failures.
  if (isB2BOrderId(orderId)) {
    if (success) await recordPaymentMethod(orderId, payment)
    else if (/PAYMENT_FAILED/i.test(event?.type || '') || String(payment.payment_status || '').toUpperCase() === 'FAILED') {
      const attempt = payment.cf_payment_id ? String(payment.cf_payment_id) : null
      await onStorePaymentFailed(orderId, attempt)
      await storePaymentFailedNotice(orderId, attempt)
    }
  }

  const kind = success && orderId ? kindOf(orderId) : null
  if (kind) {
    try {
      await kind.verifyAndApply(orderId)
    } catch (err) {
      if (err instanceof BillingError && err.status < 500) {
        // Permanent (e.g. an order this environment never created): a retry can't
        // succeed, so acknowledge it instead of making Cashfree retry for days.
        console.warn(`[Atelier] payments/webhook: ignored (${err.code}): ${err.message}`)
        return { status: 200, body: { received: true, ignored: err.code } }
      }
      console.error('[Atelier] payments/webhook handling error:', err.message)
      // 500 → Cashfree retries later. Safe: both kinds apply idempotently, and a
      // 200 here would lose the credits of a paid order on a transient DB error.
      return { status: 500, body: { error: 'Temporary error — please retry.' } }
    }
  }
  return { status: 200, body: { ok: true } }
}

/**
 * A verified SUBSCRIPTION_* webhook. A renewal charge (payment_type CHARGE) is
 * checked with Cashfree and applied like any store payment; anything else
 * (authorisation, status changes) refreshes the store's mandate.
 */
async function handleSubscriptionEvent(event) {
  const type = String(event?.type || '').toUpperCase()
  const data = event?.data ?? {}
  const subscriptionId = data.subscription_id ?? data.subscription_details?.subscription_id ?? null
  const paymentId = data.payment_id ?? null
  const isCharge = String(data.payment_type || '').toUpperCase() === 'CHARGE' && isB2BOrderId(paymentId)
  console.log(`[Atelier] payments/webhook: verified type=${type} subscription=${subscriptionId} payment=${paymentId ?? '-'}`)
  try {
    if (isCharge && /PAYMENT_(SUCCESS|FAILED|CANCELLED)/.test(type)) {
      const r = await storeBilling.verifyAndApply(paymentId)
      if (r?.status === 'failed' && /PAYMENT_FAILED/.test(type)) {
        const attempt = data.cf_payment_id ? String(data.cf_payment_id) : null
        await onStorePaymentFailed(paymentId, attempt)
        await storePaymentFailedNotice(paymentId, attempt)
      }
    } else {
      await onSubscriptionEvent(subscriptionId)
    }
  } catch (err) {
    if (err instanceof BillingError && err.status < 500) {
      console.warn(`[Atelier] payments/webhook: subscription event ignored (${err.code}): ${err.message}`)
      return { status: 200, body: { received: true, ignored: err.code } }
    }
    console.error('[Atelier] payments/webhook subscription handling error:', err.message)
    return { status: 500, body: { error: 'Temporary error — please retry.' } }
  }
  return { status: 200, body: { ok: true } }
}
