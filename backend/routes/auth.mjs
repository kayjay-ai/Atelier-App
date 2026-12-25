import crypto from 'node:crypto'
import express from 'express'
import { allow, clientIp } from '../lib/rateLimit.mjs'
import { sendEmail } from '../lib/email.mjs'
import { serviceDb, isMissingSchema } from '../lib/db.mjs'
import {
  AuthError, signUp, resendSignupCode, confirmSignup, signInWithPassword,
  refreshSession, revoke, checkCode, resetPasswordWithCode,
  googleConfigured, googleAuthorizeUrl, cognitoLogoutUrl, signInWithGoogle, seal, unseal,
} from '../lib/auth.mjs'

// =============================================================================
// Sign-in for the app (lib/auth.mjs on Cognito). The app's lib/auth.ts calls
// these; a session is { access_token, refresh_token, expires_at, user }.
//
//   POST /api/auth/sign-up            { email, password, data? } → { session: null, codeSent }
//   POST /api/auth/verify             { email, code, password? } → { session | null }
//   POST /api/auth/resend             { email }                  → { sent: true }
//   POST /api/auth/sign-in            { email, password }        → { session }
//   POST /api/auth/refresh            { refresh_token }          → { session }
//   POST /api/auth/sign-out           { refresh_token }          → { ok: true }
//   POST /api/auth/recovery/check     { email, code }            → { ok: true }
//   POST /api/auth/recovery/complete  { email, code, password }  → { session }
//
//   GET  /api/auth/options            → { google }  (show "Continue with Google"?)
//   GET  /api/auth/google/start?to=&challenge=   browser → Cognito → Google
//   GET  /api/auth/google/callback    Cognito's callback; back to `to` with
//                                     #google=<handoff> or #google_error=<code>&message=
//   GET  /api/auth/google/signed-out  back from ending the Cognito session: on to Google again
//   POST /api/auth/google/finish      { handoff, verifier }      → { session }
//
// Google is for shoppers only: a store or owner login's email is refused.
// `to` is the app (atelier://auth) or the web app's /auth page. The app makes a
// secret (verifier) and sends only its SHA-256 (challenge) to start; the handoff
// works once, for 3 minutes, and only with that secret, so a link caught on the
// way back is no use to anyone else.
// Recovery codes are emailed by POST /api/auth/password-reset (routes/account.mjs).
// =============================================================================

const router = express.Router()
export default router

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RESEND_COOLDOWN_SEC = 60

function emailOf(req) {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  if (!EMAIL.test(email) || email.length > 254) throw new AuthError(400, 'validation_failed', 'Enter a valid email.')
  return email
}

function passwordOf(req, field = 'password') {
  const password = req.body?.[field]
  if (typeof password !== 'string' || password.length < 8) throw new AuthError(422, 'weak_password', 'Use at least 8 characters for your password.')
  if (password.length > 256) throw new AuthError(422, 'weak_password', 'That password is too long.')
  return password
}

function limited(key, id, n, windowMs) {
  if (!allow(key, id, n, windowMs)) throw new AuthError(429, 'over_request_rate_limit', 'Too many attempts — try again in a few minutes.')
}

/** Wrap a handler: AuthError → its status + { error, code } (503 when Cognito isn't configured); anything else → 503. */
function handle(label, fn) {
  return async (req, res) => {
    try {
      res.json(await fn(req, res))
    } catch (err) {
      if (err instanceof AuthError) return res.status(err.status).json({ error: err.message, code: err.code })
      console.error(`[Atelier] ${label} failed:`, err?.message)
      return res.status(503).json({ error: 'Sign-in isn’t available right now. Try again in a few minutes.', code: 'auth_unavailable' })
    }
  }
}

async function emailSignupCode(email, code) {
  const r = await sendEmail({
    to: email, subject: 'Your Atelier verification code', code,
    body: `Your code is ${code}. Enter it in Atelier to finish creating your account. It works once and expires in 1 hour.\n\n` +
      'If you didn’t sign up for Atelier, you can ignore this email.',
  })
  const delivered = r.status === 'sent' || (r.status === 'skipped' && process.env.NODE_ENV !== 'production')
  if (!delivered) {
    console.error('[Atelier] sign-up code not sent:', r.error)
    throw new AuthError(503, 'email_failed', 'We couldn’t send the code right now. Try again in a few minutes.')
  }
}

async function emailAccountExists(email) {
  const base = (process.env.APP_PUBLIC_URL || '').replace(/\/$/, '')
  const r = await sendEmail({
    to: email, subject: 'You already have an Atelier account',
    body: 'Someone, probably you, tried to create an Atelier account with this email. You already have one, so no new account was made.\n\n' +
      'To get in, sign in on the Atelier sign-in page. If you made your account with Google, choose “Continue with Google”. ' +
      'If you don’t remember your password, choose “Forgot password?” to set one.\n\n' +
      'If this wasn’t you, you can ignore this email — nothing has changed.',
    link: base ? { url: `${base}/auth`, label: 'Sign in to Atelier' } : null,
  })
  if (r.status !== 'sent' && r.status !== 'skipped') throw new Error(r.error ?? r.status)
}

router.post('/api/auth/sign-up', handle('sign-up', async (req) => {
  const email = emailOf(req)
  const password = passwordOf(req)
  limited('signup-ip', clientIp(req), 10, 60 * 60_000)
  limited('signup-email', email, 5, 60 * 60_000)
  const data = req.body?.data && typeof req.body.data === 'object' && JSON.stringify(req.body.data).length <= 1000 ? req.body.data : {}
  const { codeSent, code } = await signUp(email, password, data)
  if (codeSent && code) {
    allow('signup-resend', email, 1, RESEND_COOLDOWN_SEC * 1000) // starts the resend cooldown
    await emailSignupCode(email, code)
  } else if (!codeSent && allow('signup-exists', email, 1, 15 * 60_000)) {
    // Already an account (e.g. made with Google): tell the inbox's owner how to get in.
    // The app's answer stays the same, so the form can't show who has an account.
    await emailAccountExists(email).catch((err) => console.error('[Atelier] account-exists email not sent:', err?.message))
  }
  // The same answer whether or not the email already had an account.
  return { session: null, codeSent: true, resendInSec: RESEND_COOLDOWN_SEC }
}))

router.post('/api/auth/verify', handle('sign-up verify', async (req) => {
  const email = emailOf(req)
  limited('verify-ip', clientIp(req), 30, 15 * 60_000)
  const password = typeof req.body?.password === 'string' ? req.body.password : null
  const session = await confirmSignup(email, req.body?.code, password)
  return { session }
}))

router.post('/api/auth/resend', handle('sign-up resend', async (req) => {
  const email = emailOf(req)
  limited('signup-ip', clientIp(req), 10, 60 * 60_000)
  if (!allow('signup-resend', email, 1, RESEND_COOLDOWN_SEC * 1000)) {
    throw new AuthError(429, 'over_email_send_rate_limit', 'Wait a moment before asking for another code.')
  }
  const code = await resendSignupCode(email)
  if (code) await emailSignupCode(email, code)
  return { sent: true, resendInSec: RESEND_COOLDOWN_SEC }
}))

router.post('/api/auth/sign-in', handle('sign-in', async (req) => {
  const email = emailOf(req)
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  limited('signin-ip', clientIp(req), 30, 10 * 60_000)
  limited('signin-email', email, 10, 10 * 60_000)
  try {
    return { session: await signInWithPassword(email, password) }
  } catch (err) {
    // Right password, unconfirmed email: send a fresh code so the app can ask for it.
    if (err instanceof AuthError && err.code === 'email_not_confirmed' && allow('signup-resend', email, 1, RESEND_COOLDOWN_SEC * 1000)) {
      const code = await resendSignupCode(email).catch(() => null)
      if (code) await emailSignupCode(email, code).catch(() => {})
    }
    throw err
  }
}))

router.post('/api/auth/refresh', handle('token refresh', async (req) => {
  limited('refresh-ip', clientIp(req), 120, 10 * 60_000)
  return { session: await refreshSession(req.body?.refresh_token) }
}))

router.post('/api/auth/sign-out', handle('sign-out', async (req) => {
  await revoke(req.body?.refresh_token)
  return { ok: true }
}))

router.post('/api/auth/recovery/check', handle('recovery check', async (req) => {
  const email = emailOf(req)
  limited('recovery-ip', clientIp(req), 30, 15 * 60_000)
  await checkCode(email, 'recovery', req.body?.code)
  return { ok: true }
}))

router.post('/api/auth/recovery/complete', handle('password reset', async (req) => {
  const email = emailOf(req)
  const password = passwordOf(req)
  limited('recovery-ip', clientIp(req), 30, 15 * 60_000)
  return { session: await resetPasswordWithCode(email, req.body?.code, password) }
}))

// ── Google (shoppers) ────────────────────────────────────────────────────────

const GOOGLE_COOKIE = 'atelier_google'
const GOOGLE_FLOW_MS = 10 * 60_000
const HANDOFF_MS = 3 * 60_000
const sha256 = (text) => crypto.createHash('sha256').update(String(text)).digest('base64url')
const dev = () => process.env.NODE_ENV !== 'production'

const apiBase = (req) => (process.env.API_PUBLIC_URL || '').trim().replace(/\/$/, '') || `${req.protocol}://${req.get('host')}`
/** Registered in Cognito as the app client's callback URL. */
const callbackUrl = (req) => `${apiBase(req)}/api/auth/google/callback`
/** Registered in Cognito as an allowed sign-out URL. */
const signedOutUrl = (req) => `${apiBase(req)}/api/auth/google/signed-out`

/**
 * The API answers on more than one address, but Google always comes back to
 * callbackUrl(), and a cookie set on another address isn't sent there. This is
 * the same start link on that address, or null when the browser is already on it
 * (`moved` stops a loop if a proxy changes the Host header).
 */
function startOnCallbackHost(req, { to, challenge }) {
  const base = apiBase(req)
  if (req.query.moved || new URL(base).host === String(req.get('host') ?? '').toLowerCase()) return null
  return `${base}/api/auth/google/start?${new URLSearchParams({ to, challenge, moved: '1' })}`
}

function webOrigins() {
  const out = []
  for (const s of [...(process.env.CORS_ALLOWED_ORIGINS || '').split(','), process.env.APP_PUBLIC_URL || '']) {
    try { if (s.trim()) out.push(new URL(s.trim()).origin) } catch { /* not a URL */ }
  }
  return out
}

/** Where a Google sign-in may go back to, or null: the app, or the web app's /auth page. */
export function returnTarget(raw) {
  const to = String(raw ?? '')
  if (!to || to.length > 300) return null
  if (/^atelier:\/\/\/?auth$/.test(to)) return to
  let u
  try { u = new URL(to) } catch { return null }
  if (u.search || u.hash || u.username || u.password) return null
  if (dev() && u.protocol === 'exp:' && u.pathname.endsWith('/--/auth')) return to // Expo Go
  if (u.pathname !== '/auth') return null
  if (dev() && u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)) return to
  if (u.protocol === 'https:' && webOrigins().includes(u.origin)) return to
  return null
}

function readCookie(req, name) {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === name) return v.join('=')
  }
  return null
}

function setFlowCookie(res, value, maxAgeSec) {
  res.setHeader('Set-Cookie', `${GOOGLE_COOKIE}=${value}; Path=/api/auth/google; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${dev() ? '' : '; Secure'}`)
}

/** Back to the app or web page, with the answer after # (never sent to a server or logged). */
function backTo(res, to, params) {
  res.setHeader('Cache-Control', 'no-store')
  return res.redirect(302, `${to}#${new URLSearchParams(params)}`)
}

const flowExpired = (res) => res.status(400).type('text/plain; charset=utf-8')
  .send('This Google sign-in took too long, or was opened in another browser. Go back to Atelier and try again.')

// Extra rounds through Cognito: one for a stale Cognito session, one for linking.
const GOOGLE_MAX_ROUNDS = 2

function goToGoogle(req, res, { to, challenge, round }) {
  const verifier = crypto.randomBytes(32).toString('base64url')
  const state = crypto.randomBytes(16).toString('base64url')
  setFlowCookie(res, seal({ s: state, v: verifier, to, ac: challenge, r: round, exp: Date.now() + GOOGLE_FLOW_MS }), GOOGLE_FLOW_MS / 1000)
  res.setHeader('Cache-Control', 'no-store')
  // Another round needs a new Cognito session: the browser's one is for a login
  // that linking removed, and Cognito refuses every code it gives out.
  if (round > 0) return res.redirect(302, cognitoLogoutUrl(signedOutUrl(req)))
  return res.redirect(302, googleAuthorizeUrl({ redirectUri: callbackUrl(req), state, codeChallenge: sha256(verifier) }))
}

const ilikeExact = (s) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`)

/** Shoppers only: not an organization owner's email, not a store login. */
async function isShopperEmail(email) {
  const db = serviceDb()
  if (!db) throw new AuthError(503, 'auth_unavailable', 'Sign-in isn’t available right now. Try again in a few minutes.')
  const { data: owner, error: ownerErr } = await db.from('b2b_owners').select('owner_id').ilike('email', ilikeExact(email)).limit(1).maybeSingle()
  if (ownerErr && !isMissingSchema(ownerErr)) throw ownerErr
  if (owner) return false
  const { data: type, error } = await db.rpc('account_type_for_email', { p_email: email })
  if (error) throw error
  return type !== 'company'
}

// A handoff works once (per API process; it also expires in 3 minutes).
const usedHandoffs = new Map()
function useOnce(handoff, exp) {
  const now = Date.now()
  for (const [k, until] of usedHandoffs) if (until < now) usedHandoffs.delete(k)
  const key = sha256(handoff)
  if (usedHandoffs.has(key)) return false
  usedHandoffs.set(key, exp)
  return true
}

router.get('/api/auth/options', (_req, res) => {
  res.json({ google: googleConfigured() })
})

router.get('/api/auth/google/start', (req, res) => {
  const to = returnTarget(req.query.to)
  if (!to) return res.status(400).type('text/plain; charset=utf-8').send('This sign-in link isn’t valid. Go back to Atelier and try again.')
  const challenge = String(req.query.challenge ?? '')
  if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return backTo(res, to, { google_error: 'google_failed', message: 'Google sign-in didn’t start. Try again.' })
  const moved = startOnCallbackHost(req, { to, challenge })
  if (moved) {
    res.setHeader('Cache-Control', 'no-store')
    return res.redirect(302, moved)
  }
  if (!allow('google-start-ip', clientIp(req), 30, 10 * 60_000)) {
    return backTo(res, to, { google_error: 'over_request_rate_limit', message: 'Too many attempts — try again in a few minutes.' })
  }
  if (!googleConfigured()) return backTo(res, to, { google_error: 'auth_unavailable', message: 'Google sign-in isn’t available right now. Use your email and password.' })
  return goToGoogle(req, res, { to, challenge, round: 0 })
})

router.get('/api/auth/google/signed-out', (req, res) => {
  const flow = unseal(readCookie(req, GOOGLE_COOKIE))
  if (!flow || !(flow.exp > Date.now()) || !returnTarget(flow.to)) return flowExpired(res)
  res.setHeader('Cache-Control', 'no-store')
  return res.redirect(302, googleAuthorizeUrl({ redirectUri: callbackUrl(req), state: flow.s, codeChallenge: sha256(flow.v) }))
})

router.get('/api/auth/google/callback', async (req, res) => {
  const flow = unseal(readCookie(req, GOOGLE_COOKIE))
  setFlowCookie(res, '', 0)
  if (!flow || !(flow.exp > Date.now()) || !returnTarget(flow.to)) return flowExpired(res)
  const to = flow.to
  const failed = { google_error: 'google_failed', message: 'Google sign-in didn’t finish. Try again.' }
  if (!req.query.state || req.query.state !== flow.s) return backTo(res, to, failed)
  if (req.query.error) {
    if (req.query.error === 'access_denied') return backTo(res, to, { google_error: 'google_cancelled', message: 'Google sign-in was cancelled.' })
    console.warn(`[Atelier] Google sign-in came back with ${String(req.query.error).slice(0, 60)}: ${String(req.query.error_description ?? '').slice(0, 200)}`)
    return backTo(res, to, failed)
  }
  try {
    const out = await signInWithGoogle({ code: req.query.code, redirectUri: callbackUrl(req), codeVerifier: flow.v, allowEmail: isShopperEmail })
    if (out.again) {
      // Linked to the account's email login, or a stale Cognito session: once more for that login's tokens.
      if (flow.r >= GOOGLE_MAX_ROUNDS) return backTo(res, to, failed)
      return goToGoogle(req, res, { to, challenge: flow.ac, round: flow.r + 1 })
    }
    return backTo(res, to, { google: seal({ rt: out.session.refresh_token, ac: flow.ac, exp: Date.now() + HANDOFF_MS }) })
  } catch (err) {
    if (err instanceof AuthError) return backTo(res, to, { google_error: err.code, message: err.message })
    console.error('[Atelier] Google sign-in failed:', err?.message)
    return backTo(res, to, { google_error: 'auth_unavailable', message: 'Sign-in isn’t available right now. Try again in a few minutes.' })
  }
})

router.post('/api/auth/google/finish', handle('Google sign-in', async (req) => {
  limited('google-finish-ip', clientIp(req), 30, 10 * 60_000)
  const handoff = String(req.body?.handoff ?? '')
  const verifier = String(req.body?.verifier ?? '')
  const h = unseal(handoff)
  if (!h?.rt || !(h.exp > Date.now()) || !verifier || sha256(verifier) !== h.ac || !useOnce(handoff, h.exp)) {
    throw new AuthError(400, 'google_failed', 'Google sign-in didn’t finish. Try again.')
  }
  return { session: await refreshSession(h.rt) }
}))
