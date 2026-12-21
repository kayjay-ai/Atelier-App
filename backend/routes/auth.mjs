import express from 'express'
import { allow, clientIp } from '../lib/rateLimit.mjs'
import { sendEmail } from '../lib/email.mjs'
import {
  AuthError, signUp, resendSignupCode, confirmSignup, signInWithPassword,
  refreshSession, revoke, checkCode, resetPasswordWithCode,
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
