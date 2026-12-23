import { serviceDb, isMissingSchema } from './db.mjs'
import { GooglePlayError, createExternalTransaction } from './googlePlay.mjs'
import { BillingError } from './b2bBilling.mjs'
import { B2C_GST_INCLUDED_RATE } from './pricing.mjs'

// =============================================================================
// Google Play user choice billing (India): in the Android app a purchase always
// starts in Google Play's billing flow. For users in India, Google shows a
// choice screen (Google Play or Cashfree); users elsewhere only get Google Play
// (Google decides, from the user's Play country). When the user picks Cashfree,
// Google hands the app an externalTransactionToken. The app pays with Cashfree
// as before, sending the token with the order. Once Cashfree confirms the
// payment, the payment is reported to Google (externaltransactions API) with the
// token, within 24 hours; renewals of a store plan paid that way are reported
// with the first payment's id. Google invoices its (reduced) service fee on what
// is reported.
//
//   recordChoice      the order was created with a token: kept in external_transactions
//   onShopperOrderPaid / onStoreOrderPaid   the order was paid: report it now
//   reportDue         the 30-minute job (jobs/reconcile.mjs) retries what is left
//
// Env: GOOGLE_PLAY_USER_CHOICE=on once the app is enrolled in Play Console
// (Settings → Alternative billing). Off by default: the app then sells through
// Google Play only. Needs GOOGLE_PLAY_SERVICE_ACCOUNT (lib/googlePlay.mjs).
// Table: external_transactions (database/migrations/google-play-billing.sql).
// =============================================================================

const on = (v) => /^(1|true|on|yes)$/i.test(String(v || '').trim())

/** True when the app may offer Cashfree on Google's choice screen. */
export function userChoiceEnabled() {
  return on(process.env.GOOGLE_PLAY_USER_CHOICE)
}

/** Google's names for India's states and union territories (ExternalTransactionAddress.administrativeArea). */
export const INDIA_STATES = [
  'ANDAMAN AND NICOBAR ISLANDS', 'ANDHRA PRADESH', 'ARUNACHAL PRADESH', 'ASSAM', 'BIHAR', 'CHANDIGARH', 'CHHATTISGARH',
  'DADRA AND NAGAR HAVELI AND DAMAN AND DIU', 'DELHI', 'GOA', 'GUJARAT', 'HARYANA', 'HIMACHAL PRADESH',
  'JAMMU AND KASHMIR', 'JHARKHAND', 'KARNATAKA', 'KERALA', 'LADAKH', 'LAKSHADWEEP', 'MADHYA PRADESH', 'MAHARASHTRA',
  'MANIPUR', 'MEGHALAYA', 'MIZORAM', 'NAGALAND', 'ODISHA', 'PUDUCHERRY', 'PUNJAB', 'RAJASTHAN', 'SIKKIM',
  'TAMIL NADU', 'TELANGANA', 'TRIPURA', 'UTTAR PRADESH', 'UTTARAKHAND', 'WEST BENGAL',
]
const ALIASES = {
  'NEW DELHI': 'DELHI', 'NCT OF DELHI': 'DELHI', 'NATIONAL CAPITAL TERRITORY OF DELHI': 'DELHI',
  ORISSA: 'ODISHA', PONDICHERRY: 'PUDUCHERRY', UTTARANCHAL: 'UTTARAKHAND', 'J AND K': 'JAMMU AND KASHMIR',
  'DADRA AND NAGAR HAVELI': 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU', 'DAMAN AND DIU': 'DADRA AND NAGAR HAVELI AND DAMAN AND DIU',
  'ANDAMAN AND NICOBAR': 'ANDAMAN AND NICOBAR ISLANDS', MH: 'MAHARASHTRA', KA: 'KARNATAKA', TN: 'TAMIL NADU', DL: 'DELHI',
  WB: 'WEST BENGAL', GJ: 'GUJARAT', TS: 'TELANGANA', TG: 'TELANGANA', KL: 'KERALA', RJ: 'RAJASTHAN', UP: 'UTTAR PRADESH',
}

/** Google's name for a state as people write it ("Maharashtra", "Tamil Nadu", "Orissa"), or null. */
export function indiaState(input) {
  if (typeof input !== 'string') return null
  const s = input.toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!s) return null
  if (INDIA_STATES.includes(s)) return s
  return ALIASES[s] ?? null
}

const TOKEN_RE = /^[A-Za-z0-9._\-:=+/]{10,4096}$/

/**
 * The phone app pays with Cashfree only after the user chose it on Google's
 * choice screen. `os` is sent by Android builds that sell through Google Play;
 * older builds (no `os`) and the iPad keep the old rules.
 */
export function checkAppCashfree({ os, platform, externalTransactionToken }) {
  if (platform === 'web' || os !== 'android') return
  if (externalTransactionToken == null) {
    throw new BillingError(409, 'Please buy through Google Play.', 'use_google_play')
  }
  if (!userChoiceEnabled()) throw new BillingError(409, 'Paying with Cashfree isn’t available in the app right now. Please buy through Google Play.', 'user_choice_off')
  if (typeof externalTransactionToken !== 'string' || !TOKEN_RE.test(externalTransactionToken)) {
    throw new BillingError(400, 'The payment choice could not be read. Please try again.', 'bad_token')
  }
}

const round2 = (n) => Math.round(Number(n) * 100) / 100

/** Pre-tax and tax parts of a shopper's GST-inclusive price. */
export function splitInclusive(amountInr) {
  const pre = round2(Number(amountInr) / (1 + B2C_GST_INCLUDED_RATE))
  return { preTaxInr: pre, taxInr: round2(Number(amountInr) - pre) }
}

/**
 * The order was created after the user chose Cashfree: keep the token with it.
 * @param {{ token: string, orderId: string, itemKind: 'credit_pack'|'store_topup'|'store_plan', itemId: string,
 *   userId?: string, storeId?: string, preTaxInr: number, taxInr: number, state?: string }} args
 */
export async function recordChoice({ token, orderId, itemKind, itemId, userId = null, storeId = null, preTaxInr, taxInr, state = null }) {
  const db = serviceDb()
  if (!db) throw new BillingError(503, 'Payments are not available right now.', 'no_database')
  const { error } = await db.from('external_transactions').insert({
    external_transaction_id: orderId, external_token: token, item_kind: itemKind, item_id: itemId,
    user_id: userId, store_id: storeId, order_id: orderId, status: 'chosen',
    pre_tax_inr: preTaxInr, tax_inr: taxInr, administrative_area: indiaState(state),
  })
  if (error) {
    if (isMissingSchema(error)) throw new BillingError(503, 'Paying with Cashfree isn’t available in the app right now. Please buy through Google Play.', 'no_migration')
    if (error.code === '23505') throw new BillingError(409, 'This payment choice was already used. Please start the purchase again.', 'token_used')
    throw error
  }
}

async function rowFor(db, orderId) {
  const { data, error } = await db.from('external_transactions').select('*').eq('external_transaction_id', orderId).maybeSingle()
  if (error) {
    if (isMissingSchema(error)) return null
    throw error
  }
  return data ?? null
}

/** A shopper's Cashfree order was paid (lib/payments.mjs). Best-effort; never throws. */
export async function onShopperOrderPaid(orderId) {
  try {
    const db = serviceDb()
    if (!db) return
    const row = await rowFor(db, orderId)
    if (row && row.status === 'chosen') await markPaidAndReport(db, row)
  } catch (err) {
    console.error(`[Atelier] alternative billing: order ${orderId} not reported yet (the job retries):`, err?.message)
  }
}

/**
 * A store's Cashfree order was paid (lib/b2bBilling.mjs). A plan or top-up bought
 * after the choice screen is reported with its token; an automatic renewal of a
 * plan that was bought that way is reported as a renewal of it. Never throws.
 */
export async function onStoreOrderPaid(orderId) {
  try {
    const db = serviceDb()
    if (!db) return
    const row = await rowFor(db, orderId)
    if (row) {
      if (row.status === 'chosen') await markPaidAndReport(db, row)
      return
    }
    const { data: pay } = await db.from('b2b_payments')
      .select('order_id, store_id, user_id, kind, item_id, base_amount_inr, gst_inr, autopay_subscription_id')
      .eq('order_id', orderId).maybeSingle()
    if (!pay || pay.kind !== 'plan' || !pay.autopay_subscription_id) return
    const initial = await renewedPlanChoice(db, pay.store_id)
    if (!initial) return
    const renewal = {
      external_transaction_id: orderId, external_token: null, initial_transaction_id: initial.external_transaction_id,
      item_kind: 'store_plan', item_id: pay.item_id, user_id: pay.user_id ?? null, store_id: pay.store_id, order_id: orderId,
      status: 'paid', pre_tax_inr: pay.base_amount_inr, tax_inr: pay.gst_inr, administrative_area: initial.administrative_area,
      transaction_time: new Date().toISOString(),
    }
    const { error } = await db.from('external_transactions').upsert(renewal, { onConflict: 'external_transaction_id', ignoreDuplicates: true })
    if (error) throw error
    const fresh = await rowFor(db, orderId)
    if (fresh?.status === 'paid') await report(db, fresh)
  } catch (err) {
    console.error(`[Atelier] alternative billing: store order ${orderId} not reported yet (the job retries):`, err?.message)
  }
}

/**
 * The first payment of the store's current plan, when it was paid with Cashfree
 * after Google's choice screen: its automatic renewals are reported against it.
 * A plan bought later on the web (no choice screen) ends that chain.
 */
async function renewedPlanChoice(db, storeId) {
  const { data: lastPlan } = await db.from('b2b_payments').select('order_id')
    .eq('store_id', storeId).eq('kind', 'plan').eq('status', 'paid').is('autopay_subscription_id', null)
    .order('paid_at', { ascending: false }).limit(1)
  const first = lastPlan?.[0]?.order_id
  if (!first) return null
  const row = await rowFor(db, first)
  return row && row.external_token && ['paid', 'reported'].includes(row.status) ? row : null
}

async function markPaidAndReport(db, row) {
  const at = new Date().toISOString()
  const { error } = await db.from('external_transactions').update({ status: 'paid', transaction_time: at, updated_at: at })
    .eq('external_transaction_id', row.external_transaction_id).eq('status', 'chosen')
  if (error) throw error
  await report(db, { ...row, status: 'paid', transaction_time: at })
}

const micros = (inr) => String(Math.round(Number(inr ?? 0) * 1_000_000))

/** The body Google expects for one reported payment (pure). */
export function externalTransactionBody(row) {
  const body = {
    originalPreTaxAmount: { priceMicros: micros(row.pre_tax_inr), currency: 'INR' },
    originalTaxAmount: { priceMicros: micros(row.tax_inr), currency: 'INR' },
    transactionTime: new Date(row.transaction_time ?? row.created_at ?? Date.now()).toISOString(),
    userTaxAddress: { regionCode: row.region_code || 'IN', ...(row.administrative_area ? { administrativeArea: row.administrative_area } : {}) },
  }
  if (row.item_kind === 'store_plan') {
    body.recurringTransaction = row.initial_transaction_id
      ? { initialExternalTransactionId: row.initial_transaction_id, externalSubscription: { subscriptionType: 'RECURRING' } }
      : { externalTransactionToken: row.external_token, externalSubscription: { subscriptionType: 'RECURRING' } }
  } else {
    body.oneTimeTransaction = { externalTransactionToken: row.external_token }
  }
  return body
}

/** Report one paid row to Google. A refusal is kept for a person; a Google outage is retried. */
async function report(db, row) {
  const at = new Date().toISOString()
  try {
    await createExternalTransaction(row.external_transaction_id, externalTransactionBody(row))
    await db.from('external_transactions').update({ status: 'reported', reported_at: at, attempts: (row.attempts ?? 0) + 1, last_error: null, updated_at: at })
      .eq('external_transaction_id', row.external_transaction_id)
    console.log(`[Atelier] alternative billing: ${row.item_kind} ${row.external_transaction_id} reported to Google`)
  } catch (err) {
    const already = err instanceof GooglePlayError && err.status === 409
    const permanent = err instanceof GooglePlayError && err.status >= 400 && err.status < 500 && ![401, 403, 408, 429].includes(err.status)
    const patch = already
      ? { status: 'reported', reported_at: at, last_error: null }
      : { status: permanent ? 'failed' : 'paid', last_error: String(err?.message ?? err).slice(0, 500) }
    await db.from('external_transactions').update({ ...patch, attempts: (row.attempts ?? 0) + 1, updated_at: at })
      .eq('external_transaction_id', row.external_transaction_id)
    if (!already) {
      console.error(`[Atelier] alternative billing: reporting ${row.external_transaction_id} to Google FAILED${permanent ? ' (refused — fix by hand within 24 hours)' : ' (retried)'}:`, err?.message)
    }
  }
}

/**
 * The 30-minute job: report paid rows not reported yet, and close choices that
 * were never paid (Cashfree orders expire long before 3 days).
 */
export async function reportDue({ max = 100 } = {}) {
  const db = serviceDb()
  if (!db) return { reported: 0, skipped: true }
  const { data, error } = await db.from('external_transactions').select('*').eq('status', 'paid').lt('attempts', 50)
    .order('created_at').limit(max)
  if (error) {
    if (isMissingSchema(error)) return { reported: 0, skipped: true }
    throw error
  }
  let reported = 0
  for (const row of data ?? []) {
    await report(db, row)
    reported++
  }
  const stale = new Date(Date.now() - 3 * 86_400_000).toISOString()
  await db.from('external_transactions').update({ status: 'abandoned', updated_at: new Date().toISOString() })
    .eq('status', 'chosen').lt('created_at', stale)
  return { reported }
}
