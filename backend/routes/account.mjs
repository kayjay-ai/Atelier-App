import express from 'express'
import { getCreditStatus } from '../lib/credits.mjs'
import { MemberControlError, getMembership, membershipEnabled, setMemberControl } from '../lib/membership.mjs'
import { logAppEvent } from '../lib/clients.mjs'
import { serviceDb, isMissingSchema } from '../lib/db.mjs'
import { callerOf } from '../lib/identity.mjs'
import { allow, clientIp } from '../lib/rateLimit.mjs'
import { sendEmail } from '../lib/email.mjs'
import { embedSessionOf } from '../lib/embedSession.mjs'
import { ConsentError, grantConsent, withdrawConsent } from '../lib/consent.mjs'
import { authAdmin } from '../lib/auth.mjs'

// Accounts: embed-partner credit status, B2C membership, sign-in helpers,
// account deletion, and lifecycle events the app reports.
const router = express.Router()
export default router

// ---------------------------------------------------------------------------
// GET /api/credits
// ---------------------------------------------------------------------------
// An embed partner's balance and the embed user's usage, for the embed session's
// own partner only (the same identity the AI routes charge: routes/ai.mjs payerOf).
// Without a verified session it reports partner credits as not in use, so a
// partner's balance can't be read by naming its id. Without a database (local
// development) the query names the partner, as before.
router.get('/api/credits', async (req, res) => {
  const session = embedSessionOf(req)
  let ctx
  if (session) {
    ctx = { companyId: session.clientId, userId: null, guestId: `${session.clientId}:${session.externalUserId}`, referrerOrigin: null }
  } else if (!membershipEnabled()) {
    const q = (v) => (typeof v === 'string' ? v : null)
    ctx = { companyId: q(req.query.companyId), userId: q(req.query.userId), guestId: q(req.query.guestId), referrerOrigin: q(req.query.referrerOrigin) }
  } else {
    ctx = { companyId: null }
  }
  try {
    return res.json(await getCreditStatus(ctx))
  } catch (err) {
    console.error('[Atelier] Credit status failed:', err.message)
    return res.status(500).json({ enabled: true, error: 'Credit status is not available right now.' })
  }
})

// ---------------------------------------------------------------------------
// Membership (consumer free/premium tier) — requires a signed-in token
// ---------------------------------------------------------------------------

// GET /api/membership — current user's plan + remaining free try-ons
router.get('/api/membership', async (req, res) => {
  if (!membershipEnabled()) {
    return res.json({ enabled: false, plan: 'premium', tryonUsed: 0, tryonLimit: -1, remaining: null })
  }
  const { user } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in to view your membership.' })
  try {
    // expiring: the next pack credits to expire (90 days after purchase).
    const membership = await getMembership(user.id, { withExpiry: true })
    return res.json({ enabled: true, ...membership })
  } catch (err) {
    console.error('[Atelier] Membership fetch failed:', err.message)
    return res.status(500).json({ error: 'Your credits couldn’t be loaded right now. Try again in a moment.' })
  }
})

// NOTE: the old mock POST /api/membership/upgrade (instant free "premium") and
// POST /api/membership/cancel were removed with the ₹499 plan. Credits are now
// only ever added by the Cashfree-verified /api/payments flow below.

// ---------------------------------------------------------------------------
// POST /api/membership/controls { action: cancel|undo_cancel|pause|resume }
// A shopper cancels (buying credits off; credits kept) or pauses the account
// (AI features off; credits expire if still paused when the month ends).
// Answers the membership, plus `expired` (credits removed on resume).
// Rules: database/migrations/member-plan-controls.sql.
// ---------------------------------------------------------------------------
router.post('/api/membership/controls', async (req, res) => {
  const { user, store } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in first.' })
  if (store) return res.status(403).json({ error: 'Store accounts manage their plan in Plan & Credits.' })
  if (!allow('member-control', user.id, 30, 3_600_000)) {
    return res.status(429).json({ error: 'Too many changes — try again in a while.' })
  }
  try {
    const { expired, membership } = await setMemberControl(user.id, req.body?.action)
    return res.json({ enabled: true, ...membership, expired })
  } catch (err) {
    if (err instanceof MemberControlError) return res.status(err.status).json({ error: err.message })
    console.error('[Atelier] membership control failed:', err?.message)
    return res.status(500).json({ error: 'That change didn’t go through. Please try again.' })
  }
})

// ---------------------------------------------------------------------------
// POST /api/account/consent { adult: true, accept: true } → { consentAt, version }
// The shopper app's consent step: the shopper confirms they are 18 or older
// and agrees to Atelier processing their photos and measurements (privacy
// policy, "Consent"). The time is the server's. Refused when the date of birth
// on the profile is missing or under 18. Rules: lib/consent.mjs.
// ---------------------------------------------------------------------------
router.post('/api/account/consent', async (req, res) => {
  const { user, store, storeError } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in again to continue.' })
  if (storeError) return res.status(503).json({ error: 'This isn’t available right now. Try again in a few minutes.' })
  if (store) return res.status(403).json({ error: 'Store accounts don’t need this.' })
  if (req.body?.adult !== true || req.body?.accept !== true) {
    return res.status(400).json({ error: 'Confirm that you are 18 or older and agree to continue.', code: 'not_accepted' })
  }
  if (!allow('consent', user.id, 20, 3_600_000)) return res.status(429).json({ error: 'Too many tries — wait a while and try again.' })
  try {
    return res.json(await grantConsent(user.id))
  } catch (err) {
    if (err instanceof ConsentError) return res.status(err.status).json({ error: err.message, code: err.code })
    console.error('[Atelier] consent failed:', err?.message)
    return res.status(500).json({ error: 'That didn’t go through. Please try again.' })
  }
})

// ---------------------------------------------------------------------------
// POST /api/events — lifecycle events the server can't see itself (spec §6):
// the app reports what shoppers and staff do on screen here.
// ---------------------------------------------------------------------------
const CLIENT_EVENTS = {
  b2b: new Set(['customer_captured', 'garment_selected', 'result_saved', 'result_shared']),
  b2c: new Set(['profile_completed', 'garment_added', 'paywall_viewed']),
}

// Signed-in callers only (the app always sends its token), and limited per
// caller, so the table can't be flooded with made-up events.
const EVENTS_PER_10_MIN = 120

router.post('/api/events', async (req, res) => {
  const { event, folderId, metadata } = req.body || {}
  const { user, store: company, device } = await callerOf(req)
  if (!user && membershipEnabled()) return res.status(401).json({ error: 'Sign in first.' })
  if (!allow('events', user?.id ?? clientIp(req), EVENTS_PER_10_MIN, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many events.' })
  }
  const channel = company ? 'b2b' : 'b2c'
  if (typeof event !== 'string' || !CLIENT_EVENTS[channel].has(event)) {
    return res.status(400).json({ error: `Unknown ${channel} event.` })
  }
  let meta = null
  if (metadata && typeof metadata === 'object' && JSON.stringify(metadata).length <= 2000) meta = metadata
  await logAppEvent({
    event, channel, userId: user?.id, clientId: company?.clientId, companyId: company?.companyId, deviceId: device?.id,
    folderId: typeof folderId === 'string' && /^[0-9a-f-]{36}$/i.test(folderId) ? folderId : null,
    metadata: meta,
  })
  return res.json({ ok: true })
})

// ---------------------------------------------------------------------------
// POST /api/account/delete — B2C "Delete account" (spec §3.2). Removes the
// user's photos and try-on images from Storage, then the auth user; their rows
// (profile, membership, history, usage) cascade from it. Paid orders are kept
// for tax records with no link to the person (keep-payment-records.sql).
// Company logins are managed by the Atelier admin and can't delete themselves.
// ---------------------------------------------------------------------------
async function removeUserFolder(db, bucket, userId) {
  for (;;) {
    const { data, error } = await db.storage.from(bucket).list(userId, { limit: 1000 })
    if (error) {
      if (/not found/i.test(error.message)) return
      throw error
    }
    if (!data?.length) return
    const { error: rmErr } = await db.storage.from(bucket).remove(data.map((f) => `${userId}/${f.name}`))
    if (rmErr) throw rmErr
    if (data.length < 1000) return
  }
}

// ---------------------------------------------------------------------------
// POST /api/auth/account-type  { email } → { type: 'company' | 'personal' }
// Lets the sign-in page show the date-of-birth field to personal accounts only.
// The current app no longer calls it (the user picks Personal / Company on the
// sign-in page); it stays for installed builds that still do. Unknown emails answer 'personal' (no "does this account exist?" leak); the
// answer only decides which fields are shown — routing after sign-in still
// uses the signed-in account (store_for_user). Rate-limited per IP.
// ---------------------------------------------------------------------------
const ACCOUNT_TYPE_LIMIT = 30 // lookups per IP per 10 minutes
router.post('/api/auth/account-type', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid email.' })
  }
  if (!allow('account-type', clientIp(req), ACCOUNT_TYPE_LIMIT, 10 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again in a few minutes.' })
  }

  const db = serviceDb()
  if (!db) return res.json({ type: 'personal' })
  const { data, error } = await db.rpc('account_type_for_email', { p_email: email })
  if (error) {
    // Migration not applied yet → behave like before (no DOB field gating).
    console.warn('[Atelier] account_type_for_email failed:', error.message)
    return res.json({ type: 'personal' })
  }
  return res.json({ type: data === 'company' ? 'company' : 'personal' })
})

// ---------------------------------------------------------------------------
// POST /api/auth/password-reset  { email } → { sent: true, resendInSec }
// "Forgot password" for shoppers and store logins. lib/auth.mjs makes the
// one-time code and we email it (lib/email.mjs); the app then checks it
// (POST /api/auth/recovery/check) and sets the new password with it
// (POST /api/auth/recovery/complete, routes/auth.mjs). The answer is the same whether
// or not the email has an account. An organization owner's login is reset only
// through the owner portal (its own codes, session rules and audit), so an
// owner gets an email pointing there instead. Signed-in "Change password"
// (profile / company page) uses the same steps with { reason: 'change' }.
// ---------------------------------------------------------------------------
export const RESET_COOLDOWN_SEC = 60
const RESET_SENT = { sent: true, resendInSec: RESET_COOLDOWN_SEC }
const ilikeExact = (s) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`)

router.post('/api/auth/password-reset', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const change = req.body?.reason === 'change' // signed in, "Change password" (only the email's wording differs)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: 'Enter a valid email.' })
  }
  if (!allow('pw-reset-ip', clientIp(req), 10, 15 * 60_000) || !allow('pw-reset-email', email, 5, 60 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts — try again in a few minutes.', code: 'too_many' })
  }
  if (!allow('pw-reset-cooldown', email, 1, RESET_COOLDOWN_SEC * 1000)) {
    return res.status(429).json({ error: 'Wait a moment before asking for another code.', code: 'cooldown', retryInSec: RESET_COOLDOWN_SEC })
  }
  const db = serviceDb()
  if (!db) return res.status(503).json({ error: 'Password reset isn’t available right now.' })

  const failed = (why) => {
    console.error('[Atelier] password reset email not sent:', why)
    return res.status(503).json({ error: 'We couldn’t send the code right now. Try again in a few minutes.', code: 'email_failed' })
  }
  const delivered = (r) => r.status === 'sent' || (r.status === 'skipped' && process.env.NODE_ENV !== 'production')

  try {
    const { data: owner, error: ownerErr } = await db.from('b2b_owners').select('owner_id, activated_at')
      .ilike('email', ilikeExact(email)).limit(1).maybeSingle()
    if (ownerErr && !isMissingSchema(ownerErr)) throw ownerErr
    if (owner?.activated_at) {
      const base = (process.env.APP_PUBLIC_URL || '').replace(/\/$/, '')
      const r = await sendEmail({
        to: email, subject: 'Resetting your Atelier owner password',
        body: 'Someone asked to reset the password for this email on the Atelier sign-in page.\n\n' +
          'This email is an organization owner login, so its password is reset from the owner portal: ' +
          'choose Company › Owner on the sign-in page, then “Forgot password?”. You’ll need your store code.\n\n' +
          'If you didn’t ask for this, you can ignore this email — nothing has changed.',
        link: base ? { url: `${base}/owner/forgot`, label: 'Reset owner password' } : null,
      })
      return delivered(r) ? res.json(RESET_SENT) : failed(r.error)
    }

    const { data, error } = await authAdmin.generateLink({ type: 'recovery', email })
    if (error) {
      // No account for this email: answer as if a code went out.
      if (error.code === 'user_not_found' || error.status === 404 || /not found/i.test(error.message ?? '')) return res.json(RESET_SENT)
      throw error
    }
    const code = data?.properties?.email_otp
    if (!code) throw new Error('generateLink returned no email_otp')
    const r = await sendEmail(change
      ? {
          to: email, subject: 'Your code to change your Atelier password', code,
          body: `Your code is ${code}. Enter it in Atelier, on the page where you asked to change your password, then choose your new password. It works once and expires in 1 hour.\n\n` +
            'If you didn’t ask for this, you can ignore this email — your password stays the same without the code.',
        }
      : {
          to: email, subject: 'Your Atelier password reset code', code,
          body: `Your code is ${code}. Enter it in Atelier to choose a new password. It works once and expires in 1 hour.\n\n` +
            'If you didn’t ask for this, you can ignore this email — your password stays the same without the code.',
        })
    return delivered(r) ? res.json(RESET_SENT) : failed(r.error)
  } catch (err) {
    console.error('[Atelier] password reset failed:', err?.message)
    return res.status(503).json({ error: 'Password reset isn’t available right now. Try again in a few minutes.' })
  }
})

// ---------------------------------------------------------------------------
// POST /api/account/photos/delete → { ok: true }
// Privacy → Delete my photos (shopper app), as the Privacy Policy describes:
// the profile photo and every saved fitting (History) with its images, now
// (in the shopper app they are kept until deleted). The account, credits, size, fit and style
// report stay. Store photos are the store's (deleted in the store app).
// Deleting photos also withdraws the shopper's consent (privacy policy,
// "Consent"): the app asks again before photos or measurements are used.
// ---------------------------------------------------------------------------
router.post('/api/account/photos/delete', async (req, res) => {
  const { user, store: company, storeError } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in again to delete your photos.' })
  const db = serviceDb()
  if (!db || storeError) return res.status(503).json({ error: 'Deleting photos is not available right now.' })
  if (company) return res.status(403).json({ error: 'Store customers’ photos are deleted from the customer’s page in the store app.' })
  try {
    // Rows first: once no row points at a file, the app can't open it again.
    const { error: rowsErr } = await db.from('try_ons').delete().eq('user_id', user.id)
    if (rowsErr && !isMissingSchema(rowsErr)) throw rowsErr
    const { error: profileErr } = await db.from('profiles')
      .update({ photo_path: null, updated_at: new Date().toISOString() }).eq('id', user.id)
    if (profileErr && !isMissingSchema(profileErr)) throw profileErr
    await removeUserFolder(db, 'user-photos', user.id)
    await removeUserFolder(db, 'try-on-results', user.id)
    await withdrawConsent(user.id)
    console.info(`[Atelier] photos deleted, consent withdrawn: ${user.id}`)
    return res.json({ ok: true })
  } catch (err) {
    console.error('[Atelier] photo delete failed:', err?.message)
    return res.status(500).json({ error: 'Could not delete your photos — please try again or contact support.' })
  }
})

router.post('/api/account/delete', async (req, res) => {
  const { user, store: company, storeError } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in again to delete your account.' })
  const db = serviceDb()
  if (!db) return res.status(503).json({ error: 'Account deletion is not available right now.' })
  if (storeError) return res.status(503).json({ error: 'Account deletion is not available right now.' })
  if (company) return res.status(403).json({ error: 'Company logins are managed by Atelier — contact support.' })
  // An organization owner's login (owner portal) is managed by Atelier too.
  const { data: owner, error: ownerErr } = await db.from('b2b_owners').select('owner_id').eq('user_id', user.id).maybeSingle()
  if (ownerErr && !isMissingSchema(ownerErr)) return res.status(503).json({ error: 'Account deletion is not available right now.' })
  if (owner) return res.status(403).json({ error: 'This email is an organization owner login, which is managed by Atelier — contact support.' })
  try {
    await removeUserFolder(db, 'user-photos', user.id)
    await removeUserFolder(db, 'try-on-results', user.id)
    const { error } = await authAdmin.deleteUser(user.id)
    if (error) throw error
    console.info(`[Atelier] account deleted: ${user.id}`)
    return res.json({ ok: true })
  } catch (err) {
    console.error('[Atelier] account delete failed:', err?.message)
    return res.status(500).json({ error: 'Could not delete your account — please try again or contact support.' })
  }
})
