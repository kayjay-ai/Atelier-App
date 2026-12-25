import { serviceDb, isMissingSchema } from './db.mjs'

// =============================================================================
// The store app's Notifications tab (database/migrations/store-notifications.sql).
//
// The feed merges two sources, newest first:
//   • b2b_store_notifications: events this API posts for one store, when they
//     happen (payments, a new device) or from the periodic sweep (customer
//     folders about to be deleted, the trial ending, the plan or trial over);
//   • the store's 'tablet' messages in public.notifications: credit and plan
//     reminders from the daily job (lib/notify.mjs) and messages from Atelier's
//     admin. Of the automatic reminders only the newest of each kind is shown,
//     so a store low on credits for a week sees one item, not seven.
// Items are kept 60 days. Read state is per store (all its devices share it).
// Nothing here throws into a payment or sign-in: event helpers log and move on.
// =============================================================================

export const STORE_CATEGORIES = ['credits', 'plan', 'payments', 'customers', 'devices', 'messages']
const FEED_DAYS = 60
const MAX_ITEMS = 100
const DAY_MS = 86_400_000

const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const count = (n) => Number(n).toLocaleString('en-IN')

/**
 * Post one item to a store's feed. Never throws.
 * @param {object} n
 * @param {string} n.storeId
 * @param {'credits'|'plan'|'payments'|'customers'|'devices'|'messages'} n.category
 * @param {string} n.title
 * @param {string} n.body
 * @param {object} [n.link]      { screen: 'tryon'|'customers'|'customer'|'plan'|'company', folderId? } or { url: 'https://…' }
 * @param {string} [n.dedupeKey] the same key is never posted twice for a store
 * @returns {Promise<{ posted: boolean, reason?: string }>}
 */
export async function notifyStore(n) {
  const db = serviceDb()
  if (!db || !n?.storeId) return { posted: false, reason: 'no_database' }
  try {
    const { error } = await db.from('b2b_store_notifications').insert({
      store_id: n.storeId, category: n.category,
      title: String(n.title).slice(0, 200), body: String(n.body).slice(0, 1000),
      link: n.link ?? null, dedupe_key: n.dedupeKey ?? null,
    })
    if (error) {
      if (error.code === '23505') return { posted: false, reason: 'duplicate' }
      if (isMissingSchema(error)) return { posted: false, reason: 'not_set_up' }
      throw error
    }
    return { posted: true }
  } catch (err) {
    console.warn('[Atelier] notifyStore failed:', err?.message)
    return { posted: false, reason: 'error' }
  }
}

// ── The feed ─────────────────────────────────────────────────────────────────

const NOTICE_CATEGORY = { low_credits: 'credits', out_of_credits: 'credits', plan_ending: 'plan', upgrade_offer: 'messages', custom: 'messages' }
const NOTICE_TITLE = {
  low_credits: 'Credits running low',
  out_of_credits: 'Credits used up',
  plan_ending: 'Your plan renews soon',
  upgrade_offer: 'A bigger plan for your store',
  custom: 'Message from Atelier',
}
/** Automatic reminders repeat while the condition lasts; the feed keeps the newest of each. */
const REPEATING = new Set(['low_credits', 'out_of_credits', 'plan_ending'])
const NOTICE_PREFIX = 'n_'

async function ownItems(db, storeId) {
  const { data, error } = await db.from('b2b_store_notifications')
    .select('id, category, title, body, link, is_read, created_at')
    .eq('store_id', storeId).gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false }).limit(MAX_ITEMS)
  if (error) {
    if (isMissingSchema(error)) return [] // store-notifications.sql not applied yet
    throw error
  }
  return (data ?? []).map((r) => ({
    id: r.id, category: r.category, title: r.title, body: r.body, link: r.link ?? null,
    read: r.is_read, createdAt: r.created_at, from: 'store',
  }))
}

async function noticeItems(db, storeId) {
  const since = new Date(Date.now() - FEED_DAYS * DAY_MS).toISOString()
  const { data, error } = await db.from('notifications')
    .select('id, template, trigger, subject, body, sent_at, opened_at')
    .eq('recipient_type', 'b2b_store').eq('recipient_id', storeId).eq('channel', 'tablet').eq('status', 'sent')
    .gte('sent_at', since).order('sent_at', { ascending: false }).limit(200)
  if (error) {
    if (isMissingSchema(error)) return []
    throw error
  }
  return noticesToItems(data ?? [])
}

/**
 * public.notifications 'tablet' rows (newest first) → feed items. Automatic
 * reminders keep only the newest of each kind; admin messages all stay.
 */
export function noticesToItems(rows) {
  const seen = new Set()
  const out = []
  for (const r of rows) {
    if (r.trigger !== 'manual' && REPEATING.has(r.template)) {
      if (seen.has(r.template)) continue
      seen.add(r.template)
    }
    const category = NOTICE_CATEGORY[r.template] ?? 'messages'
    const title = r.template === 'custom' || r.trigger === 'manual'
      ? (r.subject || NOTICE_TITLE[r.template] || 'Message from Atelier')
      : NOTICE_TITLE[r.template] ?? (r.subject || 'Message from Atelier')
    // Reminders sent before Dec 24, 2026 say "Upgrade or top up your plan"; shown in today's words.
    const body = (r.body || r.subject || '').replace('Upgrade or top up your plan', 'Choose a plan or top-up')
    if (!body) continue
    out.push({
      id: `${NOTICE_PREFIX}${r.id}`, category, title, body,
      link: category === 'credits' || category === 'plan' || r.template === 'upgrade_offer' ? { screen: 'plan' } : null,
      read: !!r.opened_at, createdAt: r.sent_at, from: 'atelier',
    })
  }
  return out
}

/**
 * The store's feed, newest first (at most 100 items, last 60 days), and how
 * many are unread in all.
 * @returns {Promise<{ items: object[], unread: number }>}
 */
export async function storeFeed(storeId, { category, unreadOnly } = {}) {
  const db = serviceDb()
  if (!db) return { items: [], unread: 0 }
  const [own, notices] = await Promise.all([ownItems(db, storeId), noticeItems(db, storeId)])
  let items = [...own, ...notices].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  const unread = items.filter((i) => !i.read).length
  if (category && STORE_CATEGORIES.includes(category)) items = items.filter((i) => i.category === category)
  if (unreadOnly) items = items.filter((i) => !i.read)
  return { items: items.slice(0, MAX_ITEMS), unread }
}

export async function storeUnreadCount(storeId) {
  return (await storeFeed(storeId)).unread
}

/** Mark one item read / unread. false when it isn't this store's. */
export async function setStoreRead(storeId, id, read) {
  const db = serviceDb()
  if (!db) return false
  const raw = String(id ?? '')
  const noticeId = raw.startsWith(NOTICE_PREFIX) ? raw.slice(NOTICE_PREFIX.length) : null
  if (!/^[0-9a-f-]{36}$/i.test(noticeId ?? raw)) return false
  if (noticeId) {
    const { data, error } = await db.from('notifications').update({ opened_at: read ? new Date().toISOString() : null })
      .eq('id', noticeId).eq('recipient_type', 'b2b_store').eq('recipient_id', storeId).eq('channel', 'tablet').select('id')
    if (error) throw error
    return (data ?? []).length > 0
  }
  const { data, error } = await db.from('b2b_store_notifications').update({ is_read: !!read })
    .eq('id', raw).eq('store_id', storeId).select('id')
  if (error) throw error
  return (data ?? []).length > 0
}

export async function markAllStoreRead(storeId) {
  const db = serviceDb()
  if (!db) return
  const [own, notices] = await Promise.all([
    db.from('b2b_store_notifications').update({ is_read: true }).eq('store_id', storeId).eq('is_read', false),
    db.from('notifications').update({ opened_at: new Date().toISOString() })
      .eq('recipient_type', 'b2b_store').eq('recipient_id', storeId).eq('channel', 'tablet').is('opened_at', null),
  ])
  if (own.error && !isMissingSchema(own.error)) throw own.error
  if (notices.error) throw notices.error
}

// ── Events from elsewhere in the API ─────────────────────────────────────────

async function payment(db, orderId) {
  const { data } = await db.from('b2b_payments')
    .select('order_id, store_id, kind, item_name, amount_inr, credits').eq('order_id', orderId).maybeSingle()
  return data ?? null
}

/** A plan or top-up payment was applied (lib/b2bBilling.mjs). Never throws. */
export async function storePaidNotice(orderId) {
  const db = serviceDb()
  if (!db) return
  try {
    const p = await payment(db, orderId)
    if (!p) return
    const plan = String(p.item_name ?? '').replace(/\s*\(monthly\)$/, '')
    await notifyStore({
      storeId: p.store_id, category: 'payments',
      title: p.kind === 'plan' ? `${plan || 'Your'} plan is active` : 'Top-up credits added',
      body: p.kind === 'plan'
        ? `Payment of ${inr(p.amount_inr)} received. ${count(p.credits)} credits are ready to use.`
        : `Payment of ${inr(p.amount_inr)} received. ${count(p.credits)} credits were added to your balance.`,
      link: { screen: 'plan' }, dedupeKey: `paid:${orderId}`,
    })
  } catch (err) {
    console.warn('[Atelier] storePaidNotice failed:', err?.message)
  }
}

/** A payment attempt failed (Cashfree webhook, lib/payments.mjs). Never throws. */
export async function storePaymentFailedNotice(orderId, attemptId) {
  const db = serviceDb()
  if (!db) return
  try {
    const p = await payment(db, orderId)
    if (!p) return
    await notifyStore({
      storeId: p.store_id, category: 'payments',
      title: 'Payment didn’t go through',
      body: `Your payment of ${inr(p.amount_inr)} for ${p.item_name || 'credits'} failed, so no credits were added. Try again in Plan & Credits.`,
      link: { screen: 'plan' }, dedupeKey: `failed:${attemptId || orderId}`,
    })
  } catch (err) {
    console.warn('[Atelier] storePaymentFailedNotice failed:', err?.message)
  }
}

/**
 * A device signed in to the store for the first time (/api/b2b/session). The
 * store's very first device isn't announced: it's the one reading the feed.
 * Never throws.
 */
export async function newDeviceNotice(storeId, device) {
  const db = serviceDb()
  if (!db || !storeId || !device?.id) return
  try {
    const { count: others, error } = await db.from('b2b_devices').select('device_id', { count: 'exact', head: true })
      .eq('store_id', storeId).neq('device_id', device.id)
    if (error) throw error
    if (!others) return
    await notifyStore({
      storeId, category: 'devices', title: 'New device signed in',
      body: `${device.name ? `“${device.name}”` : 'A new device'} signed in to your store. If you don’t recognise it, tell your manager or contact Atelier support.`,
      link: { screen: 'company' }, dedupeKey: `device:${device.id}`,
    })
  } catch (err) {
    console.warn('[Atelier] newDeviceNotice failed:', err?.message)
  }
}

// ── Periodic checks (daily job + the 30-minute reconcile run) ────────────────

const todayKey = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10) // India's date

/**
 * Turn things nobody "clicked" into feed items: customer folders about to be
 * deleted, a trial about to end, a trial or plan that ran out. Every item has
 * a dedupe key, so running this often is safe. Also deletes items past 60 days.
 * (Low / used-up credits and "plan renews soon" come from the daily job's
 * reminders, already in the feed.)
 */
export async function storeSweep() {
  const db = serviceDb()
  if (!db) return { skipped: 'no_database' }
  const report = { posted: 0, cleaned: 0 }
  const now = Date.now()
  const nowIso = new Date(now).toISOString()
  const post = async (n) => { if ((await notifyStore(n)).posted) report.posted++ }

  // Customer folders deleted within the next 2 days (one item per store per day).
  const { data: folders, error: fErr } = await db.from('customer_folders')
    .select('id, store_id, customer_name, expires_at')
    .gt('expires_at', nowIso).lte('expires_at', new Date(now + 2 * DAY_MS).toISOString())
    .order('expires_at', { ascending: true }).limit(2000)
  if (fErr) throw fErr
  const byStore = new Map()
  for (const f of folders ?? []) byStore.set(f.store_id, [...(byStore.get(f.store_id) ?? []), f])
  for (const [storeId, list] of byStore) {
    const names = list.map((f) => f.customer_name)
    const shown = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`
    const one = list.length === 1
    await post({
      storeId, category: 'customers',
      title: one ? `${names[0]}’s folder will be deleted soon` : `${list.length} customer folders will be deleted soon`,
      body: `${one ? `${names[0]}’s folder is` : `The folders of ${shown} are`} deleted on ${fmtDay(list[0].expires_at)} with their photos and try-ons. Folders are deleted 15 days after they were created.`,
      link: one ? { screen: 'customer', folderId: list[0].id } : { screen: 'customers' },
      dedupeKey: `folders:${todayKey()}`,
    })
  }

  // The free trial ending soon or over; a plan renewal overdue; a cancelled plan
  // ending (plan_cancelled_at needs store-plan-controls.sql).
  const storeRows = (cols) => db.from('b2b_stores').select(cols)
    .or('renewal_at.not.is.null,trial_ends_at.not.is.null').limit(5000)
  let { data: stores, error: sErr } = await storeRows('store_id, status, renewal_at, trial_ends_at, plan_cancelled_at')
  if (sErr && isMissingSchema(sErr)) ({ data: stores, error: sErr } = await storeRows('store_id, status, renewal_at, trial_ends_at'))
  if (sErr) throw sErr
  for (const s of stores ?? []) {
    if (s.status === 'revoked') continue
    const trialEnd = s.trial_ends_at ? Date.parse(s.trial_ends_at) : null
    const renewal = s.renewal_at ? Date.parse(s.renewal_at) : null
    if (!renewal && trialEnd) {
      if (trialEnd > now && trialEnd - now <= 3 * DAY_MS) {
        await post({
          storeId: s.store_id, category: 'plan', title: 'Your free trial ends soon',
          body: `Your free trial ends on ${fmtDay(s.trial_ends_at)}. Choose a plan in Plan & Credits to keep try-ons running.`,
          link: { screen: 'plan' }, dedupeKey: `trial_ending:${s.trial_ends_at}`,
        })
      } else if (trialEnd <= now && now - trialEnd <= 7 * DAY_MS) {
        await post({
          storeId: s.store_id, category: 'plan', title: 'Your free trial has ended',
          body: 'Try-ons are paused. Choose a plan in Plan & Credits to continue.',
          link: { screen: 'plan' }, dedupeKey: `trial_ended:${s.trial_ends_at}`,
        })
      }
    } else if (renewal && s.plan_cancelled_at) {
      // Cancelled: it ends with the cycle, so no "renewal overdue".
      if (renewal > now && renewal - now <= 3 * DAY_MS) {
        await post({
          storeId: s.store_id, category: 'plan', title: 'Your cancelled plan ends soon',
          body: `Your plan was cancelled and ends on ${fmtDay(s.renewal_at)}. Use your credits before then, or keep your plan in Plan & Credits.`,
          link: { screen: 'plan' }, dedupeKey: `cancel_ending:${s.renewal_at}`,
        })
      } else if (renewal <= now && now - renewal <= 7 * DAY_MS) {
        await post({
          storeId: s.store_id, category: 'plan', title: 'Your plan has ended',
          body: `Your cancelled plan ended on ${fmtDay(s.renewal_at)}. Choose a plan in Plan & Credits to start try-ons again.`,
          link: { screen: 'plan' }, dedupeKey: `cancel_ended:${s.renewal_at}`,
        })
      }
    } else if (renewal && renewal <= now && now - renewal <= 14 * DAY_MS) {
      await post({
        storeId: s.store_id, category: 'plan', title: 'Your plan has ended',
        body: `Your plan ended on ${fmtDay(s.renewal_at)} and wasn’t renewed, so try-ons are off. Renew in Plan & Credits to start again — your top-up credits are kept.`,
        link: { screen: 'plan' }, dedupeKey: `overdue:${s.renewal_at}`,
      })
    }
  }

  // Housekeeping.
  const { count: cleaned, error: cErr } = await db.from('b2b_store_notifications').delete({ count: 'exact' }).lt('expires_at', nowIso)
  if (cErr && !isMissingSchema(cErr)) console.warn('[Atelier] store sweep cleanup failed:', cErr.message)
  else report.cleaned = cleaned ?? 0
  return report
}
