import crypto from 'crypto'
import { cashfreeConfigured, cashfreeMode, createOrder, getOrder, getSubscriptionPayment, normalizePhone } from './cashfree.mjs'
import { serviceDb, isMissingSchema } from './db.mjs'
import { onStorePaid } from './ownerNotify.mjs'
import { storePaidNotice } from './storeNotify.mjs'
import { webCheckoutOn } from './payLink.mjs'

// =============================================================================
// B2B in-app payments — a store pays for a plan or a credit top-up through
// Cashfree (database/migrations/b2b-payments.sql has the billing rules).
//
// Trust model: the server decides WHAT is bought and for HOW MUCH (from the
// b2b_plans / b2b_topup_packs tables) and writes it to b2b_payments, which no
// client can write. Credits are applied only after Cashfree confirms the order
// server-to-server AND the paid amount matches, by apply_b2b_payment(), which
// flips created→paid atomically — so a webhook and the status poll can both
// run without double-granting.
// =============================================================================

// Same-plan renewals and downgrades open this many days before the cycle ends
// (each plan payment starts a new cycle that day, so earlier would forfeit days).
// apply_b2b_payment() re-checks this at pay time via app_settings
// 'b2b_renew_window_days' (default 3) — change both together.
export const RENEW_WINDOW_DAYS = 3
const DAY_MS = 86_400_000

// Plan and pack prices are EXCLUSIVE of GST; the store pays price + GST.
export const GST_RATE = 0.18
const paise = (n) => Math.round(Number(n) * 100)
/** { base, gst, total } in rupees, rounded to the paisa. */
export function withGst(base) {
  const gst = paise(base * GST_RATE) / 100
  return { base, gst, total: (paise(base) + paise(gst)) / 100 }
}

export class BillingError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

// Built-in Terms (backend/legal/b2b-terms.html, served at /legal/b2b-terms).
// Bump this together with the version line in that file whenever it changes —
// stores must then accept the new version before their next payment.
export const BUILTIN_TERMS_VERSION = '2026-12-18.3'

/**
 * The Terms the store must accept before paying: B2B_TERMS_URL when set (your
 * own page, versioned by B2B_TERMS_VERSION), otherwise the built-in page.
 * @param {string} apiBase  public base URL of this API (for the built-in page)
 */
export function termsConfig(apiBase) {
  const url = (process.env.B2B_TERMS_URL || '').trim()
  if (url) return { url, version: (process.env.B2B_TERMS_VERSION || '1').trim() }
  if (!apiBase) return null
  return { url: `${apiBase.replace(/\/$/, '')}/legal/b2b-terms`, version: BUILTIN_TERMS_VERSION }
}

function requireDb() {
  const client = serviceDb()
  if (!client) throw new BillingError(503, 'Payments are not available right now.', 'no_database')
  return client
}

// When b2b-payments.sql isn't applied (isMissingSchema), billing reports itself
// as switched off instead of failing.
const NOT_SET_UP = 'Online payment isn’t switched on yet — contact Atelier support.'

const STORE_COLS = 'store_id, store_name, company_id, status, subscription_plan, credits_balance, trial_ends_at, renewal_at, state, ' +
  'b2b_companies(status, company_name, brand_name, primary_contact, manager_email)'

/** The store row; `noMigration` is true when b2b-payments.sql hasn't been applied. */
async function loadStore(db, storeId) {
  const query = (cols) => db.from('b2b_stores').select(cols).eq('store_id', storeId).maybeSingle()
  let noMigration = false
  let { data, error } = await query(`${STORE_COLS}, topup_credits, activated_at`)
  if (error && isMissingSchema(error)) {
    noMigration = true
    ;({ data, error } = await query(STORE_COLS))
  }
  if (error) throw error
  if (!data) throw new BillingError(404, 'Store not found.', 'unknown_store')
  // Spendable credits from the database (b2b-store-credits.sql); null before that
  // migration. The cancel / pause / reserve columns need store-plan-controls.sql.
  let credits = null
  if (!noMigration) {
    const view = (cols) => db.from('b2b_store_credits').select(cols).eq('store_id', storeId).maybeSingle()
    let { data: c, error: cErr } = await view(`${CREDIT_COLS}, ${CONTROL_COLS}`)
    if (cErr && isMissingSchema(cErr)) ({ data: c, error: cErr } = await view(CREDIT_COLS))
    if (cErr && !isMissingSchema(cErr)) throw cErr
    credits = c ?? null
  }
  return { ...data, topup_credits: data.topup_credits ?? 0, noMigration, credits }
}

const CREDIT_COLS = 'plan_credits, topup_credits, usable_credits'
const CONTROL_COLS = 'paused, paused_at, plan_cancelled_at, held_credits, spendable_credits, reserve_releases_at'

/** A numeric app_settings value (0 included), or the default. */
export function settingNumber(v, fallback) {
  const n = Number(v)
  return v != null && v !== '' && Number.isFinite(n) ? n : fallback
}

async function loadCatalog(db, currentPlanId) {
  const planQuery = (cols) => db.from('b2b_plans').select(cols).eq('active', true).order('price_inr')
  const [plans, packs, current, grace, release] = await Promise.all([
    planQuery('id, name, price_inr, cycle, credits_included, topup_packs')
      .then((r) => (r.error && isMissingSchema(r.error) ? planQuery('id, name, price_inr, cycle, credits_included') : r)),
    db.from('b2b_topup_packs').select('id, credits, price_inr').eq('active', true).order('credits'),
    currentPlanId
      ? db.from('b2b_plans').select('id, name, price_inr, credits_included').eq('id', currentPlanId).maybeSingle()
      : Promise.resolve({ data: null }),
    db.from('app_settings').select('value').eq('key', 'b2b_grace_days').maybeSingle(),
    db.from('app_settings').select('value').eq('key', 'b2b_reserve_release_days').maybeSingle(),
  ])
  if (plans.error) throw plans.error
  if (packs.error && !isMissingSchema(packs.error)) throw packs.error
  return {
    plans: plans.data ?? [],
    packs: packs.error ? [] : packs.data ?? [],
    currentPlan: current.data ?? null,
    // No grace period since b2b-autopay.sql (0); a missing setting means none either.
    graceDays: settingNumber(grace.data?.value, 0),
    releaseDays: Number(release.data?.value) || 3,
  }
}

// ── Top-ups (database/migrations/b2b-topup-rules.sql) ────────────────────────
// The rules live in store_topup_status(); apply_b2b_payment() re-checks them
// when a payment arrives. Here: what the Plan & Credits screen shows, and the
// check before an order is created.

/** The store's top-up state from the database, or null before b2b-topup-rules.sql. */
async function topupStatusOf(db, storeId) {
  const { data, error } = await db.rpc('store_topup_status', { p_store_id: storeId })
  if (error) {
    if (isMissingSchema(error)) return null
    throw error
  }
  return data ?? null
}

const fmtIst = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
const num = (n) => Number(n ?? 0).toLocaleString('en-IN')

export const TOPUPS_NOT_SET_UP = 'Top-ups are being updated — contact Atelier support if you need credits now.'

/** Why the store can't buy a top-up right now (store_topup_status().block), as the store reads it. */
export function topupBlockMessage(t) {
  switch (t?.block) {
    case null: case undefined: return null
    case 'inactive': return 'Your account is on hold — contact Atelier support.'
    case 'no_active_plan': return 'Top-ups can be bought while you have a monthly plan. Choose or renew a plan first.'
    case 'plan_cancelled': return 'Your plan is cancelled, so top-ups are off until you subscribe again. Undo the cancellation to buy them.'
    case 'limit_reached':
      return `You’ve bought ${t.max_per_cycle} top-ups this billing month, the most allowed. You can buy more once your plan renews${t.renewal_at ? ` on ${fmtIst(t.renewal_at)}` : ''}.`
    case 'topup_left': return `Use up your current top-up credits first (${num(t.topup_credits_left)} left).`
    case 'plan_credits_left':
      return `Top-ups open once your plan credits are down to ${t.threshold_pct}% (${num(t.threshold_credits)} of ${num(t.plan_credits_included)}). You have ${num(t.plan_credits_left)} left.`
    default: return 'Top-ups aren’t available right now.'
  }
}

/** "the Pro, Business and Scale plans" */
function planList(names) {
  if (names.length === 0) return null
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `the ${list} plan${names.length === 1 ? '' : 's'}`
}

/**
 * The top-up packs with what the store may buy and why not (pure).
 *   packs    active b2b_topup_packs rows
 *   plans    active b2b_plans rows (with topup_packs)
 *   status   store_topup_status(), or null before the migration
 *   blocked  an account-level refusal that overrides everything
 * Each pack: { ...row, onPlan, availableOn, allowed, reason }. A pack its plan
 * doesn't offer says which plans do; the others share the store's reason.
 */
export function topupOptions({ packs, plans, status, blocked = null }) {
  const shared = blocked ?? (status ? topupBlockMessage(status) : TOPUPS_NOT_SET_UP)
  const onPlanIds = status?.allowed_packs ?? []
  return packs.map((k) => {
    const onPlan = onPlanIds.includes(k.id)
    const availableOn = plans.filter((p) => (p.topup_packs ?? []).includes(k.id)).map((p) => p.name)
    let reason = shared
    if (!blocked && status && !onPlan) {
      reason = availableOn.length ? `Available on ${planList(availableOn)}.` : 'Not available on your plan.'
    }
    return { ...k, onPlan, availableOn, allowed: !reason, reason }
  })
}

/** True when a suspended store was suspended because its plan or trial ran out (not by an admin). */
export async function suspendedByExpiry(db, storeId) {
  const { data, error } = await db.rpc('store_suspended_by_expiry', { p_store_id: storeId })
  if (error) {
    if (isMissingSchema(error)) return false
    throw error
  }
  return data === true
}

const fmtDate = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

/**
 * What this store may buy right now, and why not when it can't. Server-side
 * source of truth — the app only displays it; createB2BOrder re-checks it.
 */
function eligibility(store, catalog, byExpiry, topupStatus, renewalCharge = null) {
  const now = Date.now()
  const company = store.b2b_companies ?? {}
  const renewalAt = store.renewal_at ? new Date(store.renewal_at).getTime() : null
  const activeCycle = !!store.subscription_plan && renewalAt !== null && renewalAt > now

  let blocked = null
  if (company.status === 'inactive' || store.status === 'inactive') blocked = 'Your account is paused — contact Atelier support.'
  else if (store.status === 'suspended' && !byExpiry) blocked = 'Your account is on hold — contact Atelier support.'

  const plans = catalog.plans.map((p) => {
    if (blocked) return { ...p, action: null, allowed: false, reason: blocked }
    if (!activeCycle) return { ...p, action: store.subscription_plan === p.id ? 'renew' : 'choose', allowed: true, reason: null }
    const currentPrice = catalog.currentPlan?.price_inr ?? 0
    if (p.id !== store.subscription_plan && p.price_inr > currentPrice) {
      return { ...p, action: 'upgrade', allowed: true, reason: null }
    }
    const opensAt = renewalAt - RENEW_WINDOW_DAYS * DAY_MS
    const action = p.id === store.subscription_plan ? 'renew' : 'switch'
    // Automatic renewal has already scheduled this cycle's renewal: paying again would charge twice.
    if (renewalCharge && action === 'renew') {
      return { ...p, action, allowed: false, reason: renewalCharge.status === 'paid' ? 'Your plan has already been renewed.' : 'Your plan renews automatically — the payment is already scheduled.' }
    }
    if (now >= opensAt) return { ...p, action, allowed: true, reason: null }
    return {
      ...p, action, allowed: false,
      reason: action === 'renew' ? `You can renew from ${fmtDate(opensAt)}.` : `You can switch to ${p.name} from ${fmtDate(opensAt)}.`,
    }
  })

  // Top-ups: the rules come from the database (store_topup_status).
  const packs = topupOptions({ packs: catalog.packs, plans: catalog.plans, status: topupStatus, blocked })

  return { plans, packs }
}

// The split comes from the b2b_store_credits view (plan credits are 0 once the
// cycle has ended). Before that migration: the raw balance, split as stored.
function balances(store) {
  if (store.credits) {
    const c = store.credits
    return { planCredits: c.plan_credits, topupCredits: c.topup_credits, totalCredits: c.usable_credits }
  }
  const total = store.credits_balance ?? 0
  const topup = Math.min(store.topup_credits ?? 0, total)
  return { planCredits: total - topup, topupCredits: topup, totalCredits: total }
}

async function recentPayments(db, storeId) {
  const { data, error } = await db
    .from('b2b_payments')
    .select('order_id, kind, item_id, item_name, amount_inr, credits, status, created_at, paid_at')
    .eq('store_id', storeId).in('status', ['paid', 'failed', 'review'])
    .order('created_at', { ascending: false }).limit(20)
  if (error) {
    if (isMissingSchema(error)) return []
    throw error
  }
  return data ?? []
}

/** Everything the Plan & Credits screen needs, for the signed-in store. */
export async function billingOverview(storeId, { apiBase } = {}) {
  const db = requireDb()
  const store = await loadStore(db, storeId)
  const { autopayStatus, autopaySummary, autopayRequired } = await import('./autopay.mjs')
  const [catalog, byExpiry, payments, topupStatus, autopayRow, renewalCharge, mandateRequired] = await Promise.all([
    loadCatalog(db, store.subscription_plan),
    store.status === 'suspended' ? suspendedByExpiry(db, storeId) : false,
    store.noMigration ? [] : recentPayments(db, storeId),
    store.noMigration ? null : topupStatusOf(db, storeId),
    store.noMigration ? undefined : autopayStatus(storeId).catch((err) => {
      console.warn(`[Atelier] automatic renewal status of ${storeId} unavailable:`, err?.message)
      return undefined
    }),
    store.noMigration ? null : renewalChargeOf(db, store),
    store.noMigration ? false : autopayRequired(db).catch(() => true),
  ])
  let { plans, packs } = eligibility(store, catalog, byExpiry, topupStatus, renewalCharge)
  if (store.noMigration) {
    plans = plans.map((p) => ({ ...p, allowed: false, reason: NOT_SET_UP }))
    packs = []
  }
  const terms = termsConfig(apiBase)
  const playBilling = await import('./playBilling.mjs')
  const [play, playPlan] = await Promise.all([playBilling.playInfo(), playBilling.playPlanOf(storeId)])
  return {
    enabled: cashfreeConfigured() && !!terms && !store.noMigration,
    // Selling through Google Play in the Android app (lib/playBilling.mjs), and the
    // store's plan when Google Play bills it ({ productId, autoRenewing, expiresAt }).
    play: { ...play, enabled: play.enabled && !!terms && !store.noMigration },
    playPlan,
    // Whether the Android app may send the store to the website to pay (lib/payLink.mjs).
    webCheckout: webCheckoutOn(),
    setup: { cashfree: cashfreeConfigured(), terms: !!terms, database: !store.noMigration },
    mode: cashfreeMode(),
    gstInclusive: false,
    gstRate: GST_RATE,
    renewWindowDays: RENEW_WINDOW_DAYS,
    terms,
    store: {
      planId: store.subscription_plan,
      planName: catalog.currentPlan?.name ?? store.subscription_plan,
      planCreditsIncluded: catalog.currentPlan?.credits_included ?? 0,
      renewalAt: store.renewal_at,
      trialEndsAt: store.trial_ends_at,
      ...balances(store),
    },
    plans: plans.map((p) => ({
      id: p.id, name: p.name, priceInr: p.price_inr, gstInr: withGst(p.price_inr).gst, totalInr: withGst(p.price_inr).total,
      cycle: p.cycle, credits: p.credits_included,
      current: p.id === store.subscription_plan, action: p.action, allowed: p.allowed, reason: p.reason,
      playProductId: playBilling.playProductFor.storePlan(p.id),
    })),
    packs: packs.map((k) => ({
      id: k.id, credits: k.credits, priceInr: k.price_inr, gstInr: withGst(k.price_inr).gst, totalInr: withGst(k.price_inr).total,
      allowed: k.allowed, reason: k.reason, onPlan: k.onPlan, availableOn: k.availableOn,
      playProductId: playBilling.playProductFor.storeTopup(k.id),
    })),
    // The top-up rules for this store (null before b2b-topup-rules.sql).
    topups: topupStatus && {
      open: !topupStatus.block,
      reason: topupBlockMessage(topupStatus),
      thresholdPct: topupStatus.threshold_pct,
      thresholdCredits: topupStatus.threshold_credits,
      planCreditsLeft: topupStatus.plan_credits_left,
      planCreditsIncluded: topupStatus.plan_credits_included,
      topupCreditsLeft: topupStatus.topup_credits_left,
      boughtThisCycle: topupStatus.bought_this_cycle,
      maxPerCycle: topupStatus.max_per_cycle,
    },
    payments: payments.map((x) => ({
      orderId: x.order_id, kind: x.kind, itemName: x.item_name, amountInr: Number(x.amount_inr), credits: x.credits,
      status: x.status, createdAt: x.created_at, paidAt: x.paid_at,
    })),
    controls: controlsOf(store, catalog),
    // Automatic renewal (b2b-autopay.sql, lib/autopay.mjs).
    autopay: autopaySummary({
      row: autopayRow, store,
      planTotal: catalog.currentPlan ? withGst(catalog.currentPlan.price_inr).total : null,
      required: mandateRequired,
    }),
  }
}

/**
 * Whether the store may buy this plan now (the same rules as createB2BOrder).
 * Asked before the mandate for it is set up (autopay.mjs startAutopay), so a
 * store never authorises a mandate for a plan it then can't pay for.
 */
export async function checkPlanPurchase(storeId, planId) {
  const db = requireDb()
  const store = await loadStore(db, storeId)
  if (store.noMigration) throw new BillingError(503, 'Payments are not set up yet.', 'no_migration')
  const catalog = await loadCatalog(db, store.subscription_plan)
  const byExpiry = store.status === 'suspended' ? await suspendedByExpiry(db, storeId) : false
  const { plans } = eligibility(store, catalog, byExpiry, null, await renewalChargeOf(db, store))
  const item = plans.find((p) => p.id === planId)
  if (!item) throw new BillingError(400, 'That option is no longer available.', 'unknown_item')
  if (!item.allowed) throw new BillingError(409, item.reason || 'That option is not available right now.', 'not_allowed')
  return item
}

/** This cycle's automatic renewal charge ({ order_id, status }), if one was raised and hasn't failed. */
async function renewalChargeOf(db, store) {
  if (!store.renewal_at) return null
  const { data, error } = await db.from('b2b_payments').select('order_id, status')
    .eq('store_id', store.store_id).eq('renews_cycle_end', store.renewal_at)
    .not('autopay_subscription_id', 'is', null).in('status', ['created', 'paid', 'review']).limit(1)
  if (error) {
    if (isMissingSchema(error)) return null
    throw error
  }
  return data?.[0] ?? null
}

// ── Cancel, pause and reserve (database/migrations/store-plan-controls.sql) ──
// The rules live in store_plan_control() and consume_store_credit(); this only
// says which buttons to offer and turns the database's refusals into messages.

export const PLAN_CONTROL_ACTIONS = ['cancel', 'undo_cancel', 'pause', 'resume', 'reserve']

/**
 * What the store's plan controls show, or null before store-plan-controls.sql.
 * The can* flags only decide which buttons to offer; the database re-checks.
 */
function controlsOf(store, catalog) {
  const c = store.credits
  if (!c || !('paused' in c)) return null
  const now = Date.now()
  const renewalAt = store.renewal_at ? Date.parse(store.renewal_at) : null
  const activeCycle = !!store.subscription_plan && renewalAt !== null && renewalAt > now
  const inactive = store.status === 'inactive' || store.b2b_companies?.status === 'inactive'
  const cancelled = !!c.plan_cancelled_at
  const reserveOpen = activeCycle && now < renewalAt - catalog.releaseDays * DAY_MS
  return {
    paused: !!c.paused,
    pausedAt: c.paused_at ?? null,
    cancelledAt: c.plan_cancelled_at ?? null,
    /** When a cancelled plan stops (the end of the current cycle). */
    endsAt: cancelled ? store.renewal_at : null,
    reservedCredits: c.held_credits ?? 0,
    spendableCredits: c.spendable_credits ?? 0,
    reserveReleasesAt: c.reserve_releases_at ?? null,
    releaseDays: catalog.releaseDays,
    canCancel: !inactive && activeCycle && !cancelled,
    canUndoCancel: !inactive && activeCycle && cancelled,
    // A store that hasn't bought its first plan has nothing to pause (store_plan_control: not_activated).
    canPause: !inactive && !c.paused && !!store.activated_at,
    canResume: !inactive && !!c.paused,
    canReserve: !inactive && reserveOpen,
    // A reserve holds plan credits only (store-pause-plan-credits.sql).
    reserveMax: Math.max(0, c.plan_credits ?? 0),
  }
}

/** The controls of one store (the owner portal's drawer). null before the migration. */
export async function planControls(storeId) {
  const db = requireDb()
  const store = await loadStore(db, storeId)
  if (store.noMigration) return null
  return controlsOf(store, await loadCatalog(db, store.subscription_plan))
}

const PLAN_CONTROL_ERRORS = {
  bad_action: [400, 'Unknown action.'],
  bad_actor: [400, 'Unknown action.'],
  bad_credits: [400, 'Enter a whole number of credits.'],
  unknown_store: [404, 'Store not found.'],
  inactive: [409, 'This store is deactivated — contact Atelier support.'],
  no_active_plan: [409, 'There’s no paid plan running right now.'],
  plan_ended: [409, 'This plan has already ended — choose a plan to start again.'],
  not_activated: [409, 'This store hasn’t been activated yet.'],
  too_many: [409, 'You can’t reserve more credits than the store has.'],
  release_window: [409, 'It’s too late to reserve credits this cycle — they would unlock straight away.'],
}

/**
 * Cancel / undo a cancellation, pause / resume, or reserve credits (0 releases).
 * @param {{ credits?: number, actor?: 'store'|'owner', actorId?: string|null }} opts
 */
export async function setPlanControl(storeId, action, { credits = null, actor = 'store', actorId = null } = {}) {
  if (!PLAN_CONTROL_ACTIONS.includes(action)) throw new BillingError(400, 'Unknown action.', 'bad_action')
  let n = null
  if (action === 'reserve') {
    n = credits == null || credits === '' ? NaN : Number(credits)
    if (!Number.isInteger(n) || n < 0 || n > 10_000_000) throw new BillingError(400, PLAN_CONTROL_ERRORS.bad_credits[1], 'bad_credits')
  }
  // A plan billed by Google Play is restarted in Google Play, not here.
  const play = await import('./playBilling.mjs')
  if (action === 'undo_cancel' && await play.playPlanCancelledInPlay(storeId)) {
    throw new BillingError(409, 'This plan is billed by Google Play. To keep it, open Google Play → Payments & subscriptions → Subscriptions and resubscribe.', 'play_subscription')
  }
  const { data, error } = await requireDb().rpc('store_plan_control', {
    p_store_id: storeId, p_action: action, p_credits: n, p_actor: actor, p_actor_id: actorId ? String(actorId) : null,
  })
  if (error) {
    if (isMissingSchema(error)) throw new BillingError(503, 'Cancelling, pausing and reserving aren’t switched on yet — contact Atelier support.', 'not_set_up')
    throw error
  }
  if (!data?.ok) {
    const [status, message] = PLAN_CONTROL_ERRORS[data?.error] ?? [409, 'That change isn’t possible right now.']
    throw new BillingError(status, message, data?.error ?? 'refused')
  }
  console.log(`[Atelier] store ${storeId}: ${action}${n != null ? ` ${n}` : ''} by ${actor}`)
  // Cancelling stops automatic renewal: the mandate and any renewal charge not yet debited.
  if (action === 'cancel') {
    const { cancelAutopay } = await import('./autopay.mjs')
    await cancelAutopay(storeId, `plan cancelled by ${actor}`)
    await play.cancelPlayPlan(storeId, `plan cancelled by ${actor}`)
  }
}

// Cashfree needs a 10-digit customer phone; production orders use the
// company's real contact number.
function customerPhone(company) {
  const phone = normalizePhone(company?.primary_contact)
  if (phone) return phone
  if (cashfreeMode() === 'sandbox') return '9999999999'
  throw new BillingError(400, 'Your company has no valid contact phone on file — ask Atelier support to add one before paying.', 'no_phone')
}

/**
 * Create a Cashfree order for a plan or top-up. The item, price and credits are
 * looked up here — the client only names the item and confirms the Terms.
 */
/** The Terms the store must accept, checked against what the app sent. */
export function requireTerms({ acceptTerms, termsVersion, apiBase }) {
  const terms = termsConfig(apiBase)
  if (!terms) throw new BillingError(503, 'Payments are not set up yet.', 'no_terms')
  if (acceptTerms !== true || termsVersion !== terms.version) {
    throw new BillingError(400, 'Please accept the Terms & Conditions to continue.', 'terms_required')
  }
  return terms
}

/** Keep the store's acceptance of the Terms (with the order it was for, if any). */
export async function recordTermsAcceptance(db, { storeId, user, terms, orderId = null, ip, userAgent }) {
  const { error } = await db.from('b2b_terms_acceptances').insert({
    store_id: storeId, user_id: user.id, terms_version: terms.version, terms_url: terms.url, order_id: orderId,
    ip: ip ? String(ip).slice(0, 64) : null, user_agent: userAgent ? String(userAgent).slice(0, 300) : null,
  })
  if (error) throw error
}

/**
 * The plan or top-up pack the store may buy now, with the same rules for every
 * way of paying (Cashfree here, Google Play in lib/playBilling.mjs). Throws a
 * BillingError saying why not.
 * @returns {Promise<{ db, store, item: object }>}  item: the b2b_plans / b2b_topup_packs row
 */
export async function checkB2BPurchase(storeId, kind, itemId) {
  if (kind !== 'plan' && kind !== 'topup') throw new BillingError(400, 'Unknown purchase.', 'bad_kind')
  if (typeof itemId !== 'string' || !itemId) throw new BillingError(400, 'Unknown purchase.', 'bad_item')
  const db = requireDb()
  const store = await loadStore(db, storeId)
  if (store.noMigration) throw new BillingError(503, 'Payments are not set up yet.', 'no_migration')
  const catalog = await loadCatalog(db, store.subscription_plan)
  const byExpiry = store.status === 'suspended' ? await suspendedByExpiry(db, storeId) : false
  const topupStatus = kind === 'topup' ? await topupStatusOf(db, storeId) : null
  const renewalCharge = kind === 'plan' ? await renewalChargeOf(db, store) : null
  const { plans, packs } = eligibility(store, catalog, byExpiry, topupStatus, renewalCharge)

  const item = kind === 'plan' ? plans.find((p) => p.id === itemId) : packs.find((k) => k.id === itemId)
  if (!item) throw new BillingError(400, 'That option is no longer available.', 'unknown_item')
  if (!item.allowed) throw new BillingError(409, item.reason || 'That option is not available right now.', 'not_allowed')
  return { db, store, item, catalog }
}

export async function createB2BOrder({ user, storeId, kind, itemId, acceptTerms, termsVersion, platform, apiBase, appBase, ip, userAgent, externalTransactionToken = null, os = null, returnPath = '/store/plan' }) {
  if (!cashfreeConfigured()) throw new BillingError(503, 'Payments are not set up yet.', 'not_configured')
  const terms = requireTerms({ acceptTerms, termsVersion, apiBase })
  // The Android app pays with Cashfree only after the store chose it on Google
  // Play's choice screen (lib/alternativeBilling.mjs); otherwise it uses Google Play.
  const { checkAppCashfree } = await import('./alternativeBilling.mjs')
  checkAppCashfree({ os, platform, externalTransactionToken })
  const { db, store, item } = await checkB2BPurchase(storeId, kind, itemId)
  // A plan that renews through Google Play must not also be paid here.
  const { playPlanRenewing } = await import('./playBilling.mjs')
  if (kind === 'plan' && await playPlanRenewing(storeId)) {
    throw new BillingError(409, 'Your plan renews through Google Play. Change it in the Atelier app on your Android tablet, or cancel it in Google Play first.', 'play_subscription')
  }

  const { base, gst, total: amount } = withGst(item.price_inr)
  // Plans renew automatically: the mandate is authorised before the first payment.
  if (kind === 'plan') {
    const { requireMandateFor } = await import('./autopay.mjs')
    await requireMandateFor(db, storeId, amount)
  }
  const credits = kind === 'plan' ? item.credits_included : item.credits
  const itemName = kind === 'plan' ? `${item.name} plan (monthly)` : `${item.credits.toLocaleString('en-IN')} top-up credits`
  const phone = customerPhone(store.b2b_companies)
  const orderId = `b2b_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`

  // Record the order and the Terms acceptance BEFORE Cashfree knows about it, so
  // a payment can never arrive for an order we have no row for.
  const { error: payErr } = await db.from('b2b_payments').insert({
    order_id: orderId, store_id: storeId, company_id: store.company_id, user_id: user.id,
    kind, item_id: itemId, item_name: itemName, amount_inr: amount, base_amount_inr: base, gst_inr: gst,
    credits, terms_version: terms.version,
  })
  if (payErr) throw payErr
  await recordTermsAcceptance(db, { storeId, user, terms, orderId, ip, userAgent })
  if (externalTransactionToken) {
    const { recordChoice } = await import('./alternativeBilling.mjs')
    await recordChoice({
      token: externalTransactionToken, orderId, itemKind: kind === 'plan' ? 'store_plan' : 'store_topup', itemId,
      userId: user.id, storeId, preTaxInr: base, taxInr: gst, state: store.state,
    })
  }

  // The iPad / phone app pays on the web app's /pay pages, so Cashfree only has to
  // whitelist the web app's domain. Without APP_PUBLIC_URL (local dev) it falls
  // back to the API's own /pay/b2b pages (routes/b2b.mjs), kept for older builds.
  const webBase = (process.env.APP_PUBLIC_URL || '').replace(/\/$/, '')
  const returnUrl = platform === 'web'
    ? `${appBase}${returnPath}?order_id={order_id}`
    : webBase
      ? `${webBase}/pay/return?order_id={order_id}`
      : `${apiBase}/pay/b2b/return?order_id={order_id}`
  const notifyUrl = process.env.API_PUBLIC_URL ? `${process.env.API_PUBLIC_URL}/api/payments/webhook` : undefined

  let order
  try {
    order = await createOrder({
      orderId, amount, currency: 'INR',
      customerId: storeId, customerEmail: user.email, customerPhone: phone,
      returnUrl, notifyUrl, orderNote: `Atelier B2B — ${itemName}`,
    })
  } catch (err) {
    await db.from('b2b_payments').update({ status: 'failed', result: { error: err.message } }).eq('order_id', orderId)
    throw err
  }
  await db.from('b2b_payments').update({ cf_order_id: order.cfOrderId ?? null }).eq('order_id', orderId)

  console.log(`[Atelier] b2b order ${orderId}: store ${storeId} ${kind} ${itemId} ₹${base} + GST ₹${gst} = ₹${amount} → +${credits} (${cashfreeMode()})`)
  const session = encodeURIComponent(order.paymentSessionId ?? '')
  const checkoutUrl = platform === 'web'
    ? null
    : webBase
      ? `${webBase}/pay/checkout?session=${session}&mode=${cashfreeMode()}`
      : `${apiBase}/pay/b2b/checkout?session=${session}`
  return { orderId, paymentSessionId: order.paymentSessionId, mode: cashfreeMode(), amountInr: amount, baseAmountInr: base, gstInr: gst, credits, itemName, checkoutUrl }
}

/**
 * Ask Cashfree (server-to-server) whether an order is paid and, if it is and
 * the amount matches, apply it. Safe to call any number of times.
 * @param {{ storeId?: string }} opts  storeId: reject orders of another store.
 */
const PAY_COLS = 'order_id, store_id, kind, amount_inr, status, result, autopay_subscription_id, renews_cycle_end'

export async function verifyAndApplyB2BOrder(orderId, { storeId } = {}) {
  const db = requireDb()
  return applyVerified(db, orderId, { storeId })
}

async function applyVerified(db, orderId, { storeId }) {
  const { data: pay, error } = await db
    .from('b2b_payments').select(PAY_COLS).eq('order_id', orderId).maybeSingle()
  if (error) {
    if (isMissingSchema(error)) throw new BillingError(404, 'Order not found.', 'unknown_order')
    throw error
  }
  if (!pay) throw new BillingError(404, 'Order not found.', 'unknown_order')
  if (storeId && pay.store_id !== storeId) throw new BillingError(403, 'This order belongs to another store.', 'not_yours')
  if (pay.status === 'paid') return { status: 'paid', result: pay.result }
  // Held for Atelier to check by hand — don't re-fetch or re-log it every poll.
  if (pay.status === 'review') return { status: 'review', result: null }
  // A Google Play order (lib/playBilling.mjs) is applied when Google confirms it;
  // Cashfree has never heard of it.
  if (isPlayOrderId(orderId)) return { status: pay.status === 'created' ? 'pending' : pay.status, result: pay.result ?? null }
  if (pay.autopay_subscription_id) return applyRenewalCharge(db, pay)

  const order = await getOrder(orderId)
  const cfStatus = String(order.orderStatus || '').toUpperCase()
  if (cfStatus === 'PAID') {
    const currency = String(order.raw?.order_currency || 'INR').toUpperCase()
    if (paise(order.orderAmount) !== paise(pay.amount_inr) || currency !== 'INR') {
      // Never grant on a mismatch — hold it for manual review instead.
      console.error(`[Atelier] b2b order ${orderId}: AMOUNT MISMATCH paid=${order.orderAmount} ${currency} expected=${pay.amount_inr} INR — held for review`)
      const result = { error: 'amount_mismatch', paid: order.orderAmount, currency }
      const { error: holdErr } = await db.from('b2b_payments')
        .update({ status: 'review', result }).eq('order_id', orderId).eq('status', 'created')
      if (holdErr) {
        // Older b2b-payments.sql without the 'review' status: keep the evidence at least.
        await db.from('b2b_payments').update({ result }).eq('order_id', orderId)
      }
      return { status: 'review', result: null }
    }
    const r = await applyPaid(db, orderId)
    // A plan paid by hand starts a new cycle: a renewal charge already raised
    // by automatic renewal would then charge twice, so it is cancelled.
    if (r.status === 'paid' && pay.kind === 'plan') {
      const { cancelPendingCharges } = await import('./autopay.mjs')
      await cancelPendingCharges(pay.store_id, { why: 'renewed_by_hand' }).catch((err) =>
        console.warn(`[Atelier] b2b order ${orderId}: cancelling the automatic renewal charge failed:`, err?.message))
    }
    return r
  }
  if (cfStatus === 'EXPIRED' || cfStatus === 'TERMINATED') {
    await db.from('b2b_payments').update({ status: 'failed' }).eq('order_id', orderId).eq('status', 'created')
    return { status: 'failed', result: null }
  }
  return { status: 'pending', result: null }
}

/** Store orders paid through Google Play: b2b_gp_<Google order id> (lib/playBilling.mjs). */
export const isPlayOrderId = (orderId) => typeof orderId === 'string' && orderId.startsWith('b2b_gp_')

/** apply_b2b_payment() for an order Google Play confirmed (lib/playBilling.mjs). */
export async function applyB2BPayment(orderId) {
  return applyPaid(requireDb(), orderId)
}

/** apply_b2b_payment() for an order Cashfree confirmed paid (amount already checked). */
async function applyPaid(db, orderId) {
  const { data, error: applyErr } = await db.rpc('apply_b2b_payment', { p_order_id: orderId })
  if (applyErr) throw applyErr
  if (data?.held) {
    console.error(`[Atelier] b2b order ${orderId}: PAID but held for review`, JSON.stringify(data.result))
    return { status: 'review', result: null }
  }
  if (data?.applied) {
    console.log(`[Atelier] b2b order ${orderId}: applied`, JSON.stringify(data.result))
    onStorePaid(orderId) // the owner's feed: "Store A bought …"
    storePaidNotice(orderId) // the store's own feed: "Plus plan is active"
    // Paid with Cashfree after choosing it on Google Play's choice screen (or a
    // renewal of such a plan): reported to Google (lib/alternativeBilling.mjs).
    if (!isPlayOrderId(orderId)) {
      import('./alternativeBilling.mjs').then((m) => m.onStoreOrderPaid(orderId)).catch((err) =>
        console.error(`[Atelier] b2b order ${orderId}: Google reporting step failed:`, err?.message))
    }
  }
  return { status: 'paid', result: data?.result ?? null }
}

/** Hold a paid order for Atelier to check (and refund) by hand. */
async function holdForReview(db, orderId, result) {
  const { error } = await db.from('b2b_payments').update({ status: 'review', result }).eq('order_id', orderId).eq('status', 'created')
  if (error) throw error
  return { status: 'review', result: null }
}

/**
 * An automatic renewal charge (lib/autopay.mjs): ask Cashfree whether it was
 * debited and, if it was and the amount matches, apply it as a plan payment.
 * A charge for a cycle the store has since renewed another way is held for a
 * refund instead of starting yet another cycle.
 */
async function applyRenewalCharge(db, pay) {
  const charge = await getSubscriptionPayment(pay.autopay_subscription_id, pay.order_id)
  if (charge.status === 'SUCCESS') {
    if (paise(charge.amount) !== paise(pay.amount_inr)) {
      console.error(`[Atelier] b2b renewal ${pay.order_id}: AMOUNT MISMATCH paid=${charge.amount} expected=${pay.amount_inr} — held for review`)
      return holdForReview(db, pay.order_id, { error: 'amount_mismatch', paid: charge.amount, currency: 'INR' })
    }
    const { data: store, error } = await db.from('b2b_stores').select('renewal_at').eq('store_id', pay.store_id).maybeSingle()
    if (error) throw error
    const current = store?.renewal_at ? Date.parse(store.renewal_at) : null
    const renews = pay.renews_cycle_end ? Date.parse(pay.renews_cycle_end) : null
    if (current && renews && current !== renews && current > Date.now()) {
      console.error(`[Atelier] b2b renewal ${pay.order_id}: the store already started another cycle — held for a refund`)
      return holdForReview(db, pay.order_id, { error: 'cycle_changed', renews_cycle_end: pay.renews_cycle_end })
    }
    return applyPaid(db, pay.order_id)
  }
  if (charge.status === 'FAILED' || charge.status === 'CANCELLED') {
    await db.from('b2b_payments').update({ status: 'failed', result: { error: charge.failureReason ?? charge.status.toLowerCase() } })
      .eq('order_id', pay.order_id).eq('status', 'created')
    return { status: 'failed', result: null }
  }
  return { status: 'pending', result: null }
}

export const isB2BOrderId = (orderId) => typeof orderId === 'string' && orderId.startsWith('b2b_')

/**
 * Keep how a store paid (from the Cashfree webhook's payment object) for the
 * owner's payment history: the method group and, for cards, the last 4 digits
 * only. Best-effort; never throws.
 */
export async function recordPaymentMethod(orderId, payment) {
  const db = serviceDb()
  if (!db || !isB2BOrderId(orderId) || !payment) return
  const group = typeof payment.payment_group === 'string' ? payment.payment_group.slice(0, 40) : null
  const card = payment.payment_method?.card?.card_number
  const last4 = typeof card === 'string' && /\d{4}$/.test(card) ? card.slice(-4) : null
  if (!group && !last4) return
  try {
    const { error } = await db.from('b2b_payments')
      .update({ payment_method: group, method_last4: last4 }).eq('order_id', orderId)
    if (error && !isMissingSchema(error)) throw error
  } catch (err) {
    console.warn('[Atelier] recording the payment method failed:', err?.message)
  }
}
