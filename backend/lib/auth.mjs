import crypto from 'node:crypto'
import {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand, AdminSetUserPasswordCommand, AdminUpdateUserAttributesCommand,
  AdminInitiateAuthCommand, AdminUserGlobalSignOutCommand, AdminDisableUserCommand, AdminEnableUserCommand,
  AdminDeleteUserCommand, AdminGetUserCommand, RevokeTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider'
import { CognitoJwtVerifier } from 'aws-jwt-verify'
import { serviceDb } from './db.mjs'

// =============================================================================
// Sign-in on Amazon Cognito. Cognito keeps the passwords and issues the tokens;
// the API does every step for the app (the app never talks to Cognito):
//
//   signUp → our emailed code → verify → session        (auth_email_codes)
//   signInWithPassword / refresh / revoke (sign out)
//   recovery code → new password                         (forgot / change password)
//   admin: createUser, updateUserById (password, confirm, ban), getUserById,
//          deleteUser, signOutEverywhere
//
// Each account is also a row in auth.users on RDS (supabase/aws/rds-compat.sql),
// so the tables' links to auth.users, the signup triggers and auth.uid() in SQL
// functions work as they did on Supabase. The account's id is that row's id;
// auth.users.cognito_sub says which Cognito user signs in as it. A new account
// gets id = its Cognito sub. An account copied from Supabase keeps its old id
// and is linked to a Cognito user the first time its owner proves the email
// (a reset code, an owner or invite code, or a verified sign-in).
// In Cognito the username is the email address, so calls name users by email.
//
// Codes go out by email from the API (lib/email.mjs), never through Cognito.
//
// Env: COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID (an app client with no secret,
// ALLOW_ADMIN_USER_PASSWORD_AUTH + ALLOW_REFRESH_TOKEN_AUTH, token revocation
// on), AWS_REGION. AWS credentials: the API's key (AWS_ACCESS_KEY_ID /
// AWS_SECRET_ACCESS_KEY) or a local AWS profile.
// =============================================================================

export class AuthError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

const poolId = () => (process.env.COGNITO_USER_POOL_ID || '').trim()
const clientId = () => (process.env.COGNITO_CLIENT_ID || '').trim()
const region = () => (process.env.AWS_REGION || poolId().split('_')[0] || 'ap-south-1').trim()

/** True when Cognito is configured (otherwise nobody can sign in). */
export function authConfigured() {
  return !!(poolId() && clientId())
}

let cognito = null
let cognitoFor = ''
function idp() {
  if (!cognito || cognitoFor !== region()) {
    cognito = new CognitoIdentityProviderClient({ region: region() })
    cognitoFor = region()
  }
  return cognito
}

let verifier = null
let verifierFor = ''
function tokenVerifier() {
  const key = `${poolId()}|${clientId()}`
  if (!verifier || verifierFor !== key) {
    verifier = CognitoJwtVerifier.create({ userPoolId: poolId(), tokenUse: 'access', clientId: clientId() })
    verifierFor = key
  }
  return verifier
}

const unavailable = () => new AuthError(503, 'auth_unavailable', 'Sign-in isn’t available right now. Try again in a few minutes.')

function mapCognitoError(err) {
  const name = err?.name ?? ''
  if (name === 'NotAuthorizedException' && /disabled/i.test(err.message ?? '')) return new AuthError(400, 'user_banned', 'This login has been switched off. Contact support.')
  if (name === 'NotAuthorizedException' || name === 'UserNotFoundException') return new AuthError(400, 'invalid_credentials', 'Invalid login credentials')
  if (name === 'InvalidPasswordException') return new AuthError(422, 'weak_password', 'Choose a stronger password: at least 8 characters, with a letter and a number.')
  if (name === 'TooManyRequestsException' || name === 'LimitExceededException') return new AuthError(429, 'over_request_rate_limit', 'Too many attempts — try again in a few minutes.')
  if (name === 'UsernameExistsException' || name === 'AliasExistsException') return new AuthError(422, 'email_exists', 'A user with this email address has already been registered')
  if (name === 'PasswordResetRequiredException') return new AuthError(400, 'password_reset_required', 'Reset your password to sign in.')
  console.error(`[Atelier] Cognito error ${name}: ${err?.message}`)
  return unavailable()
}

async function send(command) {
  if (!authConfigured()) throw unavailable()
  try {
    return await idp().send(command)
  } catch (err) {
    throw mapCognitoError(err)
  }
}

const normEmail = (e) => String(e ?? '').trim().toLowerCase()

// ── tokens ───────────────────────────────────────────────────────────────────

const claimsOf = (token) => {
  try {
    return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'))
  } catch {
    return {}
  }
}

/** The sign-in a token belongs to: stays the same across refreshes (owner sessions key on it). */
export const sessionIdOf = (accessToken) => claimsOf(accessToken).origin_jti ?? null

async function toSession(result, fallbackRefresh = null) {
  const access = result.AccessToken
  const claims = claimsOf(access)
  const user = await userBySub(claims.sub)
  const now = Math.floor(Date.now() / 1000)
  return {
    access_token: access,
    refresh_token: result.RefreshToken ?? fallbackRefresh,
    expires_in: result.ExpiresIn,
    expires_at: now + (result.ExpiresIn ?? 3600),
    token_type: 'bearer',
    user: user ? publicUser(user) : { id: claims.sub, email: null },
  }
}

const publicUser = (u) => ({ id: u.id, email: u.email, email_confirmed_at: u.email_confirmed_at ?? null, user_metadata: u.raw_user_meta_data ?? {} })

// A verified token's user, by Cognito sub, briefly cached so a burst of requests does one lookup.
const userCache = new Map()
const USER_CACHE_MS = 30_000

/** The user behind a Cognito access token, or null (bad, expired, banned or deleted). */
export async function getUserFromToken(token) {
  if (!token || !authConfigured()) return null
  let claims
  try {
    claims = await tokenVerifier().verify(token)
  } catch {
    return null
  }
  const hit = userCache.get(claims.sub)
  let user = hit && Date.now() - hit.at < USER_CACHE_MS ? hit.user : undefined
  if (user === undefined) {
    user = await userBySub(claims.sub)
    userCache.set(claims.sub, { user, at: Date.now() })
    if (userCache.size > 5000) userCache.clear()
  }
  if (!user || (user.banned_until && Date.parse(user.banned_until) > Date.now())) return null
  return { id: user.id, email: user.email, phone: null, email_confirmed_at: user.email_confirmed_at, session_id: claims.origin_jti ?? null }
}

export function forgetCachedUser(id) {
  for (const [sub, hit] of userCache) if (sub === id || hit.user?.id === id) userCache.delete(sub)
}

// ── auth.users (the account rows on RDS) ─────────────────────────────────────

function db() {
  const d = serviceDb()
  if (!d) throw unavailable()
  return d
}

const USER_COLS = 'id::text, email, email_confirmed_at, banned_until, raw_user_meta_data, created_at, last_sign_in_at, cognito_sub'

export async function userById(id) {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null
  const { rows } = await db().query(`select ${USER_COLS} from auth.users where id = $1`, [id])
  return rows[0] ?? null
}

/** The account a Cognito user signs in as. */
export async function userBySub(sub) {
  if (!sub || !/^[0-9a-f-]{36}$/i.test(sub)) return null
  const { rows } = await db().query(`select ${USER_COLS} from auth.users where cognito_sub = $1`, [sub])
  return rows[0] ?? null
}

export async function userByEmail(email) {
  const { rows } = await db().query(`select ${USER_COLS} from auth.users where lower(email) = $1`, [normEmail(email)])
  return rows[0] ?? null
}

/** A new account row (id = its Cognito sub). The signup triggers fire on it. */
async function saveUserRow({ id, email, confirmed, metadata }) {
  await db().query(
    `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, cognito_sub, created_at, updated_at)
     values ($1, $2, case when $3 then now() end, coalesce($4::jsonb, '{}'::jsonb), $5, now(), now())
     on conflict (id) do update set email = excluded.email,
       email_confirmed_at = coalesce(auth.users.email_confirmed_at, excluded.email_confirmed_at),
       raw_user_meta_data = auth.users.raw_user_meta_data || excluded.raw_user_meta_data,
       cognito_sub = excluded.cognito_sub,
       updated_at = now()`,
    [id, normEmail(email), !!confirmed, metadata ? JSON.stringify(metadata) : null, String(id)])
}

/** Point an account at the Cognito user that signs in as it (after the email is proven). */
async function linkRow(row, sub) {
  if (!row || !sub || row.cognito_sub === sub) return
  await db().query('update auth.users set cognito_sub = $2, updated_at = now() where id = $1', [row.id, sub])
  forgetCachedUser(row.id)
}

/**
 * The account for this email, with a Cognito user that has this password
 * (made if missing, e.g. an account copied from Supabase). Only after the
 * email is proven (a code), or by the server for a new account.
 */
async function accountWithLogin(email, password, { confirmed, metadata = null }) {
  const e = normEmail(email)
  const sub = await ensureCognitoUser(e, password, { confirmed })
  const row = await userByEmail(e)
  if (row) await linkRow(row, sub)
  else await saveUserRow({ id: sub, email: e, confirmed, metadata })
  return (await userByEmail(e)).id
}

// ── Cognito users ────────────────────────────────────────────────────────────

async function cognitoUser(username) {
  try {
    const out = await idp().send(new AdminGetUserCommand({ UserPoolId: poolId(), Username: username }))
    const attrs = Object.fromEntries((out.UserAttributes ?? []).map((a) => [a.Name, a.Value]))
    return { sub: attrs.sub, email: attrs.email, verified: attrs.email_verified === 'true', enabled: out.Enabled !== false }
  } catch (err) {
    if (err?.name === 'UserNotFoundException') return null
    throw mapCognitoError(err)
  }
}

/** Create (or reuse an unconfirmed) Cognito user with this password; returns its id. */
async function ensureCognitoUser(email, password, { confirmed }) {
  let found = await cognitoUser(email)
  if (!found) {
    await send(new AdminCreateUserCommand({
      UserPoolId: poolId(), Username: email, MessageAction: 'SUPPRESS',
      UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: confirmed ? 'true' : 'false' }],
    }))
    found = await cognitoUser(email)
    if (!found) throw unavailable()
  } else if (confirmed && !found.verified) {
    await send(new AdminUpdateUserAttributesCommand({ UserPoolId: poolId(), Username: email, UserAttributes: [{ Name: 'email_verified', Value: 'true' }] }))
  }
  if (password) await send(new AdminSetUserPasswordCommand({ UserPoolId: poolId(), Username: email, Password: password, Permanent: true }))
  return found.sub
}

// ── emailed codes (auth_email_codes) ─────────────────────────────────────────

const CODE_TTL_MIN = 60
const CODE_MAX_ATTEMPTS = 5

function codeSecret() {
  const own = (process.env.OWNER_TOKEN_SECRET || process.env.FILE_LINK_SECRET || '').trim()
  if (own) return own
  if (process.env.NODE_ENV === 'production') throw new Error('OWNER_TOKEN_SECRET is not set')
  return 'atelier-local-codes'
}
const hashCode = (email, purpose, code) =>
  crypto.createHmac('sha256', codeSecret()).update(`${purpose}:${normEmail(email)}:${code}`).digest('hex')

/** A new 6-digit code for this email and purpose; older unused ones stop working. */
export async function issueCode(email, purpose) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
  const e = normEmail(email)
  await db().query('delete from public.auth_email_codes where email = $1 and purpose = $2 and used_at is null', [e, purpose])
  await db().query(
    `insert into public.auth_email_codes (email, purpose, code_hash, expires_at) values ($1, $2, $3, now() + make_interval(mins => $4))`,
    [e, purpose, hashCode(e, purpose, code), CODE_TTL_MIN])
  return code
}

/** Check a code; consume=true uses it up. Wrong codes count toward a limit. */
export async function checkCode(email, purpose, code, { consume = false } = {}) {
  const e = normEmail(email)
  const bad = new AuthError(400, 'otp_expired', 'That code isn’t right or has expired. Check it, or send a new one.')
  if (!/^\d{6}$/.test(String(code ?? '').trim())) throw bad
  const { rows } = await db().query(
    `select id, code_hash, attempts from public.auth_email_codes
      where email = $1 and purpose = $2 and used_at is null and expires_at > now() order by created_at desc limit 1`, [e, purpose])
  const row = rows[0]
  if (!row || row.attempts >= CODE_MAX_ATTEMPTS) throw bad
  const given = Buffer.from(hashCode(e, purpose, String(code).trim()))
  if (!crypto.timingSafeEqual(given, Buffer.from(row.code_hash))) {
    await db().query('update public.auth_email_codes set attempts = attempts + 1 where id = $1', [row.id])
    throw bad
  }
  if (consume) {
    const { rowCount } = await db().query('update public.auth_email_codes set used_at = now() where id = $1 and used_at is null', [row.id])
    if (!rowCount) throw bad
  }
}

// ── the flows ────────────────────────────────────────────────────────────────

/** Password sign-in. Throws AuthError (invalid_credentials, email_not_confirmed, user_banned…). */
export async function signInWithPassword(email, password) {
  const e = normEmail(email)
  const row = await userByEmail(e)
  if (row?.banned_until && Date.parse(row.banned_until) > Date.now()) throw new AuthError(400, 'user_banned', 'This login has been switched off. Contact support.')
  const out = await send(new AdminInitiateAuthCommand({
    UserPoolId: poolId(), ClientId: clientId(), AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: e, PASSWORD: String(password ?? '') },
  }))
  if (!out.AuthenticationResult?.AccessToken) {
    console.warn(`[Atelier] Cognito sign-in asked for a challenge (${out.ChallengeName}) — not supported`)
    throw new AuthError(400, 'invalid_credentials', 'Invalid login credentials')
  }
  const sub = claimsOf(out.AuthenticationResult.AccessToken).sub
  const verified = claimsOf(out.AuthenticationResult.IdToken).email_verified === true
  if (!row) await saveUserRow({ id: sub, email: e, confirmed: true }) // made in Cognito directly (console)
  else if (!row.email_confirmed_at) {
    await revoke(out.AuthenticationResult.RefreshToken)
    throw new AuthError(400, 'email_not_confirmed', 'Email not confirmed')
  } else if (row.cognito_sub !== sub) {
    // A Cognito user with this email but not yet this account's: only one whose email is proven.
    if (!verified) {
      await revoke(out.AuthenticationResult.RefreshToken)
      throw new AuthError(400, 'invalid_credentials', 'Invalid login credentials')
    }
    await linkRow(row, sub)
  }
  const id = row?.id ?? sub
  db().query('update auth.users set last_sign_in_at = now() where id = $1', [id]).catch(() => {})
  return toSession(out.AuthenticationResult)
}

export async function refreshSession(refreshToken) {
  if (!refreshToken) throw new AuthError(400, 'refresh_token_not_found', 'Sign in again.')
  let out
  try {
    out = await send(new AdminInitiateAuthCommand({
      UserPoolId: poolId(), ClientId: clientId(), AuthFlow: 'REFRESH_TOKEN_AUTH',
      AuthParameters: { REFRESH_TOKEN: String(refreshToken) },
    }))
  } catch (err) {
    if (err instanceof AuthError && err.code === 'invalid_credentials') throw new AuthError(401, 'refresh_token_not_found', 'Sign in again.')
    throw err
  }
  const session = await toSession(out.AuthenticationResult, refreshToken)
  const row = await userById(session.user.id)
  if (!row || (row.banned_until && Date.parse(row.banned_until) > Date.now())) throw new AuthError(401, 'refresh_token_not_found', 'Sign in again.')
  return session
}

/** End one sign-in (its refresh token and the access tokens it issued). Best-effort. */
export async function revoke(refreshToken) {
  if (!refreshToken || !authConfigured()) return
  try {
    await idp().send(new RevokeTokenCommand({ ClientId: clientId(), Token: String(refreshToken) }))
  } catch (err) {
    console.warn('[Atelier] revoking a sign-in failed:', err?.name, err?.message)
  }
}

/** End every sign-in of this user (password reset, ban). Best-effort. */
export async function signOutEverywhere(userId) {
  if (!userId || !authConfigured()) return
  try {
    const row = await userById(userId)
    if (row?.cognito_sub) await idp().send(new AdminUserGlobalSignOutCommand({ UserPoolId: poolId(), Username: row.email }))
  } catch (err) {
    if (err?.name !== 'UserNotFoundException') console.warn('[Atelier] global sign-out failed:', err?.name, err?.message)
  }
  forgetCachedUser(userId)
}

/**
 * Shopper sign-up: creates the account (unconfirmed) and emails a code.
 * An email that already has a confirmed account gets nothing new, and the
 * answer is the same either way (no "this email exists" leak).
 */
export async function signUp(email, password, metadata = {}) {
  const e = normEmail(email)
  const existing = await userByEmail(e)
  if (existing?.email_confirmed_at) return { codeSent: false, code: null }
  // An unconfirmed account can't sign in until the code is used, so linking it now is safe.
  await accountWithLogin(e, password, { confirmed: false, metadata })
  return { codeSent: true, code: await issueCode(e, 'signup') }
}

/** A fresh sign-up code for an unconfirmed account (null when there's nothing to confirm). */
export async function resendSignupCode(email) {
  const row = await userByEmail(email)
  if (!row || row.email_confirmed_at) return null
  return issueCode(email, 'signup')
}

/** Confirm a sign-up code; with the password (kept by the app since sign-up) it also signs in. */
export async function confirmSignup(email, code, password) {
  const e = normEmail(email)
  const row = await userByEmail(e)
  if (!row) throw new AuthError(400, 'otp_expired', 'That code isn’t right or has expired. Check it, or send a new one.')
  await checkCode(e, 'signup', code, { consume: true })
  await send(new AdminUpdateUserAttributesCommand({ UserPoolId: poolId(), Username: e, UserAttributes: [{ Name: 'email_verified', Value: 'true' }] }))
  await db().query('update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now() where id = $1', [row.id])
  if (!password) return null
  return signInWithPassword(e, password).catch(() => null)
}

/** Forgot / change password: set a new one with an emailed recovery code; ends other sign-ins, signs in. */
export async function resetPasswordWithCode(email, code, password) {
  const e = normEmail(email)
  const row = await userByEmail(e)
  if (!row) throw new AuthError(400, 'otp_expired', 'That code isn’t right or has expired. Check it, or send a new one.')
  await checkCode(e, 'recovery', code)
  // Supabase refused the same password; keep that rule.
  const same = await signInWithPassword(e, password).catch(() => null)
  if (same) {
    await revoke(same.refresh_token)
    throw new AuthError(422, 'same_password', 'New password should be different from the old password.')
  }
  await checkCode(e, 'recovery', code, { consume: true })
  // The code proves the inbox: the Cognito user is made if missing (an account
  // copied from Supabase), marked verified and linked, as a sign-up code would.
  await accountWithLogin(e, String(password ?? ''), { confirmed: true })
  await signOutEverywhere(row.id)
  if (!row.email_confirmed_at) {
    await db().query('update auth.users set email_confirmed_at = now() where id = $1 and email_confirmed_at is null', [row.id])
  }
  return signInWithPassword(e, password)
}

// ── admin (server-side account management) ───────────────────────────────────

const ok = (data) => ({ data, error: null })
const fail = (err) => ({ data: null, error: { status: err.status ?? 500, code: err.code ?? null, message: err.message } })

/**
 * The account calls the server made through Supabase's auth admin, with the
 * same names and { data, error } answers, so owner and store code read as before.
 */
export const authAdmin = {
  async createUser({ email, password, email_confirm: confirmed = false, user_metadata: metadata = {} }) {
    try {
      const e = normEmail(email)
      const existing = await userByEmail(e)
      if (existing) throw new AuthError(422, 'email_exists', 'A user with this email address has already been registered')
      const id = await accountWithLogin(e, password, { confirmed, metadata })
      return ok({ user: publicUser(await userById(id)) })
    } catch (err) {
      return fail(err)
    }
  },

  async updateUserById(id, { password, email_confirm: confirm, ban_duration: ban } = {}) {
    try {
      const row = await userById(id)
      if (!row) throw new AuthError(404, 'user_not_found', 'User not found')
      // Callers set a password only after the email is proven (owner or invite
      // code), so the Cognito user is made and linked here when missing.
      if (password) await accountWithLogin(row.email, password, { confirmed: !!confirm || !!row.email_confirmed_at })
      else if (confirm && row.cognito_sub) {
        await send(new AdminUpdateUserAttributesCommand({ UserPoolId: poolId(), Username: row.email, UserAttributes: [{ Name: 'email_verified', Value: 'true' }] }))
      }
      if (confirm) await db().query('update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()) where id = $1', [id])
      const hasLogin = !!(password || row.cognito_sub)
      if (ban === 'none') {
        if (hasLogin) await send(new AdminEnableUserCommand({ UserPoolId: poolId(), Username: row.email }))
        await db().query('update auth.users set banned_until = null where id = $1', [id])
      } else if (ban) {
        if (hasLogin) await send(new AdminDisableUserCommand({ UserPoolId: poolId(), Username: row.email }))
        await db().query(`update auth.users set banned_until = now() + interval '100 years' where id = $1`, [id])
        await signOutEverywhere(id)
      }
      forgetCachedUser(id)
      return ok({ user: publicUser(await userById(id)) })
    } catch (err) {
      return fail(err)
    }
  },

  async getUserById(id) {
    try {
      const row = await userById(id)
      if (!row) throw new AuthError(404, 'user_not_found', 'User not found')
      return ok({ user: { ...publicUser(row), confirmed_at: row.email_confirmed_at, banned_until: row.banned_until, created_at: row.created_at, last_sign_in_at: row.last_sign_in_at } })
    } catch (err) {
      return fail(err)
    }
  },

  /** Removes the login; the account's rows go with auth.users (on delete cascade). */
  async deleteUser(id) {
    try {
      const row = await userById(id)
      try {
        if (row?.email) await idp().send(new AdminDeleteUserCommand({ UserPoolId: poolId(), Username: row.email }))
      } catch (err) {
        if (err?.name !== 'UserNotFoundException') throw mapCognitoError(err)
      }
      await db().query('delete from auth.users where id = $1', [id])
      forgetCachedUser(id)
      return ok({})
    } catch (err) {
      return fail(err)
    }
  },

  /** A recovery code for this email (the caller emails it), as Supabase's generateLink gave one. */
  async generateLink({ type, email }) {
    try {
      if (type !== 'recovery') throw new AuthError(400, 'validation_failed', `Unsupported link type: ${type}`)
      const row = await userByEmail(email)
      if (!row) throw new AuthError(404, 'user_not_found', 'User not found')
      return ok({ properties: { email_otp: await issueCode(email, 'recovery') }, user: publicUser(row) })
    } catch (err) {
      return fail(err)
    }
  },
}
