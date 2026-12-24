import crypto from 'crypto'
import { serviceDb, isMissingSchema } from './db.mjs'
import {
  cashfreeConfigured, cashfreeMode, createSubscription, getSubscription, cancelSubscription, raiseCharge,
  cancelSubscriptionPayment, normalizePhone,
} from './cashfree.mjs'
import { BillingError, RENEW_WINDOW_DAYS, checkPlanPurchase, termsConfig, withGst } from './b2bBilling.mjs'
import { notifyStore } from './storeNotify.mjs'

// =============================================================================
// Automatic renewal of B2B plans (database/migrations/b2b-autopay.sql). The
// policy: "Businesses subscribe to a monthly plan that renews automatically each
// month until it is cancelled."
//
//   Turn on    Part of buying a plan: the store authorises a Cashfree
//              subscription (ON_DEMAND mandate, capped at the plan's price +
//              GST) first, then pays the first month as a normal order
//              (startAutopay with planId; createB2BOrder refuses a plan order
//              without one: requireMandateFor). A bank mandate can't take the
//              first payment, hence two steps. UPI AutoPay and cards debit
//              without a PIN only up to ₹15,000, so plans above that use a bank
//              mandate (eNACH). app_settings b2b_autopay_required = '0' turns
//              the requirement off (e.g. while Cashfree Subscriptions is down);
//              stores can then still turn it on from the Plan page.
//   Renew      In the renewal window (the last RENEW_WINDOW_DAYS of the cycle)
//              chargeDueRenewals() (daily job) raises one charge, scheduled for
//              the day the cycle ends. It is a b2b_payments row, applied by
//              apply_b2b_payment() through verifyAndApplyB2BOrder() when
//              Cashfree reports it paid (webhook, or the reconcile job).
//   Cancel     Cancelling the plan cancels the mandate and any charge not yet
//              debited (cancelAutopay, from setPlanControl).
// Only the API talks to Cashfree; the table is service-role only.
// =============================================================================

/** UPI AutoPay and card mandates debit without the customer's PIN up to this amount. */
export const PIN_FREE_LIMIT_INR = 15_000
const DAY_MS = 86_400_000

/** Cashfree's subscription_status → ours. */
export function autopayStatusOf(cfStatus) {
  const s = String(cfStatus || '').toUpperCase()
  if (s === 'ACTIVE') return 'active'
  if (s === 'INITIALIZED' || s === 'BANK_APPROVAL_PENDING') return 'pending'
  if (s === 'ON_HOLD' || s === 'PAUSED' || s === 'CUSTOMER_PAUSED') return 'on_hold'
  return 'ended'
}

/** The payment methods a mandate of this size can use without a PIN at each debit. */
export function methodsFor(maxAmountInr) {
  return maxAmountInr <= PIN_FREE_LIMIT_INR ? ['upi', 'card', 'enach'] : ['enach']
}

/** "21 Dec 2026" for a 'YYYY-MM-DD' (India time) or a time in ms. */
const fmtDay = (d) => new Date(typeof d === 'string' ? `${d}T12:00:00+05:30` : d)
  .toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })

/** 'YYYY-MM-DD' in India time. */
export function istDate(ms) {
  return new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10)
}

/**
 * The day to schedule a renewal charge for: the day the cycle ends (India
 * time), but never earlier than tomorrow (Cashfree needs a day's notice).
 */
export function chargeDateFor(renewalAtMs, nowMs = Date.now()) {
  const due = istDate(renewalAtMs)
  const earliest = istDate(nowMs + DAY_MS)
  return due > earliest ? due : earliest
}

/**
 * The mandate is authorised and covers this amount: active, or authorised and
 * waiting for the bank (a bank mandate takes a few days). A subscription the
 * store opened but never authorised (INITIALIZED) doesn't count.
 */
export function mandateCovers(row, totalInr) {
  if (!row || totalInr == null) return false
  const authorised = row.status === 'active' ||
    (row.status === 'pending' && String(row.cf_status || '').toUpperCase() === 'BANK_APPROVAL_PENDING')
  return authorised && Number(row.max_amount_inr) >= totalInr
}

/** Whether a plan payment needs a mandate first (setting b2b_autopay_required, default on). */
export async function autopayRequired(db) {
  if (!cashfreeConfigured()) return false
  const { data, error } = await db.from('app_settings').select('value').eq('key', 'b2b_autopay_required').maybeSingle()
  if (error && !isMissingSchema(error)) throw error
  const v = data?.value
  return !(v != null && String(v).trim() !== '' && Number(v) === 0)
}

export const MANDATE_REQUIRED_MESSAGE =
  'Plans renew automatically each month, so set up automatic renewal first, then pay for your first month.'

/**
 * Before a plan order (createB2BOrder): refuse it unless the store's mandate is
 * authorised for at least this amount. No-op when not required or before
 * b2b-autopay.sql.
 */
export async function requireMandateFor(db, storeId, totalInr) {
  if (!await autopayRequired(db)) return
  let row = await autopayRow(db, storeId)
  if (row === undefined) return
  if (row && row.status !== 'ended' && row.status !== 'active') row = await refreshAutopay(db, row)
  if (!mandateCovers(row, totalInr)) throw new BillingError(409, MANDATE_REQUIRED_MESSAGE, 'autopay_required')
}

function requireDb() {
  const client = serviceDb()
  if (!client) throw new BillingError(503, 'Payments are not available right now.', 'no_database')
  return client
}

/** The store's mandate row; undefined when b2b-autopay.sql isn't applied. */
export async function autopayRow(db, storeId) {
  const { data, error } = await db.from('b2b_autopay').select('*').eq('store_id', storeId).maybeSingle()
  if (error) {
    if (isMissingSchema(error)) return undefined
    throw error
  }
  return data ?? null
}

const LAST_ERRORS = {
  above_mandate: 'Your plan now costs more than your automatic renewal allows. Turn automatic renewal on again for the new amount.',
  plan_retired: 'Your plan is no longer offered, so it can’t renew. Choose a plan in Plan & Credits.',
  charge_failed: 'We couldn’t set up your renewal payment. Renew in Plan & Credits before your plan ends.',
}

/**
 * What Plan & Credits shows about automatic renewal (pure).
 *   row      b2b_autopay row, null (never set up) or undefined (not set up in the database)
 *   store    { subscription_plan, renewal_at, plan_cancelled_at, status, b2b_companies }
 *   planTotal the current plan's price + GST, or null
 */
export function autopaySummary({ row, store, planTotal, required = false, now = Date.now() }) {
  const ready = cashfreeConfigured() && row !== undefined
  const renewalAt = store.renewal_at ? Date.parse(store.renewal_at) : null
  const activeCycle = !!store.subscription_plan && renewalAt !== null && renewalAt > now
  const cancelled = !!store.plan_cancelled_at
  const inactive = store.status === 'inactive' || store.b2b_companies?.status === 'inactive'
  const state = !row ? 'off'
    : row.status === 'active' ? 'on'
    : row.status === 'pending' ? 'pending'
    : row.status === 'on_hold' ? 'on_hold'
    : 'off'
  const coversPlan = !!row && planTotal != null && Number(row.max_amount_inr) >= planTotal
  let reason = null
  if (!ready) reason = 'Automatic renewal isn’t switched on yet — contact Atelier support.'
  else if (inactive) reason = 'Your account is paused — contact Atelier support.'
  else if (!activeCycle) reason = 'Choose a plan first. Automatic renewal starts from your next billing month.'
  else if (cancelled) reason = 'Your plan is cancelled. Keep your plan first to turn automatic renewal back on.'
  const canTurnOn = !reason && (state === 'off' || state === 'on_hold' || (state === 'on' && !coversPlan) ||
    (state === 'pending' && now - Date.parse(row.created_at) > 30 * 60_000))
  return {
    available: ready,
    state,
    method: row?.payment_method ?? null,
    maxAmountInr: row ? Number(row.max_amount_inr) : null,
    coversPlan,
    /** When the next renewal is charged (the day the cycle ends), while it's on. */
    nextRenewalAt: state === 'on' && coversPlan && activeCycle && !cancelled ? store.renewal_at : null,
    nextAmountInr: planTotal,
    lastError: row?.last_error ? (LAST_ERRORS[row.last_error] ?? LAST_ERRORS.charge_failed) : null,
    canTurnOn,
    reason,
    /** A plan payment needs an authorised mandate first (MANDATE_REQUIRED_MESSAGE). */
    required: ready && required,
    /** The mandate is authorised (active, or waiting for the bank): plans up to maxAmountInr can be paid. */
    authorised: !!row && mandateCovers(row, 0),
  }
}

const STORE_COLS = 'store_id, store_name, company_id, status, subscription_plan, renewal_at, activated_at, plan_cancelled_at, ' +
  'b2b_companies(status, company_name, brand_name, primary_contact)'

async function loadStore(db, storeId) {
  const { data, error } = await db.from('b2b_stores').select(STORE_COLS).eq('store_id', storeId).maybeSingle()
  if (error) {
    if (isMissingSchema(error)) throw new BillingError(503, 'Automatic renewal isn’t switched on yet — contact Atelier support.', 'not_set_up')
    throw error
  }
  if (!data) throw new BillingError(404, 'Store not found.', 'unknown_store')
  return data
}

async function planOf(db, planId) {
  if (!planId) return null
  const { data, error } = await db.from('b2b_plans').select('id, name, price_inr, credits_included, active').eq('id', planId).maybeSingle()
  if (error) throw error
  return data ?? null
}

/**
 * Turn on automatic renewal: create a Cashfree subscription for the store's
 * current plan and return what the app needs to open Cashfree's authorisation.
 * An older mandate (pending, on hold, or too small for the plan) is cancelled.
 */
export async function startAutopay({ user, storeId, planId = null, acceptTerms, termsVersion, platform, apiBase, appBase, ip, userAgent, returnPath = '/store/plan' }) {
  if (!cashfreeConfigured()) throw new BillingError(503, 'Payments are not set up yet.', 'not_configured')
  const terms = termsConfig(apiBase)
  if (!terms) throw new BillingError(503, 'Payments are not set up yet.', 'no_terms')
  if (acceptTerms !== true || termsVersion !== terms.version) {
    throw new BillingError(400, 'Please accept the Terms & Conditions to continue.', 'terms_required')
  }
  const db = requireDb()
  // A plan Google Play renews must not get a Cashfree mandate too (lib/playBilling.mjs).
  const { playPlanRenewing } = await import('./playBilling.mjs')
  if (await playPlanRenewing(storeId)) {
    throw new BillingError(409, 'Your plan renews through Google Play. Change it in the Atelier app on your Android tablet, or cancel it in Google Play first.', 'play_subscription')
  }
  const store = await loadStore(db, storeId)
  let row = await autopayRow(db, storeId)
  if (row === undefined) throw new BillingError(503, 'Automatic renewal isn’t switched on yet — contact Atelier support.', 'not_set_up')
  let plan
  if (planId) {
    // Step 1 of buying this plan: the mandate is set up for its price.
    if (typeof planId !== 'string') throw new BillingError(400, 'Unknown plan.', 'bad_plan')
    if (store.status === 'inactive' || store.b2b_companies?.status === 'inactive') {
      throw new BillingError(409, 'Your account is paused — contact Atelier support.', 'not_allowed')
    }
    await checkPlanPurchase(storeId, planId) // throws when this plan can't be bought now
    plan = await planOf(db, planId)
    if (!plan?.active) throw new BillingError(409, 'That plan is no longer available.', 'plan_retired')
    if (row && row.status !== 'ended' && row.status !== 'active') row = await refreshAutopay(db, row)
    const total = withGst(plan.price_inr).total
    if (mandateCovers(row, total)) {
      // Already authorised for this amount: go straight to paying.
      return { covered: true, subscriptionId: row.subscription_id, sessionId: null, mode: cashfreeMode(),
        maxAmountInr: Number(row.max_amount_inr), methods: [], checkoutUrl: null }
    }
  } else {
    plan = await planOf(db, store.subscription_plan)
    const summary = autopaySummary({ row, store, planTotal: plan ? withGst(plan.price_inr).total : null })
    if (!summary.canTurnOn) {
      throw new BillingError(409, summary.reason ?? 'Automatic renewal is already on.', summary.reason ? 'not_allowed' : 'already_on')
    }
    if (!plan?.active) throw new BillingError(409, LAST_ERRORS.plan_retired, 'plan_retired')
  }
  const planTotal = withGst(plan.price_inr).total

  const phone = normalizePhone(store.b2b_companies?.primary_contact)
  if (!phone && cashfreeMode() === 'production') {
    throw new BillingError(400, 'Your company has no valid contact phone on file — ask Atelier support to add one first.', 'no_phone')
  }
  if (row && row.status !== 'ended') await endMandate(db, row, 'replaced')

  // Letters, digits and _ only: the return pages accept nothing else.
  const subscriptionId = `b2bsub_${String(storeId).replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`
  const webBase = (process.env.APP_PUBLIC_URL || '').replace(/\/$/, '')
  // Web: back to Plan & Credits, which then opens the payment for this plan (?buy=).
  const returnUrl = platform === 'web'
    ? `${appBase}${returnPath}?autopay=${subscriptionId}${planId ? `&buy=${encodeURIComponent(plan.id)}` : ''}`
    : webBase ? `${webBase}/pay/return?autopay=${subscriptionId}` : `${apiBase}/pay/b2b/return?autopay=${subscriptionId}`

  const { error: upErr } = await db.from('b2b_autopay').upsert({
    store_id: storeId, subscription_id: subscriptionId, cf_subscription_id: null, status: 'pending', cf_status: null,
    plan_id: plan.id, max_amount_inr: planTotal, payment_method: null, terms_version: terms.version,
    set_up_by: user.id, last_error: null, created_at: new Date().toISOString(), authorized_at: null, ended_at: null,
    updated_at: new Date().toISOString(),
  })
  if (upErr) throw upErr
  const { error: termsErr } = await db.from('b2b_terms_acceptances').insert({
    store_id: storeId, user_id: user.id, terms_version: terms.version, terms_url: terms.url, order_id: null,
    ip: ip ? String(ip).slice(0, 64) : null, user_agent: userAgent ? String(userAgent).slice(0, 300) : null,
  })
  if (termsErr) throw termsErr

  let sub
  try {
    sub = await createSubscription({
      subscriptionId,
      planName: `Atelier ${plan.name} plan`,
      maxAmount: planTotal,
      customerName: store.b2b_companies?.company_name ?? store.store_name,
      customerEmail: user.email,
      customerPhone: phone,
      returnUrl,
      paymentMethods: methodsFor(planTotal),
    })
  } catch (err) {
    await db.from('b2b_autopay').update({ status: 'ended', ended_at: new Date().toISOString(), last_error: null })
      .eq('subscription_id', subscriptionId)
    throw err
  }
  await db.from('b2b_autopay').update({ cf_subscription_id: sub.cfSubscriptionId, cf_status: sub.status ?? null })
    .eq('subscription_id', subscriptionId)
  console.log(`[Atelier] autopay ${subscriptionId}: store ${storeId} ${plan.id} up to ₹${planTotal} (${cashfreeMode()})`)

  const session = encodeURIComponent(sub.sessionId ?? '')
  const checkoutUrl = platform === 'web' ? null
    : webBase ? `${webBase}/pay/checkout?subs=${session}&mode=${cashfreeMode()}`
      : `${apiBase}/pay/b2b/checkout?subs=${session}`
  return {
    covered: false, subscriptionId, sessionId: sub.sessionId, mode: cashfreeMode(), maxAmountInr: planTotal,
    methods: methodsFor(planTotal), checkoutUrl,
  }
}

/** Ask Cashfree for the mandate's status and store it. Returns the updated row. */
export async function refreshAutopay(db, row) {
  if (!row || !cashfreeConfigured()) return row
  let sub
  try {
    sub = await getSubscription(row.subscription_id)
  } catch (err) {
    if (err?.status === 404) return row
    throw err
  }
  const status = autopayStatusOf(sub.status)
  if (status === row.status && sub.status === row.cf_status && (sub.method ?? row.payment_method) === row.payment_method) return row
  const now = new Date().toISOString()
  const patch = {
    status, cf_status: sub.status ?? null, payment_method: sub.method ?? row.payment_method,
    cf_subscription_id: sub.cfSubscriptionId ?? row.cf_subscription_id, updated_at: now,
    ...(status === 'active' && !row.authorized_at ? { authorized_at: now } : {}),
    ...(status === 'ended' && !row.ended_at ? { ended_at: now } : {}),
  }
  const { data, error } = await db.from('b2b_autopay').update(patch).eq('subscription_id', row.subscription_id).select('*').maybeSingle()
  if (error) throw error
  if (status === 'active' && row.status !== 'active') {
    console.log(`[Atelier] autopay ${row.subscription_id}: active for store ${row.store_id}`)
    notifyStore({
      storeId: row.store_id, category: 'plan', title: 'Automatic renewal is on',
      body: 'Your plan now renews automatically at the end of each billing month. You can cancel it any time in Plan & Credits.',
      link: { screen: 'plan' }, dedupeKey: `autopay_on:${row.subscription_id}`,
    })
  }
  return data ?? row
}

/** The store's mandate, refreshed from Cashfree when it isn't settled yet. */
export async function autopayStatus(storeId) {
  const db = requireDb()
  const row = await autopayRow(db, storeId)
  if (!row || row.status === 'ended') return row
  return row.status === 'active' ? row : refreshAutopay(db, row)
}

/** A Cashfree subscription webhook named this subscription: refresh it. */
export async function onSubscriptionEvent(subscriptionId) {
  const db = serviceDb()
  if (!db || !subscriptionId) return
  const { data: row, error } = await db.from('b2b_autopay').select('*').eq('subscription_id', subscriptionId).maybeSingle()
  if (error) {
    if (isMissingSchema(error)) return
    throw error
  }
  if (row) await refreshAutopay(db, row)
}

/** Cancel a mandate at Cashfree (best effort) and mark it ended. */
async function endMandate(db, row, why) {
  try {
    await cancelSubscription(row.subscription_id)
  } catch (err) {
    // Already cancelled, never authorised or unknown to Cashfree: nothing left to stop.
    if (!(err?.status >= 400 && err?.status < 500)) throw err
    console.warn(`[Atelier] autopay ${row.subscription_id}: cancel at Cashfree answered ${err.status}: ${err.message}`)
  }
  const { error } = await db.from('b2b_autopay')
    .update({ status: 'ended', ended_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('subscription_id', row.subscription_id)
  if (error) throw error
  console.log(`[Atelier] autopay ${row.subscription_id}: ended (${why})`)
}

/**
 * Renewal charges raised but not debited yet: cancel them at Cashfree and mark
 * them failed. `except` keeps the charge for this cycle end.
 */
export async function cancelPendingCharges(storeId, { except = null, why = 'cancelled' } = {}) {
  const db = serviceDb()
  if (!db) return 0
  let q = db.from('b2b_payments').select('order_id, autopay_subscription_id, renews_cycle_end')
    .eq('store_id', storeId).eq('status', 'created').not('autopay_subscription_id', 'is', null)
  const { data, error } = await q
  if (error) {
    if (isMissingSchema(error)) return 0
    throw error
  }
  let n = 0
  for (const p of data ?? []) {
    if (except && p.renews_cycle_end && Date.parse(p.renews_cycle_end) === Date.parse(except)) continue
    try {
      await cancelSubscriptionPayment(p.autopay_subscription_id, p.order_id)
    } catch (err) {
      console.warn(`[Atelier] autopay charge ${p.order_id}: cancel at Cashfree failed: ${err?.message}`)
    }
    await db.from('b2b_payments').update({ status: 'failed', result: { error: why } })
      .eq('order_id', p.order_id).eq('status', 'created')
    n++
  }
  return n
}

/**
 * The plan was cancelled (store or owner): automatic renewal stops. Cancels
 * the mandate and any renewal charge not debited yet. Never throws.
 */
export async function cancelAutopay(storeId, why = 'plan_cancelled') {
  const db = serviceDb()
  if (!db) return
  try {
    const row = await autopayRow(db, storeId)
    if (row && row.status !== 'ended') await endMandate(db, row, why)
    await cancelPendingCharges(storeId, { why })
  } catch (err) {
    console.error(`[Atelier] cancelling automatic renewal for store ${storeId} failed:`, err?.message)
  }
}

/** After this many failed tries (one per 30-minute run: a day) a mandate is left for a person. */
const ORPHAN_MAX_ATTEMPTS = 48

/**
 * Mandates whose b2b_autopay row was deleted with its store, for example by the
 * admin portal (b2b_autopay_cancellations, autopay-cancel-queue.sql): cancel
 * any renewal charge on it not debited yet, then the mandate itself, at
 * Cashfree, and mark it done. A 4xx from Cashfree means there is nothing left to
 * stop (already cancelled, never authorised). Runs every 30 minutes
 * (jobs/reconcile.mjs).
 */
export async function cancelOrphanMandates({ max = 50 } = {}) {
  const db = serviceDb()
  const report = { checked: 0, cancelled: 0, failed: 0 }
  if (!db || !cashfreeConfigured()) return { ...report, skipped: true }
  const { data, error } = await db.from('b2b_autopay_cancellations')
    .select('subscription_id, attempts').is('done_at', null).lt('attempts', ORPHAN_MAX_ATTEMPTS)
    .order('queued_at').limit(max)
  if (error) {
    if (isMissingSchema(error)) return { ...report, skipped: true }
    throw error
  }
  const stopped4xx = (err) => err?.status >= 400 && err?.status < 500
  for (const row of data ?? []) {
    report.checked++
    try {
      const { data: charges, error: chErr } = await db.from('b2b_payments').select('order_id')
        .eq('autopay_subscription_id', row.subscription_id).eq('status', 'created')
      if (chErr && !isMissingSchema(chErr)) throw chErr
      for (const p of charges ?? []) {
        try {
          await cancelSubscriptionPayment(row.subscription_id, p.order_id)
        } catch (err) {
          if (!stopped4xx(err)) throw err
        }
        await db.from('b2b_payments').update({ status: 'failed', result: { error: 'store_deleted' } })
          .eq('order_id', p.order_id).eq('status', 'created')
      }
      try {
        await cancelSubscription(row.subscription_id)
      } catch (err) {
        if (!stopped4xx(err)) throw err
        console.warn(`[Atelier] autopay ${row.subscription_id}: cancel at Cashfree answered ${err.status}: ${err.message}`)
      }
      await db.from('b2b_autopay_cancellations')
        .update({ done_at: new Date().toISOString(), attempts: row.attempts + 1, last_error: null })
        .eq('subscription_id', row.subscription_id)
      report.cancelled++
      console.log(`[Atelier] autopay ${row.subscription_id}: mandate of a deleted store cancelled`)
    } catch (err) {
      report.failed++
      console.error(`[Atelier] autopay ${row.subscription_id}: cancelling the mandate of a deleted store failed:`, err?.message)
      await db.from('b2b_autopay_cancellations')
        .update({ attempts: row.attempts + 1, last_error: String(err?.message ?? err).slice(0, 300) })
        .eq('subscription_id', row.subscription_id)
    }
  }
  return report
}

/**
 * Daily job: raise the renewal charge of every store with automatic renewal on
 * whose cycle ends within RENEW_WINDOW_DAYS. One charge per cycle (a unique
 * index on b2b_payments). Returns counts.
 */
export async function chargeDueRenewals({ now = Date.now() } = {}) {
  const db = serviceDb()
  if (!db || !cashfreeConfigured()) return { skipped: true }
  const { data: rows, error } = await db.from('b2b_autopay').select('*').eq('status', 'active')
  if (error) {
    if (isMissingSchema(error)) return 'not set up'
    throw error
  }
  const report = { due: 0, charged: 0, skipped: 0, failed: 0 }
  for (const row of rows ?? []) {
    try {
      const r = await chargeOne(db, row, now)
      if (r === 'charged') { report.due++; report.charged++ } else if (r === 'skipped') { report.due++; report.skipped++ }
    } catch (err) {
      report.failed++
      console.error(`[Atelier] autopay ${row.subscription_id}: renewal charge failed:`, err?.message, err?.body ?? '')
      await db.from('b2b_autopay').update({ last_error: 'charge_failed', updated_at: new Date().toISOString() })
        .eq('subscription_id', row.subscription_id)
    }
  }
  return report
}

async function setLastError(db, row, code) {
  if (row.last_error === code) return
  await db.from('b2b_autopay').update({ last_error: code, updated_at: new Date().toISOString() }).eq('subscription_id', row.subscription_id)
}

/** 'charged' | 'skipped' (due but can't be charged) | null (not due). */
async function chargeOne(db, row, now) {
  const store = await loadStore(db, row.store_id)
  const renewalAt = store.renewal_at ? Date.parse(store.renewal_at) : null
  const inactive = store.status === 'inactive' || store.b2b_companies?.status === 'inactive'
  if (!store.subscription_plan || !renewalAt || renewalAt <= now || renewalAt - now > RENEW_WINDOW_DAYS * DAY_MS) return null
  if (inactive || store.plan_cancelled_at || !store.activated_at) return null

  const { data: existing, error: exErr } = await db.from('b2b_payments').select('order_id')
    .eq('store_id', row.store_id).eq('renews_cycle_end', store.renewal_at).not('autopay_subscription_id', 'is', null)
    .neq('status', 'failed').limit(1)
  if (exErr) throw exErr
  if (existing?.length) return null

  // The mandate must still be live at Cashfree.
  const fresh = await refreshAutopay(db, row)
  if (fresh?.status !== 'active') {
    notifyStore({
      storeId: row.store_id, category: 'plan', title: 'Your plan won’t renew by itself',
      body: `Your automatic renewal is no longer active at your bank or payment app, so your plan won’t renew on ${fmtDay(renewalAt)}. Turn automatic renewal on again in Plan & Credits, or renew there.`,
      link: { screen: 'plan' }, dedupeKey: `autopay_inactive:${store.renewal_at}`,
    })
    return 'skipped'
  }

  const plan = await planOf(db, store.subscription_plan)
  if (!plan?.active) { await setLastError(db, row, 'plan_retired'); return 'skipped' }
  const { base, gst, total } = withGst(plan.price_inr)
  if (total > Number(row.max_amount_inr)) {
    await setLastError(db, row, 'above_mandate')
    notifyStore({
      storeId: row.store_id, category: 'plan', title: 'Turn automatic renewal on again',
      body: `Your ${plan.name} plan costs more than your automatic renewal allows, so it won’t renew by itself on ${fmtDay(renewalAt)}. Turn automatic renewal on again in Plan & Credits, or renew there.`,
      link: { screen: 'plan' }, dedupeKey: `autopay_above:${store.renewal_at}`,
    })
    return 'skipped'
  }

  const paymentId = `b2b_ap_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
  const scheduleDate = chargeDateFor(renewalAt, now)
  const { error: insErr } = await db.from('b2b_payments').insert({
    order_id: paymentId, store_id: row.store_id, company_id: store.company_id, user_id: row.set_up_by,
    kind: 'plan', item_id: plan.id, item_name: `${plan.name} plan (monthly, renewed automatically)`,
    amount_inr: total, base_amount_inr: base, gst_inr: gst, credits: plan.credits_included,
    terms_version: row.terms_version ?? 'autopay', autopay_subscription_id: row.subscription_id, renews_cycle_end: store.renewal_at,
  })
  if (insErr) {
    if (insErr.code === '23505') return null // another run raised it
    throw insErr
  }
  let charge
  try {
    charge = await raiseCharge({
      subscriptionId: row.subscription_id, paymentId, amount: total, scheduleDate,
      remarks: `Atelier ${plan.name} plan renewal`,
    })
  } catch (err) {
    await db.from('b2b_payments').update({ status: 'failed', result: { error: err.message } }).eq('order_id', paymentId)
    throw err
  }
  await db.from('b2b_payments').update({ cf_order_id: charge.cfPaymentId }).eq('order_id', paymentId)
  if (row.last_error) await setLastError(db, row, null)
  console.log(`[Atelier] autopay ${row.subscription_id}: renewal ${paymentId} ₹${total} scheduled for ${scheduleDate}`)
  notifyStore({
    storeId: row.store_id, category: 'payments', title: 'Your plan renews soon',
    body: `Your ${plan.name} plan renews automatically on ${fmtDay(scheduleDate)}: ₹${total.toLocaleString('en-IN')} (incl. GST) will be charged. To stop it, cancel your plan in Plan & Credits before then.`,
    link: { screen: 'plan' }, dedupeKey: `autopay_charge:${store.renewal_at}`,
  })
  return 'charged'
}
