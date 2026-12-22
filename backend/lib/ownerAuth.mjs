import { serviceDb, isMissingSchema } from './db.mjs'
import {
  AuthError, authAdmin, signInWithPassword, revoke, signOutEverywhere, sessionIdOf, userByEmail, authConfigured,
} from './auth.mjs'
import { sendEmail } from './email.mjs'
import { allow } from './rateLimit.mjs'
import { notifyOwner, prefsOf, cleanPrefs } from './ownerNotify.mjs'
import { LOGO_BUCKET, LOGO_MAX_BYTES, logoLink, prepareLogo, storedLogoPath } from './companyLogo.mjs'
import {
  keyedHash, sameSecret, newOtp, newSecret, passwordProblems,
  normEmail, isEmail, normCode, maskEmail, describeUserAgent,
} from './ownerSecrets.mjs'

// =============================================================================
// Owner accounts (supabase/migrations/owner-portal.sql).
//
// An owner activates once: store code (b2b_companies.company_code) + the email
// Atelier registered for them (b2b_companies.manager_email) → a 6-digit code by
// email → a password. That creates (or reuses) a Cognito user. After
// that they sign in with email + password, always THROUGH THIS API, which:
//   • locks sign-in for 15 minutes after 5 wrong passwords and emails a notice;
//   • records the sign-in (its origin_jti) in b2b_owner_sessions with its lifetime
//     (24 hours, or 30 days with "Keep me signed in").
// The owner API only accepts a token whose sign-in is recorded there
// and not ended, so a session started any other way can't use it.
// Forgot password = the same code steps with purpose 'reset'.
// Profile → Edit (name / phone) = a code with purpose 'profile', emailed to the
// signed-in owner and checked by updateProfile; it never yields a token.
// =============================================================================

export class OwnerError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

const MIN = 60_000
export const OTP_TTL_MS = 10 * MIN
export const OTP_MAX_ATTEMPTS = 5
export const RESEND_COOLDOWN_MS = MIN
export const MAX_RESENDS = 3           // per 30 minutes
export const TOKEN_TTL_MS = 15 * MIN
export const SESSION_SHORT_MS = 24 * 60 * MIN
export const SESSION_LONG_MS = 30 * 24 * 60 * MIN
export const LOGIN_MAX_FAILS = 5
export const LOCK_MS = 15 * MIN
const WINDOW_MS = 15 * MIN

const MISMATCH = 'We couldn’t verify that store code and email. Check both and try again.'
const TOO_MANY = 'Too many attempts. Try again in 15 minutes.'
const BAD_LOGIN = 'Email or password is incorrect.'
const NOT_SET_UP = 'The owner portal isn’t set up yet — contact Atelier support.'
const NOT_ACTIVE = 'Your account isn’t active yet.'
const PAUSED = 'Your organization’s Atelier access is paused — contact Atelier support.'
// b2b_owners.status is the admin panel's: 'blocked' stops activation, sign-in and every owner call.
const BLOCKED = 'Your owner account is blocked — contact Atelier support.'

function db() {
  const client = serviceDb()
  if (!client) throw new OwnerError(503, 'no_database', 'The owner portal is not available right now.')
  return client
}

/** Throw a database error, as "not set up" when the migration isn't applied. */
function check(error) {
  if (!error) return
  if (isMissingSchema(error)) {
    // Say exactly what is missing, so a half-applied owner-portal.sql is easy to spot.
    console.error(`[Atelier] owner portal: database not set up (${error.code ?? "?"}): ${error.message}`)
    throw new OwnerError(503, 'not_set_up', NOT_SET_UP)
  }
  throw error
}

const ilikeExact = (s) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`)
const COMPANY_COLS = 'company_id, company_name, brand_name, logo_url, company_code, manager_email, primary_contact_name, primary_contact, status'

async function companyForEmail(email) {
  const { data, error } = await db().from('b2b_companies').select(COMPANY_COLS)
    .ilike('manager_email', ilikeExact(email)).limit(1)
  check(error)
  return data?.[0] ?? null
}

async function companyForCodeAndEmail(code, email) {
  if (!/^[A-Z0-9]{3,12}$/.test(code)) return null
  const { data, error } = await db().from('b2b_companies').select(COMPANY_COLS).eq('company_code', code).limit(1)
  check(error)
  const company = data?.[0]
  return company && normEmail(company.manager_email) === email ? company : null
}

const DELETED = 'This company’s Atelier account was deleted. Contact Atelier support if you need your billing records.'

/** Why an inactive company can't sign in: deleted by its owner, or paused by Atelier. */
async function inactiveCompanyError(companyId) {
  const { data, error } = await db().from('b2b_companies').select('deleted_at').eq('company_id', companyId).maybeSingle()
  if (!error && data?.deleted_at) return new OwnerError(403, 'company_deleted', DELETED)
  return new OwnerError(403, 'company_inactive', PAUSED)
}

async function ownerForCompany(companyId) {
  const { data, error } = await db().from('b2b_owners').select('*').eq('company_id', companyId).maybeSingle()
  check(error)
  return data ?? null
}

async function isStoreLogin(email) {
  const { data, error } = await db().from('b2b_stores').select('store_id').ilike('store_email', ilikeExact(email)).limit(1)
  check(error)
  return (data ?? []).length > 0
}

/** Write one audit row. Never throws. */
export async function audit({ ownerId, companyId }, action, targetStoreId = null, metadata = null) {
  try {
    const { error } = await db().from('b2b_owner_audit').insert({
      owner_id: ownerId ?? null, company_id: companyId ?? null, action, target_store_id: targetStoreId, metadata,
    })
    if (error) throw error
  } catch (err) {
    console.warn('[Atelier] owner audit failed:', err?.message)
  }
}
const auditCtx = (ctx) => ({ ownerId: ctx.owner.owner_id, companyId: ctx.company.company_id })

function limit(name, key, n, windowMs = WINDOW_MS) {
  if (!allow(name, key, n, windowMs)) throw new OwnerError(429, 'too_many', TOO_MANY)
}

// ── One-time codes ───────────────────────────────────────────────────────────

const otpHash = (email, purpose, code) => keyedHash('otp', `${email}:${purpose}:${code}`)

export const CODE_PURPOSES = ['activation', 'reset', 'profile', 'delete_account']
/** Purposes whose confirmed code yields a token for Screen C (setPassword). */
const TOKEN_PURPOSES = ['activation', 'reset']

const CODE_EMAIL = {
  activation: { subject: 'Your Atelier verification code', use: 'Use it to activate your Atelier owner account.' },
  reset: { subject: 'Your Atelier password reset code', use: 'Use it to set a new password for your Atelier owner account.' },
  profile: {
    subject: 'Your Atelier code to change your details',
    use: 'Use it to confirm the change to your name or phone number on your Atelier owner account.',
  },
  delete_account: {
    subject: 'Your Atelier code to delete your company account',
    use: 'Use it to confirm that you want to delete your company’s Atelier account. This closes every store, removes all remaining credits and deletes your customers’ photos. It can’t be undone.',
  },
}

async function issueCode(companyId, email, purpose) {
  const supabase = db()
  const now = new Date()
  // One active code per email: a new one voids the others.
  check((await supabase.from('b2b_owner_otps').update({ consumed_at: now.toISOString() })
    .eq('email', email).eq('purpose', purpose).is('consumed_at', null)).error)
  const code = newOtp()
  const { data: row, error } = await supabase.from('b2b_owner_otps').insert({
    company_id: companyId, email, purpose, code_hash: otpHash(email, purpose, code),
    expires_at: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
  }).select('id').single()
  if (error?.code === '23514' && purpose === 'profile') {
    // 23514: the purpose check still predates migrations/owner-profile-code.sql.
    console.error('[Atelier] owner profile codes need supabase/migrations/owner-profile-code.sql:', error.message)
    throw new OwnerError(503, 'not_set_up', 'Changing your details isn’t available yet — contact Atelier support.')
  }
  if (error?.code === '23514' && purpose === 'delete_account') {
    console.error('[Atelier] deleting a company account needs supabase/migrations/b2b-account-deletion.sql:', error.message)
    throw new OwnerError(503, 'not_set_up', 'Deleting your company account isn’t available yet — contact Atelier support.')
  }
  check(error)

  const text = CODE_EMAIL[purpose]
  const sent = await sendEmail({
    to: email,
    subject: text.subject,
    code,
    body: `Your code is ${code}. It expires in 10 minutes.\n\n${text.use}` +
      '\n\nIf you didn’t ask for this, you can ignore this email — nothing changes without the code.',
  })
  // The code only ever travels by email. Locally, with no email set up, it's
  // printed to the API log (lib/email.mjs) so the flow can still be tried.
  if (sent.status !== 'sent' && !(sent.status === 'skipped' && process.env.NODE_ENV !== 'production')) {
    await supabase.from('b2b_owner_otps').update({ consumed_at: new Date().toISOString() }).eq('id', row.id)
    console.error('[Atelier] owner code email not sent:', sent.error)
    throw new OwnerError(503, 'email_failed', 'We couldn’t send the code right now. Try again in a few minutes.')
  }
  return { maskedEmail: maskEmail(email), resendInSec: RESEND_COOLDOWN_MS / 1000, expiresInSec: OTP_TTL_MS / 1000 }
}

/**
 * Screen A (activation) and Forgot password: check code + email, then email a code.
 * @param {{ code: string, email: string, purpose: 'activation'|'reset', ip: string }} p
 */
export async function startVerification({ code, email, purpose, ip }) {
  const e = normEmail(email)
  const c = normCode(code)
  // Forgot password needs only the email (like the shopper and store apps):
  // the code goes to that inbox. Activation still needs the store code.
  const byEmailOnly = purpose === 'reset' && !c
  const mismatch = byEmailOnly
    ? new OwnerError(400, 'mismatch', 'We couldn’t find an owner account for that email. Check it and try again.')
    : new OwnerError(400, 'mismatch', MISMATCH)
  if (!isEmail(e) || (!c && !byEmailOnly)) throw mismatch
  limit('owner-verify-ip', ip, 20)
  limit('owner-verify-email', e, 5)

  const company = byEmailOnly ? await companyForEmail(e) : await companyForCodeAndEmail(c, e)
  if (!company) throw mismatch
  if (company.status === 'inactive') throw await inactiveCompanyError(company.company_id)
  let owner = await ownerForCompany(company.company_id)
  if (owner?.status === 'blocked') throw new OwnerError(403, 'owner_blocked', BLOCKED)
  if (purpose === 'activation' && owner?.activated_at) {
    throw new OwnerError(409, 'already_active', 'This account is already active. Log in instead.')
  }
  if (purpose === 'reset' && !owner?.activated_at) {
    throw new OwnerError(409, 'not_activated', NOT_ACTIVE)
  }
  if (await isStoreLogin(e)) {
    throw new OwnerError(409, 'store_login', 'This email is used as a store login, so it can’t also be the owner login. Ask Atelier support to change the owner email.')
  }

  const supabase = db()
  if (!owner) {
    const { error } = await supabase.from('b2b_owners').insert({
      company_id: company.company_id, email: e,
      name: company.primary_contact_name || null, phone: company.primary_contact || null,
      notify_prefs: prefsOf(null),
    })
    if (error && error.code !== '23505') check(error) // 23505: created by a parallel request
  } else if (!owner.activated_at && owner.email !== e) {
    check((await supabase.from('b2b_owners').update({ email: e, updated_at: new Date().toISOString() }).eq('owner_id', owner.owner_id)).error)
  }
  return issueCode(company.company_id, e, purpose)
}

/** Screen B: "Resend code" (60 s apart, at most 3 resends per 30 minutes). */
export async function resendCode({ email, purpose, ip }) {
  const e = normEmail(email)
  if (!isEmail(e) || !['activation', 'reset'].includes(purpose)) throw new OwnerError(400, 'restart', 'Start again — enter your store code and email.')
  limit('owner-resend-ip', ip, 15)
  const since = new Date(Date.now() - 30 * MIN).toISOString()
  const { data: rows, error } = await db().from('b2b_owner_otps')
    .select('id, company_id, created_at, token_hash').eq('email', e).eq('purpose', purpose)
    .gte('created_at', since).order('created_at', { ascending: false }).limit(10)
  check(error)
  const latest = rows?.[0]
  if (!latest || latest.token_hash) throw new OwnerError(410, 'restart', 'Start again — enter your store code and email.')
  const wait = RESEND_COOLDOWN_MS - (Date.now() - Date.parse(latest.created_at))
  if (wait > 0) throw new OwnerError(429, 'cooldown', 'Wait a moment before asking for another code.', { retryInSec: Math.ceil(wait / 1000) })
  if (rows.length >= 1 + MAX_RESENDS) {
    throw new OwnerError(429, 'too_many_resends', 'You’ve asked for too many codes. Try again in 30 minutes.')
  }
  const owner = await ownerForCompany(latest.company_id)
  if (purpose === 'activation' && owner?.activated_at) throw new OwnerError(409, 'already_active', 'This account is already active. Log in instead.')
  return issueCode(latest.company_id, e, purpose)
}

/** Screen B: check the 6-digit code → a 15-minute token for Screen C. */
export async function confirmCode({ email, code, purpose, ip }) {
  const e = normEmail(email)
  const c = String(code ?? '').replace(/\D/g, '')
  if (!isEmail(e) || !CODE_PURPOSES.includes(purpose)) throw new OwnerError(400, 'restart', 'Start again — enter your store code and email.')
  limit('owner-confirm-ip', ip, 40)
  limit('owner-confirm-email', e, 15)

  const supabase = db()
  const since = new Date(Date.now() - 30 * MIN).toISOString()
  const { data: rows, error } = await supabase.from('b2b_owner_otps')
    .select('id, code_hash, expires_at, attempts, consumed_at, token_hash, created_at').eq('email', e).eq('purpose', purpose)
    .gte('created_at', since).order('created_at', { ascending: false }).limit(10)
  check(error)
  const live = (rows ?? []).find((r) => !r.consumed_at)
  const expired = () => new OwnerError(410, 'expired', 'This code has expired. Send a new one.')
  if (!live) throw expired()
  if (Date.parse(live.expires_at) <= Date.now()) {
    await supabase.from('b2b_owner_otps').update({ consumed_at: new Date().toISOString() }).eq('id', live.id)
    throw expired()
  }
  const hash = /^\d{6}$/.test(c) ? otpHash(e, purpose, c) : null
  if (!hash || !sameSecret(hash, live.code_hash)) {
    // A code from an older email (replaced by a resend) is reported as expired.
    if (hash && (rows ?? []).some((r) => r.id !== live.id && sameSecret(hash, r.code_hash))) throw expired()
    const attempts = live.attempts + 1
    const left = OTP_MAX_ATTEMPTS - attempts
    await supabase.from('b2b_owner_otps').update({
      attempts, ...(left <= 0 ? { consumed_at: new Date().toISOString() } : {}),
    }).eq('id', live.id)
    if (left <= 0) throw new OwnerError(400, 'too_many_tries', 'That code isn’t right, and it can’t be used again. Send a new one.')
    throw new OwnerError(400, 'wrong_code', `That code isn’t right. ${left} attempt${left === 1 ? '' : 's'} left.`, { attemptsLeft: left })
  }
  // A profile code only confirms the change in hand: no token for Screen C.
  const token = TOKEN_PURPOSES.includes(purpose) ? newSecret() : null
  const { data: used, error: uErr } = await supabase.from('b2b_owner_otps').update({
    consumed_at: new Date().toISOString(),
    ...(token ? { token_hash: keyedHash('token', token), token_expires_at: new Date(Date.now() + TOKEN_TTL_MS).toISOString() } : {}),
  }).eq('id', live.id).is('consumed_at', null).select('id')
  check(uErr)
  if (!used?.length) throw expired()
  return token ? { token, expiresInSec: TOKEN_TTL_MS / 1000 } : { ok: true }
}

async function tokenRow(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null
  const { data, error } = await db().from('b2b_owner_otps').select('*')
    .eq('token_hash', keyedHash('token', token)).maybeSingle()
  check(error)
  return data ?? null
}

/** Screen C, checked when the tab regains focus: is this token still usable? */
export async function tokenStatus(token) {
  const row = await tokenRow(token)
  if (!row || !TOKEN_PURPOSES.includes(row.purpose) || row.token_used_at || Date.parse(row.token_expires_at) <= Date.now()) {
    const owner = row ? await ownerForCompany(row.company_id) : null
    if (row?.purpose === 'activation' && owner?.activated_at) return { valid: false, reason: 'already_active' }
    return { valid: false, reason: 'token_expired' }
  }
  if (row.purpose === 'activation') {
    const owner = await ownerForCompany(row.company_id)
    if (owner?.activated_at) return { valid: false, reason: 'already_active' }
  }
  return { valid: true, purpose: row.purpose }
}

// ── Cognito sign-ins (lib/auth.mjs) ──────────────────────────────────────────

/** A sign-in for this email + password, or null. */
async function passwordSession(email, password) {
  if (!serviceDb() || !authConfigured()) throw new OwnerError(503, 'no_database', 'The owner portal is not available right now.')
  try {
    return await signInWithPassword(email, password)
  } catch (err) {
    // Sign-in itself failing (rate limit, outage, network) is not a wrong
    // password: say so, and don't count it toward the owner's lockout.
    if (!(err instanceof AuthError) || err.status === 429 || err.status >= 500) {
      console.error(`[Atelier] owner password check unavailable (${err?.code ?? 'error'}): ${err?.message}`)
      throw new OwnerError(503, 'auth_unavailable', 'Sign-in isn’t available right now. Try again in a few minutes.')
    }
    // A wrong password is routine; anything else (unconfirmed, banned) is worth a line in the log.
    if (err.code !== 'invalid_credentials') console.warn(`[Atelier] owner password check refused (${err.code}): ${err.message}`)
    return null
  }
}

/** True when the password is the owner's current one (the check sign-in is ended at once). */
async function passwordIsCurrent(email, password) {
  const s = await passwordSession(email, password)
  if (!s) return false
  await revoke(s.refresh_token)
  return true
}

/**
 * Record a sign-in as an owner session and return what the app needs to adopt
 * it (auth.setSession in the app). New browser → "New sign-in" alert.
 */
async function startOwnerSession(owner, session, { remember, userAgent, ip, alertNewDevice }) {
  const sid = sessionIdOf(session.access_token)
  if (!sid) throw new Error('owner sign-in: the token has no origin_jti (turn on token revocation in the Cognito app client)')
  const supabase = db()
  const device = describeUserAgent(userAgent)
  let known = true
  if (alertNewDevice) {
    const { data: prior } = await supabase.from('b2b_owner_sessions').select('user_agent')
      .eq('owner_id', owner.owner_id).order('created_at', { ascending: false }).limit(50)
    known = !prior?.length || prior.some((p) => describeUserAgent(p.user_agent) === device)
  }
  const expiresAt = new Date(Date.now() + (remember ? SESSION_LONG_MS : SESSION_SHORT_MS)).toISOString()
  check((await supabase.from('b2b_owner_sessions').insert({
    session_id: sid, owner_id: owner.owner_id, user_id: session.user.id, remember: !!remember,
    expires_at: expiresAt, user_agent: userAgent ? String(userAgent).slice(0, 400) : null, ip: ip ? String(ip).slice(0, 64) : null,
  })).error)
  if (!known) {
    notifyOwner({
      companyId: owner.company_id, category: 'account', critical: true,
      title: 'New sign-in to your owner account',
      body: `New sign-in from ${device}. If this wasn’t you, change your password in Profile → Security.`,
      link: { screen: 'profile', section: 'security' },
    })
  }
  return {
    accessToken: session.access_token, refreshToken: session.refresh_token,
    expiresAt: session.expires_at, sessionExpiresAt: expiresAt,
  }
}

/**
 * The owner session behind an access token, or null when it isn't one (never
 * recorded, signed out, past its 24 h / 30 day lifetime, owner not active).
 * Used by lib/identity.mjs (ownerOf).
 */
export async function findOwnerSession(userId, sessionId) {
  const supabase = serviceDb()
  if (!supabase || !userId || !sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId)) return null
  const { data: row, error } = await supabase.from('b2b_owner_sessions')
    .select('*, b2b_owners(*, b2b_companies(' + COMPANY_COLS + '))').eq('session_id', sessionId).maybeSingle()
  if (error) {
    if (isMissingSchema(error)) return null
    throw error
  }
  if (!row || row.user_id !== userId || row.revoked_at || Date.parse(row.expires_at) <= Date.now()) return null
  const owner = row.b2b_owners
  if (!owner?.activated_at || owner.user_id !== userId || !owner.b2b_companies || owner.status === 'blocked') return null
  if (Date.now() - Date.parse(row.last_seen_at) > 5 * MIN) {
    supabase.from('b2b_owner_sessions').update({ last_seen_at: new Date().toISOString() }).eq('session_id', sessionId)
      .then(({ error: e }) => { if (e) console.warn('[Atelier] owner session touch failed:', e.message) })
  }
  const { b2b_companies: company, ...ownerRow } = owner
  const { b2b_owners: _o, ...session } = row
  return { session, owner: ownerRow, company }
}

// ── Screen C: create / reset the password ────────────────────────────────────

/**
 * Activation: creates (or reuses) the Cognito user, activates the owner and
 * signs them in. Reset: changes the password, ends every other session, signs in.
 */
export async function setPassword({ token, password, userAgent, ip }) {
  limit('owner-password-ip', ip, 20)
  const row = await tokenRow(token)
  const expired = new OwnerError(410, 'token_expired', 'Your session expired. Verify again.')
  if (!row || !TOKEN_PURPOSES.includes(row.purpose) || Date.parse(row.token_expires_at ?? 0) <= Date.now()) throw expired
  const company = (await db().from('b2b_companies').select(COMPANY_COLS).eq('company_id', row.company_id).maybeSingle()).data
  const owner = await ownerForCompany(row.company_id)
  if (!company || !owner) throw expired
  if (row.purpose === 'activation' && owner.activated_at) {
    throw new OwnerError(409, 'already_active', 'Your account is already active. Log in instead.')
  }
  if (row.token_used_at) throw expired
  const problems = passwordProblems(password)
  if (problems.length) throw new OwnerError(400, 'weak_password', 'Choose a stronger password.', { problems })
  if (row.purpose === 'reset' && (!owner.activated_at || !owner.user_id)) throw new OwnerError(409, 'not_activated', NOT_ACTIVE)
  if (row.purpose === 'reset' && await passwordIsCurrent(owner.email, password)) {
    throw new OwnerError(400, 'same_password', 'Your new password can’t be the same as your current one.')
  }

  const supabase = db()
  // Use the token exactly once, even with two tabs submitting together.
  const { data: claimed, error: cErr } = await supabase.from('b2b_owner_otps')
    .update({ token_used_at: new Date().toISOString() }).eq('id', row.id).is('token_used_at', null).select('id')
  check(cErr)
  if (!claimed?.length) {
    const again = await ownerForCompany(row.company_id)
    if (row.purpose === 'activation' && again?.activated_at) throw new OwnerError(409, 'already_active', 'Your account is already active. Log in instead.')
    throw expired
  }
  const release = () => supabase.from('b2b_owner_otps').update({ token_used_at: null }).eq('id', row.id)

  if (row.purpose === 'activation') {
    let userId
    try {
      const existing = (await userByEmail(row.email))?.id ?? null
      if (existing) {
        const { error } = await authAdmin.updateUserById(existing, { password, email_confirm: true })
        if (error) throw error
        userId = existing
      } else {
        const { data, error } = await authAdmin.createUser({
          email: row.email, password, email_confirm: true, user_metadata: { name: owner.name || company.primary_contact_name || '' },
        })
        if (error) throw error
        userId = data.user.id
      }
      const { error: oErr } = await supabase.from('b2b_owners').update({
        user_id: userId, email: row.email, activated_at: new Date().toISOString(), email_verified_at: new Date().toISOString(),
        failed_logins: 0, failed_login_since: null, locked_until: null, updated_at: new Date().toISOString(),
      }).eq('owner_id', owner.owner_id)
      if (oErr?.code === '23505') throw new OwnerError(409, 'email_in_use', 'This email already owns another organization on Atelier — contact Atelier support.')
      check(oErr)
    } catch (err) {
      await release()
      throw err
    }
    await audit({ ownerId: owner.owner_id, companyId: owner.company_id }, 'account_activated')
    const name = company.brand_name || company.company_name
    sendEmail({
      to: row.email, subject: 'Your Atelier owner account is active',
      body: `Your owner account for ${name} is active. Sign in with ${row.email} and the password you just created.\n\n` +
        'From the owner portal you can invite your stores and follow their devices, credits and payments.',
    }).then((r) => { if (r.status === 'failed') console.warn('[Atelier] activation email failed:', r.error) })
    notifyOwner({
      companyId: owner.company_id, category: 'account', noEmail: true,
      title: 'Your owner account is active', body: `Welcome to Atelier. Invite your first store from Add Store.`,
      link: { screen: 'add-store' },
    })
  } else {
    try {
      const { error } = await authAdmin.updateUserById(owner.user_id, { password })
      if (error) throw error
    } catch (err) {
      await release()
      throw err
    }
    await signOutEverywhere(owner.user_id)
    await supabase.from('b2b_owner_sessions').update({ revoked_at: new Date().toISOString() })
      .eq('owner_id', owner.owner_id).is('revoked_at', null)
    await supabase.from('b2b_owners').update({
      failed_logins: 0, failed_login_since: null, locked_until: null, updated_at: new Date().toISOString(),
    }).eq('owner_id', owner.owner_id)
    await audit({ ownerId: owner.owner_id, companyId: owner.company_id }, 'password_reset')
    notifyOwner({
      companyId: owner.company_id, category: 'account', critical: true,
      title: 'Your password was changed',
      body: 'Your Atelier owner password was changed and every other device was signed out. If this wasn’t you, contact Atelier support right away.',
      link: { screen: 'profile', section: 'security' },
    })
  }

  const fresh = await ownerForCompany(row.company_id)
  const session = await passwordSession(fresh.email, password)
  if (!session) throw new OwnerError(502, 'sign_in_failed', 'Your password is set, but signing in failed. Log in with your new password.')
  return { session: await startOwnerSession(fresh, session, { remember: false, userAgent, ip, alertNewDevice: false }) }
}

// ── Owner login / logout ─────────────────────────────────────────────────────

export async function login({ email, password, remember, userAgent, ip }) {
  const e = normEmail(email)
  if (!isEmail(e) || typeof password !== 'string' || !password) throw new OwnerError(401, 'bad_credentials', BAD_LOGIN)
  limit('owner-login-ip', ip, 30)
  const company = await companyForEmail(e)
  if (!company) throw new OwnerError(401, 'bad_credentials', BAD_LOGIN)
  const owner = await ownerForCompany(company.company_id)
  if (!owner?.activated_at || !owner.user_id) throw new OwnerError(403, 'not_activated', NOT_ACTIVE)
  if (company.status === 'inactive') throw await inactiveCompanyError(company.company_id)
  if (owner.status === 'blocked') throw new OwnerError(403, 'owner_blocked', BLOCKED)
  if (owner.locked_until && Date.parse(owner.locked_until) > Date.now()) {
    throw new OwnerError(429, 'locked', TOO_MANY, { retryInSec: Math.ceil((Date.parse(owner.locked_until) - Date.now()) / 1000) })
  }

  const supabase = db()
  const session = await passwordSession(owner.email, password)
  if (!session || session.user?.id !== owner.user_id) {
    if (session) await revoke(session.refresh_token)
    const inWindow = owner.failed_login_since && Date.now() - Date.parse(owner.failed_login_since) < WINDOW_MS
    const count = (inWindow ? owner.failed_logins : 0) + 1
    const locks = count >= LOGIN_MAX_FAILS
    await supabase.from('b2b_owners').update(locks
      ? { failed_logins: 0, failed_login_since: null, locked_until: new Date(Date.now() + LOCK_MS).toISOString() }
      : { failed_logins: count, failed_login_since: inWindow ? owner.failed_login_since : new Date().toISOString() },
    ).eq('owner_id', owner.owner_id)
    if (locks) {
      notifyOwner({
        companyId: owner.company_id, category: 'account', critical: true,
        title: 'Sign-in to your owner account was locked',
        body: 'We locked sign-in to your Atelier owner account for 15 minutes after 5 wrong passwords. If this wasn’t you, reset your password from the sign-in page.',
        link: { screen: 'profile', section: 'security' },
      })
      throw new OwnerError(429, 'locked', TOO_MANY, { retryInSec: LOCK_MS / 1000 })
    }
    throw new OwnerError(401, 'bad_credentials', BAD_LOGIN)
  }
  await supabase.from('b2b_owners').update({
    failed_logins: 0, failed_login_since: null, locked_until: null, last_login_at: new Date().toISOString(),
  }).eq('owner_id', owner.owner_id)
  return { session: await startOwnerSession(owner, session, { remember, userAgent, ip, alertNewDevice: true }) }
}

export async function logout(ctx) {
  const supabase = db()
  await supabase.from('b2b_owner_sessions').update({ revoked_at: new Date().toISOString() }).eq('session_id', ctx.session.session_id)
  // The app then ends the sign-in itself (POST /api/auth/sign-out with its refresh token).
}

// ── Profile ──────────────────────────────────────────────────────────────────

export async function getProfile(ctx) {
  const { count, error } = await db().from('b2b_stores').select('store_id', { count: 'exact', head: true })
    .eq('company_id', ctx.company.company_id)
  check(error)
  const o = ctx.owner
  const c = ctx.company
  return {
    owner: { id: o.owner_id, name: o.name ?? '', email: o.email, phone: o.phone ?? '', activatedAt: o.activated_at },
    organization: {
      id: c.company_id, name: c.brand_name || c.company_name, legalName: c.company_name,
      logoUrl: await logoLink(c.logo_url), code: c.company_code,
    },
    totalStores: count ?? 0,
    notifyPrefs: prefsOf(o.notify_prefs),
    dataTerms: await dataTermsStatus(ctx),
  }
}

// ── Company logo ─────────────────────────────────────────────────────────────
// One per company (lib/companyLogo.mjs): the owner sets it, and the owner portal
// and every store of the company show it.

/** Set the company's logo from a data URI (PNG, JPEG or WebP, up to 2 MB). Answers { logoUrl }. */
export async function setCompanyLogo(ctx, dataUri) {
  const companyId = ctx.company.company_id
  const logo = prepareLogo(companyId, dataUri)
  if (logo.error === 'too_big') throw new OwnerError(400, 'logo_too_big', `Choose a logo under ${LOGO_MAX_BYTES / 1024 / 1024} MB.`)
  if (logo.error) throw new OwnerError(400, 'logo_not_image', 'Choose a PNG, JPEG or WebP image for the logo.')
  const storage = db().storage.from(LOGO_BUCKET)
  const { error: upErr } = await storage.upload(logo.path, logo.bytes, { contentType: logo.contentType, upsert: true })
  if (upErr) throw new Error(`logo upload: ${upErr.message}`)
  const old = storedLogoPath(ctx.company.logo_url, companyId)
  const { error } = await db().from('b2b_companies').update({ logo_url: logo.value }).eq('company_id', companyId)
  if (error) {
    await storage.remove([logo.path]).catch(() => {})
    throw error
  }
  ctx.company.logo_url = logo.value
  if (old) await storage.remove([old]).catch((err) => console.warn('[Atelier] old company logo not removed:', err?.message))
  await audit(auditCtx(ctx), 'logo_changed')
  return { logoUrl: await logoLink(logo.value) }
}

/** Remove the company's logo (the portal and stores then show its initials). */
export async function removeCompanyLogo(ctx) {
  const companyId = ctx.company.company_id
  const old = storedLogoPath(ctx.company.logo_url, companyId)
  const { error } = await db().from('b2b_companies').update({ logo_url: null }).eq('company_id', companyId)
  if (error) throw error
  ctx.company.logo_url = null
  if (old) await db().storage.from(LOGO_BUCKET).remove([old]).catch((err) => console.warn('[Atelier] old company logo not removed:', err?.message))
  await audit(auditCtx(ctx), 'logo_removed')
  return { logoUrl: null }
}

// ── Customer Data Protection Terms ───────────────────────────────────────────
// The organization (the business, "the Customer") accepts the terms through its
// owner (supabase/migrations/data-protection-terms.sql). The text is the web
// app's /data-protection page (frontend/lib/legal.ts): a new version there
// means a new version here, and every organization is asked to accept again.
export const DATA_TERMS = { document: 'data_protection', version: '2026-12-18', path: '/data-protection' }

/**
 * Whether the organization accepted the current version:
 * { version, path, available, accepted: { at, name, email } | null }.
 * available is false until the migration runs; the portal keeps working then.
 */
export async function dataTermsStatus(ctx) {
  const base = { version: DATA_TERMS.version, path: DATA_TERMS.path }
  const { data, error } = await db().from('b2b_data_terms_acceptances')
    .select('accepted_at, accepted_name, accepted_email')
    .eq('company_id', ctx.company.company_id).eq('document', DATA_TERMS.document).eq('version', DATA_TERMS.version)
    .maybeSingle()
  if (error) {
    // Never take the whole portal down over this: report it as not available.
    if (!isMissingSchema(error)) console.warn('[Atelier] terms status failed:', error.message)
    return { ...base, available: false, accepted: null }
  }
  return {
    ...base, available: true,
    accepted: data ? { at: data.accepted_at, name: data.accepted_name, email: data.accepted_email } : null,
  }
}

/** The owner accepts the current terms for the organization. Body: { version, accept: true }. */
export async function acceptDataTerms(ctx, { version, accept, ip, userAgent }) {
  if (accept !== true) throw new OwnerError(400, 'not_accepted', 'Tick the box to accept the terms.')
  if (version !== DATA_TERMS.version) {
    throw new OwnerError(409, 'terms_changed', 'These terms have been updated. Reload the page and read the current version.')
  }
  const status = await dataTermsStatus(ctx)
  if (!status.available) {
    throw new OwnerError(503, 'not_set_up', 'Accepting the terms isn’t available yet. Try again later or contact Atelier support.')
  }
  if (status.accepted) return getProfile(ctx) // already accepted: nothing to do
  const { error } = await db().from('b2b_data_terms_acceptances').insert({
    company_id: ctx.company.company_id,
    owner_id: ctx.owner.owner_id,
    document: DATA_TERMS.document,
    version: DATA_TERMS.version,
    accepted_name: (ctx.owner.name ?? '').trim() || ctx.owner.email,
    accepted_email: ctx.owner.email,
    ip: ip ?? null,
    user_agent: userAgent ?? null,
  })
  // 23505: accepted a moment ago (another tab or device) — that counts.
  if (error && error.code !== '23505') check(error)
  if (!error) await audit(auditCtx(ctx), 'terms_accepted', null, { document: DATA_TERMS.document, version: DATA_TERMS.version })
  return getProfile(ctx)
}

/**
 * The name / phone an update would change, validated: { name?, phone? }, with
 * only the fields that differ from the owner's current ones.
 */
export function detailsChange(owner, { name, phone }) {
  const change = {}
  if (name !== undefined) {
    const n = String(name ?? '').trim()
    if (n.length < 1 || n.length > 80) throw new OwnerError(400, 'bad_name', 'Enter your name (up to 80 characters).', { field: 'name' })
    if (n !== (owner.name ?? '')) change.name = n
  }
  if (phone !== undefined) {
    const p = String(phone ?? '').trim()
    if (p && !/^\+?[0-9 ()-]{6,20}$/.test(p)) throw new OwnerError(400, 'bad_phone', 'Enter a valid phone number.', { field: 'phone' })
    if ((p || null) !== (owner.phone || null)) change.phone = p || null
  }
  return change
}

/**
 * Profile → Edit, step 1: email a 6-digit code to the owner's own address.
 * A new code voids the last.
 */
export async function sendProfileCode(ctx) {
  limit('owner-profile-code', ctx.owner.owner_id, 5)
  return issueCode(ctx.company.company_id, normEmail(ctx.owner.email), 'profile')
}

/**
 * Notification preferences save as they are. A change to the name or phone
 * needs the code from sendProfileCode (step 2 of Profile → Edit).
 */
export async function updateProfile(ctx, { name, phone, notifyPrefs, code, ip }) {
  const details = detailsChange(ctx.owner, { name, phone })
  const patch = { ...details }
  if (notifyPrefs !== undefined) patch.notify_prefs = cleanPrefs(notifyPrefs, ctx.owner.notify_prefs)
  if (!Object.keys(patch).length) return getProfile(ctx)
  const changed = Object.keys(details)
  if (changed.length) {
    if (typeof code !== 'string' || !code) {
      throw new OwnerError(400, 'code_required', 'Confirm this change with a code from your email: reload the page and use Edit.', { field: 'code' })
    }
    // Checked after the fields, so a code isn't used up on a change we'd refuse.
    await confirmCode({ email: ctx.owner.email, code, purpose: 'profile', ip })
  }
  patch.updated_at = new Date().toISOString()
  const { data, error } = await db().from('b2b_owners').update(patch).eq('owner_id', ctx.owner.owner_id).select('*').single()
  check(error)
  if (changed.length) {
    await audit(auditCtx(ctx), 'profile_updated', null, { ...details, verified: 'email_code' })
    const what = changed.length === 2 ? 'name and phone number' : changed[0] === 'name' ? 'name' : 'phone number'
    notifyOwner({
      companyId: ctx.company.company_id, category: 'account', critical: true,
      title: 'Your account details were changed',
      body: `The ${what} on your Atelier owner account was changed. If this wasn’t you, contact Atelier support right away.`,
      link: { screen: 'profile' },
    })
  }
  return getProfile({ ...ctx, owner: data })
}

/**
 * Profile → Change password, step 1: email a 6-digit code to the owner's own
 * address (the same 'reset' code as Forgot password). A new code voids the last.
 */
export async function sendChangePasswordCode(ctx) {
  limit('owner-change-code', ctx.owner.owner_id, 5)
  return issueCode(ctx.company.company_id, normEmail(ctx.owner.email), 'reset')
}

/**
 * Profile → Change password, step 2. Body { code, next }: the emailed code
 * proves it's the owner (the shopper and store apps work the same way). Older
 * app builds send { current, next } instead. Ends every other session.
 */
export async function changePassword(ctx, { current, next, code, ip }) {
  limit('owner-change-password', ctx.owner.owner_id, 5)
  const byCode = typeof code === 'string' && code.length > 0
  if (!byCode && (typeof current !== 'string' || !current)) throw new OwnerError(400, 'wrong_password', 'Enter your current password.', { field: 'current' })
  const problems = passwordProblems(next)
  if (problems.length) throw new OwnerError(400, 'weak_password', 'Choose a stronger password.', { problems, field: 'next' })
  if (byCode) {
    // Check the password first, so a code isn't used up on a password we'd refuse.
    if (await passwordIsCurrent(ctx.owner.email, next)) {
      throw new OwnerError(400, 'same_password', 'Your new password can’t be the same as your current one.', { field: 'next' })
    }
    await confirmCode({ email: ctx.owner.email, code, purpose: 'reset', ip })
  } else {
    if (current === next) throw new OwnerError(400, 'same_password', 'Your new password can’t be the same as your current one.', { field: 'next' })
    if (!await passwordIsCurrent(ctx.owner.email, current)) {
      throw new OwnerError(400, 'wrong_password', 'Your current password is incorrect.', { field: 'current' })
    }
  }
  const { error } = await authAdmin.updateUserById(ctx.user.id, { password: next })
  if (error) throw error
  await revokeOtherSessions(ctx, { quiet: true })
  await audit(auditCtx(ctx), 'password_changed')
  notifyOwner({
    companyId: ctx.company.company_id, category: 'account', critical: true,
    title: 'Your password was changed',
    body: 'Your Atelier owner password was changed and your other devices were signed out. If this wasn’t you, contact Atelier support right away.',
    link: { screen: 'profile', section: 'security' },
  })
}

export async function listSessions(ctx) {
  const { data, error } = await db().from('b2b_owner_sessions').select('*')
    .eq('owner_id', ctx.owner.owner_id).is('revoked_at', null).gt('expires_at', new Date().toISOString())
    .order('last_seen_at', { ascending: false }).limit(50)
  check(error)
  return (data ?? []).map((s) => ({
    id: s.session_id, device: describeUserAgent(s.user_agent), createdAt: s.created_at,
    lastActiveAt: s.last_seen_at, expiresAt: s.expires_at, remember: s.remember,
    current: s.session_id === ctx.session.session_id,
  }))
}

/** "Sign out of all other devices". */
export async function revokeOtherSessions(ctx, { quiet = false } = {}) {
  // Cognito can't end some sign-ins and keep one, so the other sessions end
  // here: every owner request checks its b2b_owner_sessions row (findOwnerSession).
  const supabase = db()
  check((await supabase.from('b2b_owner_sessions').update({ revoked_at: new Date().toISOString() })
    .eq('owner_id', ctx.owner.owner_id).neq('session_id', ctx.session.session_id).is('revoked_at', null)).error)
  if (!quiet) await audit(auditCtx(ctx), 'sessions_revoked')
}

/**
 * Profile → Delete company account, step 1: email a 6-digit code to the owner.
 * Step 2 is deleteCompanyAccount (ownerAccount.mjs), which checks it.
 */
export async function sendDeleteAccountCode(ctx) {
  limit('owner-delete-code', ctx.owner.owner_id, 5)
  return issueCode(ctx.company.company_id, normEmail(ctx.owner.email), 'delete_account')
}

/** Step 2's check of the code (it never yields a token). */
export function confirmDeleteAccountCode(ctx, code, ip) {
  return confirmCode({ email: ctx.owner.email, code, purpose: 'delete_account', ip })
}

/** End every session of the owner, this one included (the account is gone). */
export async function endAllOwnerSessions(ctx) {
  const supabase = db()
  await signOutEverywhere(ctx.user.id)
  check((await supabase.from('b2b_owner_sessions').update({ revoked_at: new Date().toISOString() })
    .eq('owner_id', ctx.owner.owner_id).is('revoked_at', null)).error)
}
