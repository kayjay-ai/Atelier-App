import path from 'path'
import { fileURLToPath } from 'url'
import { serviceDb, isMissingSchema } from '../lib/db.mjs'
import { cashfreeConfigured } from '../lib/cashfree.mjs'
import { kindOf } from '../lib/payments.mjs'
import { ownerSweep } from '../lib/ownerNotify.mjs'
import { storeSweep } from '../lib/storeNotify.mjs'
import { cancelOrphanMandates } from '../lib/autopay.mjs'
import { reconcilePlay } from '../lib/playBilling.mjs'
import { reportDue } from '../lib/alternativeBilling.mjs'

// =============================================================================
// Payment safety net. A paid order is normally applied by Cashfree's webhook or
// by the app's status check right after checkout. If both are missed (webhook
// down AND the customer closed the tab), the order would stay 'created' while
// the customer was charged. This asks Cashfree about every recent unfinished
// order and applies the paid ones, with the same idempotent verifyAndApply the
// webhook uses, so running it any number of times never double-grants.
//
// Runs every 30 minutes from cron (`npm run job:reconcile`, deploy/droplet) and
// as a step of the daily job.
// =============================================================================

const MIN_AGE_MS = 10 * 60_000          // leave fresh checkouts to the webhook / app
const MAX_AGE_MS = 3 * 24 * 60 * 60_000 // Cashfree orders expire well before this
// Automatic renewal charges are raised up to 3 days ahead and a bank mandate
// (eNACH) takes a few days to settle, so they are followed for longer.
const RENEWAL_MAX_AGE_MS = 12 * 24 * 60 * 60_000

async function unfinishedOrderIds(db) {
  const from = new Date(Date.now() - MAX_AGE_MS).toISOString()
  const to = new Date(Date.now() - MIN_AGE_MS).toISOString()
  const renewalsFrom = new Date(Date.now() - RENEWAL_MAX_AGE_MS).toISOString()
  const [b2b, b2c, renewals] = await Promise.all([
    db.from('b2b_payments').select('order_id').eq('status', 'created').gte('created_at', from).lte('created_at', to).limit(200),
    db.from('purchases').select('cashfree_order_id').eq('status', 'created').gte('created_at', from).lte('created_at', to).limit(200),
    db.from('b2b_payments').select('order_id').eq('status', 'created').not('autopay_subscription_id', 'is', null)
      .gte('created_at', renewalsFrom).lt('created_at', from).limit(200),
  ])
  if (b2b.error) throw b2b.error
  if (b2c.error) throw b2c.error
  // Before b2b-autopay.sql there are no renewal charges to follow.
  if (renewals.error && !isMissingSchema(renewals.error)) throw renewals.error
  return [
    ...(b2b.data ?? []).map((r) => r.order_id),
    ...(renewals.error ? [] : renewals.data ?? []).map((r) => r.order_id),
    ...(b2c.data ?? []).map((r) => r.cashfree_order_id),
  ].filter(Boolean)
}

/** @returns {Promise<{ checked: number, applied: number, failed: number, skipped?: boolean }>} */
export async function reconcilePayments() {
  const db = serviceDb()
  if (!db || !cashfreeConfigured()) return { checked: 0, applied: 0, failed: 0, skipped: true }
  const ids = await unfinishedOrderIds(db)
  let applied = 0
  let failed = 0
  for (const orderId of ids) {
    const kind = kindOf(orderId)
    if (!kind) continue
    try {
      const r = await kind.verifyAndApply(orderId)
      if (r?.granted || (kind.name === 'storeBilling' && r?.status === 'paid')) {
        applied++
        console.log(`[Atelier] reconcile: applied paid order ${orderId}`)
      }
    } catch (err) {
      failed++
      console.warn(`[Atelier] reconcile: ${orderId} not checked: ${err?.message}`)
    }
  }
  return { checked: ids.length, applied, failed }
}

// `npm run job:reconcile` (from the repo root). Loads .env only when run as a
// script: importing this module (jobs/daily.mjs) must not change the environment.
// The same 30-minute run also posts the owner portal's timed notifications
// (expired invites, low credits, ended packages, new devices — lib/ownerNotify.mjs)
// and the store app's (folders about to be deleted, trial / plan ending — lib/storeNotify.mjs),
// and cancels the Cashfree mandates of deleted stores (lib/autopay.mjs cancelOrphanMandates).
if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  import('dotenv/config')
    .then(async () => {
      const r = await reconcilePayments()
      console.log('[Atelier] reconcile finished:', JSON.stringify(r))
      // Google Play: missed renewals / pending purchases, and Cashfree payments made
      // after Google's choice screen that still have to be reported to Google (24 hours).
      const play = await reconcilePlay().catch((err) => ({ error: err?.message ?? String(err) }))
      console.log('[Atelier] google play check finished:', JSON.stringify(play))
      const reported = await reportDue().catch((err) => ({ error: err?.message ?? String(err) }))
      console.log('[Atelier] google play reporting finished:', JSON.stringify(reported))
      const orphans = await cancelOrphanMandates().catch((err) => ({ error: err?.message ?? String(err) }))
      console.log('[Atelier] deleted stores\' mandates:', JSON.stringify(orphans))
      const owner = await ownerSweep().catch((err) => ({ error: err?.message ?? String(err) }))
      console.log('[Atelier] owner sweep finished:', JSON.stringify(owner))
      const store = await storeSweep().catch((err) => ({ error: err?.message ?? String(err) }))
      console.log('[Atelier] store sweep finished:', JSON.stringify(store))
      process.exit(r.failed || play.error || reported.error || orphans.error || owner.error || store.error ? 1 : 0)
    })
    .catch((err) => { console.error(err); process.exit(1) })
}
