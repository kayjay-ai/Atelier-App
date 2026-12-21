import { FREE_CREDITS, PRICING, purchaseFor } from './pricing.mjs'
import { serviceDb, isMissingSchema } from './db.mjs'
import { getUserFromToken } from './auth.mjs'

/** One-time free credit allowance for a new account (see pricing.mjs). */
export const FREE_TRYON_LIMIT = FREE_CREDITS

/** True when the database is configured — otherwise gating is disabled (local dev). */
export function membershipEnabled() {
  return !!serviceDb()
}

function extractBearer(req) {
  const header = req.headers?.authorization || req.headers?.Authorization || ''
  const m = /^Bearer\s+(.+)$/i.exec(header)
  return m ? m[1].trim() : null
}

// One token check per request: several handlers (company gate, try-on, the
// activity log) ask for the same user.
const userCache = new WeakMap()

/** Verify a Cognito access token and return the account (or null): { id, email, phone, session_id }. */
export function getUserFromRequest(req) {
  if (req && typeof req === 'object') {
    if (!userCache.has(req)) userCache.set(req, verifyUser(req))
    return userCache.get(req)
  }
  return verifyUser(req)
}

async function verifyUser(req) {
  const token = extractBearer(req)
  if (!token) return null
  if (!serviceDb()) return null
  try {
    return await getUserFromToken(token)
  } catch (err) {
    console.warn('[Atelier] token check failed:', err?.message)
    return null
  }
}

function shape(row) {
  // `memberships.plan` is the SINGLE SOURCE OF TRUTH for premium — the admin portal
  // writes plan='premium' here (set-plan). plan is also set to a purchase type by
  // add_credits. Premium = unlimited (bypasses the credit balance); otherwise the
  // credit-purchase model applies and the balance gates & displays.
  const plan = row?.plan ?? null
  const isPremium = plan === 'premium'
  const creditsBalance = row?.credits_balance ?? FREE_CREDITS
  const paused = !!row?.paused_at
  return {
    plan,
    isPremium,
    creditsBalance,
    freeCreditsUsed: !!row?.free_credits_used,
    // legacy field kept for older clients; premium is effectively unlimited.
    remaining: isPremium ? null : creditsBalance,
    // Cancel and pause (supabase/migrations/member-plan-controls.sql).
    /** Paused: AI features are off; credits left expire if still paused when the month ends. */
    paused,
    pausedAt: row?.paused_at ?? null,
    /** When the credits left expire if the account is still paused (India time). */
    creditsExpireAt: paused ? nextMonthStartIst() : null,
    /** Cancelled: buying credits is off until undone. Credits already bought stay. */
    cancelledAt: row?.cancelled_at ?? null,
  }
}

const IST_MS = 5.5 * 3_600_000
/** The first moment of next calendar month in India time (the database's ist_month_start rule). */
export function nextMonthStartIst(now = Date.now()) {
  const ist = new Date(now + IST_MS)
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 1) - IST_MS).toISOString()
}

// Columns added by supabase/migrations/credit-packs.sql. If that migration hasn't
// run, selecting them errors — degrade so nothing crashes.
const CREDIT_COLS = 'plan, credits_balance, free_credits_used'
const isMissingCreditCol = (msg) => !!msg && /credits_balance|free_credits_used|column .* does not exist|schema cache/i.test(msg)

/**
 * Read a user's current credit balance. Falls back to the free default if missing.
 * withExpiry: also say which credits expire next (`expiring`), for screens that show it.
 */
export async function getMembership(userId, { withExpiry = false } = {}) {
  const admin = serviceDb()
  if (!admin) return null
  const read = (cols) => admin.from('memberships').select(cols).eq('user_id', userId).maybeSingle()
  // The cancel / pause columns need member-plan-controls.sql; without them, read the rest.
  let { data, error } = await read(`${CREDIT_COLS}, paused_at, cancelled_at`)
  if (error && isMissingSchema(error)) ({ data, error } = await read(CREDIT_COLS))
  if (error && isMissingCreditCol(error.message)) {
    // Migration not applied yet — report the free default rather than erroring.
    return shape({ plan: null, credits_balance: FREE_CREDITS })
  }
  if (error) throw error
  if (!data) return shape({ plan: null, credits_balance: FREE_CREDITS })
  const m = shape(data)
  return withExpiry ? { ...m, expiring: await nextExpiry(admin, userId, data.credits_balance) } : m
}

/**
 * The next credits to expire (member-credit-expiry.sql): packs expire 90 days
 * after they're bought. { credits, at } for the first-expiring pack that still
 * has credits, or null (nothing expires, or the migration isn't applied).
 */
async function nextExpiry(admin, userId, balance) {
  const { data, error } = await admin.from('member_credit_lots').select('remaining, expires_at')
    .eq('user_id', userId).is('expired_at', null).gt('remaining', 0).gt('expires_at', new Date().toISOString())
    .order('expires_at', { ascending: true }).limit(1)
  if (error) {
    if (!isMissingSchema(error)) console.warn('[Atelier] credit expiry lookup failed:', error.message)
    return null
  }
  const lot = data?.[0]
  if (!lot) return null
  const credits = Math.min(lot.remaining, Math.max(0, balance ?? 0))
  return credits > 0 ? { credits, at: lot.expires_at } : null
}

/** Atomically spend one credit. Returns { allowed, membership }. */
export async function reserveTryOn(userId) {
  const admin = serviceDb()
  if (!admin) return { allowed: true, membership: null }
  // Premium (admin-granted, plan='premium') is unlimited — never consume a credit
  // or block, regardless of credits_balance. plan is the source of truth.
  // A paused account (premium too) is refused before anything is spent.
  const current = await getMembership(userId)
  if (current?.paused) return { allowed: false, paused: true, membership: current }
  if (current?.isPremium) return { allowed: true, membership: current }
  const { data, error } = await admin.rpc('consume_tryon', { p_user_id: userId })
  if (error) throw error
  return {
    allowed: !!data?.allowed,
    membership: shape({ plan: data?.plan, credits_balance: data?.credits_balance }),
  }
}

// ── Cancel and pause (supabase/migrations/member-plan-controls.sql) ─────────

export const MEMBER_CONTROL_ACTIONS = ['cancel', 'undo_cancel', 'pause', 'resume']

/** A refusal the route sends as it is (status + message). */
export class MemberControlError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Cancel (buying off) or undo it; pause the account or resume it. Resuming
 * after a month ended while paused expires the credits left (`expired`).
 * @returns {Promise<{ expired: number, membership: object|null }>}
 */
export async function setMemberControl(userId, action) {
  if (!MEMBER_CONTROL_ACTIONS.includes(action)) throw new MemberControlError(400, 'Unknown action.')
  const admin = serviceDb()
  if (!admin) throw new MemberControlError(503, 'This isn’t available right now.')
  const { data, error } = await admin.rpc('member_plan_control', { p_user_id: userId, p_action: action })
  if (error) {
    if (isMissingSchema(error)) throw new MemberControlError(503, 'Cancelling and pausing aren’t switched on yet — contact Atelier support.')
    throw error
  }
  if (!data?.ok) {
    throw new MemberControlError(data?.error === 'no_account' ? 404 : 400,
      data?.error === 'no_account' ? 'Your account couldn’t be found — sign in again.' : 'Unknown action.')
  }
  console.log(`[Atelier] member ${userId}: ${action}${data.expired ? ` (${data.expired} credits expired)` : ''}`)
  return { expired: Number(data.expired) || 0, membership: await getMembership(userId) }
}

/** Return a reserved try-on (used when generation ultimately fails). */
export async function refundTryOn(userId) {
  const admin = serviceDb()
  if (!admin) return
  try {
    await admin.rpc('refund_tryon', { p_user_id: userId })
  } catch (err) {
    console.warn('[Atelier] refundTryOn failed:', err?.message)
  }
}


// ── Cashfree credit purchases (service-role only) ────────────────────────────

/**
 * Record an order (status 'created') in `purchases` BEFORE Cashfree hears of it,
 * so a payment can never arrive for an order we have no row for. This ties the
 * Cashfree order to the user + the exact credits to grant, and is the idempotency
 * ledger: cashfree_order_id is unique and apply_purchase() grants at most once.
 */
export async function createPurchase(userId, { orderId, type, amountInr, credits }) {
  const admin = serviceDb()
  if (!admin) return
  const { error } = await admin.from('purchases').insert({
    user_id: userId,
    type,
    amount_inr: amountInr,
    credits_granted: credits,
    cashfree_order_id: orderId,
    status: 'created',
  })
  if (error) throw error
}

/**
 * An order that can no longer be paid: Cashfree never opened it (no payment
 * session reached the shopper), or it EXPIRED / was TERMINATED unpaid. Marked
 * 'failed' so the reconcile job stops asking about it. Before apply-purchase.sql
 * there is no 'failed' status: an order Cashfree never opened is then deleted
 * (nothing can be paid on it), and an expired one is left as it is.
 * Best-effort; never throws.
 */
export async function markPurchaseFailed(orderId, { neverOpened = false } = {}) {
  const admin = serviceDb()
  if (!admin) return
  try {
    const { error } = await admin.from('purchases').update({ status: 'failed' })
      .eq('cashfree_order_id', orderId).eq('status', 'created')
    if (!error) return
    if (neverOpened) {
      await admin.from('purchases').delete().eq('cashfree_order_id', orderId).eq('status', 'created')
    }
  } catch (err) {
    console.warn(`[Atelier] purchases: could not close order ${orderId}:`, err?.message)
  }
}

/** Who does this order belong to? Used by webhook + status to map order → user. */
export async function getPurchaseUser(orderId) {
  const admin = serviceDb()
  if (!admin) return null
  const { data, error } = await admin
    .from('purchases')
    .select('user_id, status, type, credits_granted')
    .eq('cashfree_order_id', orderId)
    .maybeSingle()
  if (error) throw error
  return data ?? null
}

// Hold a paid order for a person to check (Cashfree dashboard), with the reason.
// Needs apply-purchase.sql for the 'review' status; before it, only the log has it.
async function holdForReview(admin, orderId, result) {
  const { error } = await admin.from('purchases').update({ status: 'review', result })
    .eq('cashfree_order_id', orderId).in('status', ['created', 'failed'])
  if (error && !isMissingSchema(error) && error.code !== '23514') {
    console.warn(`[Atelier] purchases: could not hold order ${orderId} for review:`, error.message)
  }
}

/**
 * Grant credits for an order Cashfree has confirmed PAID (server to server).
 * Idempotent: apply_purchase() checks the amount, flips the row to 'paid' and
 * adds the credits in ONE transaction under a row lock, so the webhook, the
 * app's status check and the reconcile job can all call this and only the first
 * grants. A mismatch is held as 'review', never granted.
 *
 * @param {{ paidAmount?: number|string, currency?: string }} paid  what Cashfree reported
 * @returns {Promise<{ granted: boolean, userId: string|null, membership: object|null, review?: boolean }>}
 */
export async function grantCredits(orderId, { paidAmount, currency = 'INR' } = {}) {
  const admin = serviceDb()
  if (!admin) return { granted: false, userId: null, membership: null }

  // The credits must not exceed what the pack gives (built-in or admin price):
  // guards rows written before lock-down-purchases.sql, when a client could edit
  // its own row. Every row since is written by this server.
  const pending = await getPurchaseUser(orderId)
  if (pending && (pending.status === 'created' || pending.status === 'failed')) {
    const pack = await purchaseFor(pending.type)
    const most = Math.max(PRICING[pending.type]?.credits ?? 0, pack?.credits ?? 0)
    if (pending.credits_granted > most) {
      console.error(`[Atelier] grantCredits: order ${orderId} credits ${pending.credits_granted} exceed pack ${pending.type} (${most}) — held for review`)
      await holdForReview(admin, orderId, { error: 'credits_exceed_pack', credits: pending.credits_granted, pack: most })
      return { granted: false, userId: pending.user_id, membership: null, review: true }
    }
  }

  const amount = Number(paidAmount)
  const { data, error } = await admin.rpc('apply_purchase', {
    p_order_id: orderId,
    p_paid_amount: Number.isFinite(amount) ? amount : null,
    p_currency: String(currency || 'INR').toUpperCase(),
  })
  if (error) {
    if (isMissingSchema(error)) return grantCreditsTwoStep(admin, orderId, { paidAmount, currency }, pending)
    throw error
  }

  const userId = data?.user_id ?? null
  if (data?.applied) {
    console.log(`[Atelier] grantCredits: +${data.credits} credits to ${userId} for order ${orderId}`)
    return { granted: true, userId, membership: await getMembership(userId) }
  }
  if (data?.held) {
    console.error(`[Atelier] grantCredits: order ${orderId} PAID but held for review (${data.reason}) paid=${paidAmount} ${currency}`)
    return { granted: false, userId, membership: null, review: true }
  }
  if (data?.reason === 'no_user') {
    // The account was deleted after ordering (keep-payment-records.sql keeps the
    // order with no user): nobody to credit. Recorded as paid; refund by hand.
    console.error(`[Atelier] grantCredits: order ${orderId} was paid but its account no longer exists — refund it from the Cashfree dashboard`)
    return { granted: false, userId: null, membership: null, review: true }
  }
  return { granted: false, userId, membership: userId ? await getMembership(userId) : null }
}

/**
 * The grant before apply-purchase.sql: check the amount here, flip the row,
 * then add the credits. Two steps, so if adding fails the flip is undone and
 * the next webhook retry, status check or reconcile run grants again.
 */
async function grantCreditsTwoStep(admin, orderId, { paidAmount, currency }, pending) {
  if (pending && pending.status !== 'paid') {
    const { data: row, error: rowErr } = await admin
      .from('purchases').select('amount_inr').eq('cashfree_order_id', orderId).maybeSingle()
    if (rowErr) throw rowErr
    const paise = (n) => Math.round(Number(n) * 100)
    if (!Number.isFinite(Number(paidAmount)) || paise(paidAmount) !== paise(row?.amount_inr) ||
        String(currency || 'INR').toUpperCase() !== 'INR') {
      console.error(`[Atelier] grantCredits: order ${orderId} AMOUNT MISMATCH paid=${paidAmount} ${currency} expected=${row?.amount_inr} INR — not granted`)
      return { granted: false, userId: pending.user_id, membership: null, review: true }
    }
  }

  const { data: rows, error } = await admin
    .from('purchases')
    .update({ status: 'paid', paid_at: new Date().toISOString() })
    .eq('cashfree_order_id', orderId)
    .eq('status', 'created')
    .select('user_id, credits_granted, type')
  if (error) throw error

  if (!rows || rows.length === 0) {
    // Already paid (idempotent no-op) or unknown order. Return current balance if we can.
    const existing = await getPurchaseUser(orderId)
    console.log(`[Atelier] grantCredits: order ${orderId} not newly granted (already paid or unknown).`)
    return { granted: false, userId: existing?.user_id ?? null, membership: existing?.user_id ? await getMembership(existing.user_id) : null }
  }

  const row = rows[0]
  if (!row.user_id) {
    console.error(`[Atelier] grantCredits: order ${orderId} was paid but its account no longer exists — refund it from the Cashfree dashboard`)
    return { granted: false, userId: null, membership: null, review: true }
  }
  const { error: addErr } = await admin.rpc('add_credits', {
    p_user_id: row.user_id,
    p_amount: row.credits_granted,
    p_plan: row.type,
  })
  if (addErr) {
    // Undo the flip so a retry grants; if even this fails, the log has the order.
    const { error: undoErr } = await admin.from('purchases').update({ status: 'created', paid_at: null })
      .eq('cashfree_order_id', orderId).eq('status', 'paid')
    if (undoErr) console.error(`[Atelier] grantCredits: order ${orderId} PAID, credits NOT added and could not be retried — add ${row.credits_granted} credits to ${row.user_id} by hand`)
    throw addErr
  }

  console.log(`[Atelier] grantCredits: +${row.credits_granted} credits to ${row.user_id} for order ${orderId} (${row.type})`)
  return { granted: true, userId: row.user_id, membership: await getMembership(row.user_id) }
}
