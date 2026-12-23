import crypto from 'crypto'
import { serviceDb, isMissingSchema } from './db.mjs'
import {
  GooglePlayError, acknowledgeSubscription, cancelSubscription, consumeProductPurchase, getProductPurchase,
  getSubscriptionPurchase, googlePlayConfigured, packageName,
} from './googlePlay.mjs'
import { PRICING, purchaseFor } from './pricing.mjs'
import { createPurchase, getMembership, grantCredits } from './membership.mjs'
import {
  BillingError, applyB2BPayment, checkB2BPurchase, recordTermsAcceptance, requireTerms, withGst,
} from './b2bBilling.mjs'

// =============================================================================
// Google Play Billing: purchases made in the Android app through Google Play.
//
//   shopper credit packs  one-time products  credits_1, credits_30, credits_100
//   store top-ups         one-time products  store_topup_100, store_topup_500, …
//   store plans           subscriptions      store_plan_starter, store_plan_pro, …
//                                            (one base plan each: "monthly")
//
// Trust model, as for Cashfree (lib/payments.mjs): nothing is unlocked on the
// app's word. The app sends the purchase token; the server asks Google (Play
// Developer API) what it is, checks it was bought by this account (the app
// sets obfuscatedAccountId = the user id, and obfuscatedProfileId = the store
// id for a store), then grants it through the same once-only functions Cashfree
// payments use: apply_purchase() (shopper credits) and apply_b2b_payment()
// (store plans and top-ups), on a row keyed by Google's order id. Only then is
// the purchase consumed (one-time products) or acknowledged (subscriptions) with
// Google; Google refunds a purchase not acknowledged within 3 days.
//
// Google's real-time developer notifications (Pub/Sub push to
// POST /api/payments/google/rtdn) cover what the app can't: a pending payment
// that completes later, every subscription renewal, cancellation and refund.
//
// Prices shown in the app come from Google Play (they are set in Play Console);
// the credits a product gives always come from our own tables.
//
// Env: GOOGLE_PLAY_SERVICE_ACCOUNT (lib/googlePlay.mjs), GOOGLE_PLAY_RTDN_TOKEN
// (the secret in the Pub/Sub push URL), GOOGLE_PLAY_BILLING=off to turn it off.
// Tables: database/migrations/google-play-billing.sql.
// =============================================================================

/** Shopper credit pack type → Google Play product id. */
const CREDIT_PACK_PRODUCTS = { per_generation: 'credits_1', pack_30: 'credits_30', pack_100: 'credits_100' }
/** The one base plan of every store plan subscription. */
export const STORE_PLAN_BASE_PLAN = 'monthly'

export const playProductFor = {
  creditPack: (type) => CREDIT_PACK_PRODUCTS[type] ?? null,
  storeTopup: (packId) => `store_${String(packId).toLowerCase()}`,
  storePlan: (planId) => `store_plan_${String(planId).toLowerCase()}`,
}

const off = (v) => /^(0|false|off|no)$/i.test(String(v || '').trim())

/** True when the Android app should sell through Google Play. */
export function playBillingEnabled() {
  return googlePlayConfigured() && !off(process.env.GOOGLE_PLAY_BILLING)
}

/** What the app needs to sell through Google Play (added to the pricing / billing answers). */
export async function playInfo() {
  const { userChoiceEnabled, INDIA_STATES } = await import('./alternativeBilling.mjs')
  return {
    enabled: playBillingEnabled(),
    // Google's choice screen (Google Play or Cashfree) for users in India.
    userChoice: playBillingEnabled() && userChoiceEnabled(),
    packageName: packageName(),
    states: INDIA_STATES,
  }
}

function requireDb() {
  const db = serviceDb()
  if (!db) throw new BillingError(503, 'Payments are not available right now.', 'no_database')
  return db
}

const NOT_SET_UP = 'Buying through Google Play isn’t switched on yet. Please try again later.'

function requirePlay() {
  if (!playBillingEnabled()) throw new BillingError(503, NOT_SET_UP, 'play_not_configured')
}

/** Our row id for one Google order (letters, digits and _ only: the status routes accept nothing else). */
export function playOrderKey(prefix, googleOrderId, token) {
  const id = googleOrderId
    ? String(googleOrderId).replace(/[^A-Za-z0-9_]/g, '_')
    : `t${crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 24)}`
  return `${prefix}${id}`.slice(0, 64)
}

const TOKEN_RE = /^[A-Za-z0-9._\-:]{10,4096}$/
const PRODUCT_RE = /^[a-z0-9][a-z0-9._]{0,139}$/

function checkInput(productId, token) {
  if (typeof productId !== 'string' || !PRODUCT_RE.test(productId)) throw new BillingError(400, 'Unknown product.', 'bad_product')
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new BillingError(400, 'That purchase could not be read.', 'bad_token')
}

/** Google's answer to a token that isn't a purchase of ours. */
function wrapGoogle(err) {
  if (err instanceof GooglePlayError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 403 && err.status !== 429) {
    return new BillingError(400, 'Google Play does not know this purchase.', 'unknown_purchase')
  }
  return err
}

// ── The record of each token (play_purchases, play_orders) ──────────────────

async function purchaseRow(db, token) {
  const { data, error } = await db.from('play_purchases').select('*').eq('purchase_token', token).maybeSingle()
  if (error) {
    if (isMissingSchema(error)) throw new BillingError(503, NOT_SET_UP, 'play_no_migration')
    throw error
  }
  return data ?? null
}

/** The token's row, created on first sight. Refuses a token another account already claimed. */
async function claimToken(db, { token, productId, productType, itemKind, itemId, userId, storeId, test, regionCode, linkedToken = null }) {
  const { error } = await db.from('play_purchases').upsert({
    purchase_token: token, product_id: productId, product_type: productType, item_kind: itemKind, item_id: itemId,
    user_id: userId ?? null, store_id: storeId ?? null, test_purchase: !!test, region_code: regionCode ?? null,
    linked_token: linkedToken,
  }, { onConflict: 'purchase_token', ignoreDuplicates: true })
  if (error) {
    if (isMissingSchema(error)) throw new BillingError(503, NOT_SET_UP, 'play_no_migration')
    throw error
  }
  const row = await purchaseRow(db, token)
  if (!row) throw new Error('play_purchases row vanished')
  if (row.item_kind !== itemKind || (storeId && row.store_id && row.store_id !== storeId) || (!storeId && userId && row.user_id && row.user_id !== userId)) {
    throw new BillingError(403, 'This purchase belongs to another account.', 'not_yours')
  }
  return row
}

async function updateToken(db, token, patch) {
  const { error } = await db.from('play_purchases').update({ ...patch, updated_at: new Date().toISOString() }).eq('purchase_token', token)
  if (error) throw error
}

/** True the first time this Google order is linked to our row (a second call is a repeat). */
async function linkOrder(db, playOrderId, token, grantedOrderId) {
  const { data, error } = await db.from('play_orders').select('granted_order_id').eq('play_order_id', playOrderId).maybeSingle()
  if (error) throw error
  if (data) return false
  const { error: insErr } = await db.from('play_orders')
    .upsert({ play_order_id: playOrderId, purchase_token: token, granted_order_id: grantedOrderId }, { onConflict: 'play_order_id', ignoreDuplicates: true })
  if (insErr) throw insErr
  return true
}

/** Consume (or acknowledge) a one-time purchase after it was granted; the app also tries. */
async function consumeQuietly(productId, token) {
  try {
    await consumeProductPurchase(productId, token)
  } catch (err) {
    // Already consumed by the app, most often. The grant is done either way.
    if (!(err instanceof GooglePlayError && err.status < 500)) {
      console.warn(`[Atelier] play: consuming ${productId} failed (the app or the next check retries):`, err?.message)
    }
  }
}

// ── Shopper credit packs ─────────────────────────────────────────────────────

function creditPackOf(productId) {
  return Object.keys(CREDIT_PACK_PRODUCTS).find((t) => CREDIT_PACK_PRODUCTS[t] === productId) ?? null
}

/**
 * Verify a credit pack bought through Google Play and add its credits (once).
 * @param {{ userId: string, productId: string, purchaseToken: string }} args
 * @returns {Promise<{ status: 'granted'|'pending'|'review'|'cancelled', credits?: number, membership: object|null }>}
 */
export async function verifyCreditPack({ userId, productId, purchaseToken }) {
  requirePlay()
  checkInput(productId, purchaseToken)
  const type = creditPackOf(productId)
  if (!type) throw new BillingError(400, 'Unknown product.', 'bad_product')
  const db = requireDb()
  let gp
  try { gp = await getProductPurchase(productId, purchaseToken) } catch (err) { throw wrapGoogle(err) }
  if (gp.obfuscatedExternalAccountId !== userId) throw new BillingError(403, 'This purchase belongs to another account.', 'not_yours')

  const row = await claimToken(db, {
    token: purchaseToken, productId, productType: 'inapp', itemKind: 'credit_pack', itemId: type, userId,
    test: gp.purchaseType === 0, regionCode: gp.regionCode,
  })
  const state = Number(gp.purchaseState)
  if (state === 2) return { status: 'pending', membership: null }
  if (state === 1) {
    await updateToken(db, purchaseToken, { last_state: 'cancelled' })
    return { status: 'cancelled', membership: null }
  }
  if (row.status === 'granted' || row.status === 'refunded') {
    if (Number(gp.consumptionState) === 0) await consumeQuietly(productId, purchaseToken)
    return { status: row.status === 'granted' ? 'granted' : 'review', membership: await getMembership(userId) }
  }

  const option = (await purchaseFor(type)) ?? PRICING[type]
  const orderId = playOrderKey('gp_', gp.orderId, purchaseToken)
  // One purchases row per Google order: the same ledger and once-only grant as Cashfree.
  try {
    await createPurchase(userId, { orderId, type, amountInr: option.amountInr, credits: option.credits })
  } catch (err) {
    if (err?.code !== '23505') throw err // already created by an earlier check
  }
  await db.from('purchases').update({ result: { provider: 'google_play', productId, playOrderId: gp.orderId ?? null, test: gp.purchaseType === 0 } })
    .eq('cashfree_order_id', orderId).eq('status', 'created')
  const { data: rec } = await db.from('purchases').select('amount_inr').eq('cashfree_order_id', orderId).maybeSingle()
  const r = await grantCredits(orderId, { paidAmount: rec?.amount_inr ?? option.amountInr, currency: 'INR' })
  await linkOrder(db, gp.orderId || orderId, purchaseToken, orderId)
  const status = r.review ? 'review' : 'granted'
  await updateToken(db, purchaseToken, { status, granted_order_id: orderId, last_state: 'purchased' })
  if (status === 'granted') await consumeQuietly(productId, purchaseToken)
  console.log(`[Atelier] play: ${productId} for ${userId} → ${status} (order ${gp.orderId ?? '-'}${gp.purchaseType === 0 ? ', test' : ''})`)
  return { status, credits: option.credits, membership: r.membership ?? (await getMembership(userId)) }
}

// ── Store top-ups and plans ──────────────────────────────────────────────────

/** The store's plan subscription billed by Google Play that is still running, or null. */
async function activePlayPlan(db, storeId) {
  const { data, error } = await db.from('play_purchases')
    .select('purchase_token, product_id, item_id, auto_renewing, expires_at, status')
    .eq('store_id', storeId).eq('item_kind', 'store_plan').eq('status', 'granted')
    .gt('expires_at', new Date().toISOString())
    .order('expires_at', { ascending: false }).limit(1)
  if (error) {
    if (isMissingSchema(error)) return null
    throw error
  }
  return data?.[0] ?? null
}

/** The store's running Google Play plan for the Plan & Credits screen, or null. */
export async function playPlanOf(storeId) {
  const db = serviceDb()
  if (!db) return null
  const row = await activePlayPlan(db, storeId).catch(() => null)
  return row ? { productId: row.product_id, planId: row.item_id, autoRenewing: row.auto_renewing !== false, expiresAt: row.expires_at } : null
}

/** True while the store's plan renews automatically through Google Play (so it must not be paid another way). */
export async function playPlanRenewing(storeId) {
  const db = serviceDb()
  if (!db) return false
  const row = await activePlayPlan(db, storeId).catch(() => null)
  return !!row && row.auto_renewing !== false
}

/** True when the store's Google Play plan is still running but was cancelled in Google Play. */
export async function playPlanCancelledInPlay(storeId) {
  const db = serviceDb()
  if (!db) return false
  const row = await activePlayPlan(db, storeId).catch(() => null)
  return !!row && row.auto_renewing === false
}

/** Stop a Google Play plan from renewing (the store cancelled its plan in the app or owner portal). */
export async function cancelPlayPlan(storeId, why) {
  const db = serviceDb()
  if (!db || !playBillingEnabled()) return
  const row = await activePlayPlan(db, storeId).catch(() => null)
  if (!row || row.auto_renewing === false) return
  try {
    await cancelSubscription(row.product_id, row.purchase_token)
    await updateToken(db, row.purchase_token, { auto_renewing: false, last_state: 'cancel_requested' })
    console.log(`[Atelier] play: store ${storeId} plan ${row.product_id} cancelled in Google Play (${why})`)
  } catch (err) {
    console.error(`[Atelier] play: cancelling store ${storeId}'s Google Play plan failed — cancel it in Play Console:`, err?.message)
  }
}

/**
 * Before a store buys through Google Play: the same rules as a Cashfree order
 * (b2bBilling.checkB2BPurchase) and the Terms, so Google never charges for
 * something we would refuse. Answers what the app passes to Google Play.
 */
export async function prepareStorePurchase({ user, storeId, kind, itemId, acceptTerms, termsVersion, apiBase, ip, userAgent }) {
  requirePlay()
  const terms = requireTerms({ acceptTerms, termsVersion, apiBase })
  const { db, item } = await checkB2BPurchase(storeId, kind, itemId)
  let replace = null
  if (kind === 'plan') {
    const current = await activePlayPlan(db, storeId)
    if (current) {
      if (current.item_id === item.id) {
        throw new BillingError(409, current.auto_renewing === false
          ? 'This plan was cancelled in Google Play. To keep it, open Google Play → Payments & subscriptions → Subscriptions and resubscribe.'
          : 'This plan renews automatically through Google Play.', 'play_subscription')
      }
      const { data: old } = await db.from('b2b_plans').select('credits_included').eq('id', current.item_id).maybeSingle()
      const upgrade = (item.credits_included ?? 0) > (old?.credits_included ?? 0)
      // An upgrade starts now at the new price; a downgrade starts when the current month ends.
      replace = { oldProductId: current.product_id, purchaseToken: current.purchase_token, mode: upgrade ? 'charge-full-price' : 'deferred' }
    }
  }
  await recordTermsAcceptance(db, { storeId, user, terms, ip, userAgent })
  return {
    productId: kind === 'plan' ? playProductFor.storePlan(item.id) : playProductFor.storeTopup(item.id),
    productType: kind === 'plan' ? 'subs' : 'inapp',
    basePlanId: kind === 'plan' ? STORE_PLAN_BASE_PLAN : null,
    accountId: user.id,
    profileId: storeId,
    replace,
  }
}

async function topupOf(db, productId) {
  if (!productId.startsWith('store_topup_')) return null
  const { data, error } = await db.from('b2b_topup_packs').select('id, credits, price_inr').eq('id', productId.slice('store_'.length)).maybeSingle()
  if (error) throw error
  return data ?? null
}

async function planOf(db, productId) {
  if (!productId.startsWith('store_plan_')) return null
  const { data, error } = await db.from('b2b_plans').select('id, name, price_inr, credits_included, cycle')
  if (error) throw error
  return (data ?? []).find((p) => playProductFor.storePlan(p.id) === productId) ?? null
}

async function storeOf(db, storeId) {
  const { data, error } = await db.from('b2b_stores').select('store_id, company_id').eq('store_id', storeId).maybeSingle()
  if (error) throw error
  return data ?? null
}

/** Write the b2b_payments row for one Google order (once) and apply it. */
async function applyStoreOrder(db, { orderId, store, userId, kind, itemId, itemName, priceInr, credits, playOrderId, test }) {
  const { base, gst, total } = withGst(priceInr)
  const { error } = await db.from('b2b_payments').upsert({
    order_id: orderId, store_id: store.store_id, company_id: store.company_id, user_id: userId ?? null,
    kind, item_id: itemId, item_name: itemName, amount_inr: total, base_amount_inr: base, gst_inr: gst, credits,
    payment_method: 'google_play', reference: playOrderId ? String(playOrderId).slice(0, 120) : null,
    note: test ? 'Google Play test purchase (licence tester, not charged)' : 'Paid through Google Play',
  }, { onConflict: 'order_id', ignoreDuplicates: true })
  if (error) throw error
  return applyB2BPayment(orderId)
}

/**
 * Verify a store top-up or plan bought through Google Play and apply it.
 * @param {{ userId?: string, storeId: string, productId: string, purchaseToken: string }} args
 *   storeId: the caller's store (the purchase must have been made for it)
 */
export async function verifyStorePurchase({ userId, storeId, productId, purchaseToken }) {
  requirePlay()
  checkInput(productId, purchaseToken)
  const db = requireDb()
  if (productId.startsWith('store_plan_')) return syncStorePlan(db, { token: purchaseToken, expectStoreId: storeId, productId })
  const pack = await topupOf(db, productId)
  if (!pack) throw new BillingError(400, 'Unknown product.', 'bad_product')
  let gp
  try { gp = await getProductPurchase(productId, purchaseToken) } catch (err) { throw wrapGoogle(err) }
  if (gp.obfuscatedExternalProfileId !== storeId) throw new BillingError(403, 'This purchase was made for another store.', 'not_yours')
  const store = await storeOf(db, storeId)
  if (!store) throw new BillingError(404, 'Store not found.', 'unknown_store')
  const row = await claimToken(db, {
    token: purchaseToken, productId, productType: 'inapp', itemKind: 'store_topup', itemId: pack.id,
    userId: gp.obfuscatedExternalAccountId || userId, storeId, test: gp.purchaseType === 0, regionCode: gp.regionCode,
  })
  const state = Number(gp.purchaseState)
  if (state === 2) return { status: 'pending', result: null }
  if (state === 1) return { status: 'failed', result: null }
  if (row.status === 'granted' || row.status === 'review') {
    if (Number(gp.consumptionState) === 0) await consumeQuietly(productId, purchaseToken)
    return { status: row.status === 'granted' ? 'paid' : 'review', result: null }
  }
  const orderId = playOrderKey('b2b_gp_', gp.orderId, purchaseToken)
  const r = await applyStoreOrder(db, {
    orderId, store, userId: row.user_id, kind: 'topup', itemId: pack.id,
    itemName: `${Number(pack.credits).toLocaleString('en-IN')} top-up credits`, priceInr: pack.price_inr, credits: pack.credits,
    playOrderId: gp.orderId, test: gp.purchaseType === 0,
  })
  await linkOrder(db, gp.orderId || orderId, purchaseToken, orderId)
  // A top-up the rules refuse at pay time is held for review (refund it in Play Console).
  const status = r.status === 'paid' ? 'granted' : 'review'
  await updateToken(db, purchaseToken, { status, granted_order_id: orderId, last_state: 'purchased' })
  await consumeQuietly(productId, purchaseToken)
  console.log(`[Atelier] play: ${productId} for store ${storeId} → ${r.status} (order ${gp.orderId ?? '-'})`)
  return r
}

const LIVE_STATES = new Set(['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD'])

/**
 * Read a store plan subscription from Google and bring ours in line: apply each
 * paid month once (a new b2b_payments row per Google order), keep its end date
 * and renewal state, acknowledge it. Called by the app after buying and by
 * every subscription notification.
 * @param {{ token: string, expectStoreId?: string, productId?: string }} opts
 */
async function syncStorePlan(db, { token, expectStoreId = null, productId = null }) {
  let sub
  try { sub = await getSubscriptionPurchase(token) } catch (err) { throw wrapGoogle(err) }
  const ids = sub.externalAccountIdentifiers ?? {}
  const storeId = ids.obfuscatedExternalProfileId ?? null
  if (!storeId || (expectStoreId && storeId !== expectStoreId)) {
    throw new BillingError(403, 'This purchase was made for another store.', 'not_yours')
  }
  const line = (sub.lineItems ?? []).find((l) => !productId || l.productId === productId) ?? sub.lineItems?.[0]
  if (!line) throw new BillingError(400, 'Google Play does not know this purchase.', 'unknown_purchase')
  const plan = await planOf(db, line.productId)
  if (!plan) throw new BillingError(400, 'Unknown product.', 'bad_product')
  const store = await storeOf(db, storeId)
  if (!store) throw new BillingError(404, 'Store not found.', 'unknown_store')

  const row = await claimToken(db, {
    token, productId: line.productId, productType: 'subs', itemKind: 'store_plan', itemId: plan.id,
    userId: ids.obfuscatedExternalAccountId ?? null, storeId, test: !!sub.testPurchase, regionCode: sub.regionCode,
    linkedToken: sub.linkedPurchaseToken ?? null,
  })
  const state = sub.subscriptionState
  const autoRenewing = line.autoRenewingPlan ? line.autoRenewingPlan.autoRenewEnabled !== false : false
  const patch = { last_state: state, expires_at: line.expiryTime ?? null, auto_renewing: autoRenewing, item_id: plan.id, product_id: line.productId }

  let result = { status: 'pending', result: null }
  const playOrderId = line.latestSuccessfulOrderId ?? sub.latestOrderId ?? null
  if (LIVE_STATES.has(state) && playOrderId) {
    const orderId = playOrderKey('b2b_gp_', playOrderId, token)
    const { data: seen } = await db.from('play_orders').select('granted_order_id').eq('play_order_id', playOrderId).maybeSingle()
    if (seen) {
      const { data: pay } = await db.from('b2b_payments').select('status').eq('order_id', seen.granted_order_id).maybeSingle()
      result = { status: pay?.status === 'paid' ? 'paid' : pay?.status ?? 'paid', result: null }
    } else {
      result = await applyStoreOrder(db, {
        orderId, store, userId: row.user_id, kind: 'plan', itemId: plan.id,
        itemName: `${plan.name} plan (monthly, Google Play)`, priceInr: plan.price_inr, credits: plan.credits_included,
        playOrderId, test: !!sub.testPurchase,
      })
      await linkOrder(db, playOrderId, token, orderId)
      if (result.status === 'paid' && line.expiryTime) {
        // Our cycle ends when Google's paid period does, so the next renewal lands in the renewal window.
        await db.from('b2b_stores').update({ renewal_at: line.expiryTime, updated_at: new Date().toISOString() })
          .eq('store_id', storeId).eq('subscription_plan', plan.id)
        await db.from('b2b_subscriptions').update({ renewal_at: line.expiryTime }).eq('payment_ref', orderId)
        // Google Play bills this plan now: Cashfree automatic renewal must not charge it too.
        const { cancelAutopay } = await import('./autopay.mjs')
        await cancelAutopay(storeId, 'moved to Google Play')
      }
      console.log(`[Atelier] play: store ${storeId} ${line.productId} order ${playOrderId} → ${result.status}`)
    }
    patch.status = result.status === 'paid' ? 'granted' : 'review'
    patch.granted_order_id = orderId
  } else if (state === 'SUBSCRIPTION_STATE_EXPIRED' || state === 'SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED') {
    if (row.status !== 'refunded') patch.status = 'ended'
    result = { status: 'failed', result: null }
  }
  await updateToken(db, token, patch)

  if (sub.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING' && patch.status === 'granted') {
    try { await acknowledgeSubscription(line.productId, token) } catch (err) {
      console.error(`[Atelier] play: acknowledging ${line.productId} for store ${storeId} failed (retried on the next check):`, err?.message)
    }
  }
  return { ...result, storeId, autoRenewing, expiresAt: line.expiryTime ?? null, state }
}

// ── Real-time developer notifications (Pub/Sub push) ─────────────────────────

/** Secret in the push URL (?token=); every message is still checked with Google before it changes anything. */
export function rtdnTokenOk(given) {
  const want = (process.env.GOOGLE_PLAY_RTDN_TOKEN || '').trim()
  if (!want || typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(want)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/**
 * POST /api/payments/google/rtdn — one Pub/Sub push message.
 * @returns {Promise<{ status: number, body: object }>}  2xx acknowledges; 5xx makes Pub/Sub retry
 */
export async function handleRtdn(body) {
  let note
  try {
    note = JSON.parse(Buffer.from(String(body?.message?.data ?? ''), 'base64').toString('utf8'))
  } catch {
    return { status: 200, body: { ignored: 'bad_payload' } } // a retry can't fix it
  }
  if (!note || note.packageName !== packageName()) return { status: 200, body: { ignored: 'other_package' } }
  if (note.testNotification) {
    console.log('[Atelier] play rtdn: test notification received')
    return { status: 200, body: { ok: true, test: true } }
  }
  if (!playBillingEnabled() || !serviceDb()) return { status: 503, body: { error: 'Not configured' } }
  const db = serviceDb()
  try {
    if (note.subscriptionNotification) {
      const { notificationType: type, purchaseToken } = note.subscriptionNotification
      const r = await syncStorePlan(db, { token: purchaseToken })
      // 3 CANCELED (renewal turned off in Google Play), 7 RESTARTED (turned back on).
      if (type === 3 && !r.autoRenewing) await followPlayCancel(r.storeId, 'cancel')
      if (type === 7 && r.autoRenewing) await followPlayCancel(r.storeId, 'undo_cancel')
      if (type === 12) {
        await updateToken(db, purchaseToken, { status: 'refunded', last_state: 'SUBSCRIPTION_REVOKED' })
        console.error(`[Atelier] play rtdn: store ${r.storeId}'s Google Play plan was REVOKED (refunded) — review the store's plan by hand`)
      }
      console.log(`[Atelier] play rtdn: subscription type ${type} store ${r.storeId} → ${r.state}`)
    } else if (note.oneTimeProductNotification) {
      const { notificationType: type, purchaseToken, sku } = note.oneTimeProductNotification
      if (type === 1) await verifyOneTimeFromNotification(sku, purchaseToken)
      else console.log(`[Atelier] play rtdn: one-time ${sku} type ${type}`)
    } else if (note.voidedPurchaseNotification) {
      const v = note.voidedPurchaseNotification
      const row = await purchaseRow(db, v.purchaseToken).catch(() => null)
      if (row) await updateToken(db, v.purchaseToken, { status: 'refunded', last_state: 'voided', result: { ...(row.result ?? {}), voided: v } })
      console.error(`[Atelier] play rtdn: purchase REFUNDED by Google (order ${v.orderId}, ${row ? `${row.item_kind} ${row.item_id}, ${row.store_id ?? row.user_id}` : 'unknown token'}) — take the credits back by hand if needed`)
    }
    return { status: 200, body: { ok: true } }
  } catch (err) {
    if (err instanceof BillingError && err.status < 500) {
      console.warn(`[Atelier] play rtdn: ignored (${err.code}): ${err.message}`)
      return { status: 200, body: { ignored: err.code } }
    }
    console.error('[Atelier] play rtdn handling error:', err?.message)
    return { status: 500, body: { error: 'Temporary error — please retry.' } }
  }
}

/** A one-time purchase that completed after the app stopped waiting (e.g. a pending payment). */
async function verifyOneTimeFromNotification(sku, token) {
  if (creditPackOf(sku)) {
    const gp = await getProductPurchase(sku, token).catch((err) => { throw wrapGoogle(err) })
    if (!gp.obfuscatedExternalAccountId) throw new BillingError(400, 'No account on this purchase.', 'no_account')
    return verifyCreditPack({ userId: gp.obfuscatedExternalAccountId, productId: sku, purchaseToken: token })
  }
  if (sku.startsWith('store_topup_')) {
    const gp = await getProductPurchase(sku, token).catch((err) => { throw wrapGoogle(err) })
    if (!gp.obfuscatedExternalProfileId) throw new BillingError(400, 'No store on this purchase.', 'no_store')
    return verifyStorePurchase({ userId: gp.obfuscatedExternalAccountId, storeId: gp.obfuscatedExternalProfileId, productId: sku, purchaseToken: token })
  }
  throw new BillingError(400, 'Unknown product.', 'bad_product')
}

/** Mirror a cancel / restart made in Google Play on the store's plan controls. */
async function followPlayCancel(storeId, action) {
  const { setPlanControl } = await import('./b2bBilling.mjs')
  try {
    await setPlanControl(storeId, action, { actor: 'store', actorId: null })
  } catch (err) {
    // Already cancelled / not cancelled, or no running cycle: nothing to mirror.
    if (!(err instanceof BillingError)) throw err
  }
}

/**
 * Safety net for missed notifications (jobs/reconcile.mjs): re-read the store
 * plans Google Play should have renewed by now, and pending one-time purchases.
 */
export async function reconcilePlay({ max = 100 } = {}) {
  const db = serviceDb()
  if (!db || !playBillingEnabled()) return { checked: 0, skipped: true }
  const now = Date.now()
  const cols = 'purchase_token, product_id, product_type, status'
  const quiet = new Date(now - 10 * 60_000).toISOString() // leave fresh ones to the app
  const [due, pending] = await Promise.all([
    // Plans whose paid month is over: renewed, or ended.
    db.from('play_purchases').select(cols).eq('product_type', 'subs').eq('status', 'granted')
      .lt('expires_at', new Date(now).toISOString()).lt('updated_at', quiet).limit(max),
    // Purchases Google was still waiting to be paid for (one week at most).
    db.from('play_purchases').select(cols).eq('status', 'pending').lt('updated_at', quiet)
      .gt('created_at', new Date(now - 7 * 86_400_000).toISOString()).limit(max),
  ])
  for (const r of [due, pending]) {
    if (r.error && isMissingSchema(r.error)) return { checked: 0, skipped: true }
    if (r.error) throw r.error
  }
  let checked = 0
  for (const r of [...(due.data ?? []), ...(pending.data ?? [])]) {
    try {
      if (r.product_type === 'subs') await syncStorePlan(db, { token: r.purchase_token })
      else await verifyOneTimeFromNotification(r.product_id, r.purchase_token)
      checked++
    } catch (err) {
      console.warn(`[Atelier] play reconcile: ${r.product_id} failed:`, err?.message)
    }
  }
  return { checked }
}
