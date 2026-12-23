import AsyncStorage from '@react-native-async-storage/async-storage'
import { Platform } from 'react-native'
import * as Crypto from 'expo-crypto'
import * as Linking from 'expo-linking'
import * as WebBrowser from 'expo-web-browser'

// ─── Sign-in ──────────────────────────────────────────────────────────────────
// The app's session, kept on the device and renewed through the Atelier API
// (backend/routes/auth.mjs, on Amazon Cognito). The app never talks to the
// sign-in service or the database itself.
//
// The calls keep the names and { data, error } answers the screens already use:
//   auth.getSession()  auth.onAuthStateChange(cb)  auth.signInWithPassword()
//   auth.signUp()  auth.verifyOtp()  auth.resend()  auth.updateUser({ password })
//   auth.setSession()  auth.signOut()
//   auth.googleAvailable()  auth.signInWithGoogle()  auth.takeGoogleReturn() (web)
//
// Google (shoppers): the browser goes to the API, which sends it through
// Google and back to atelier://auth (phone) or this site's /auth page (web)
// with a one-time handoff after #. The handoff only works with a secret this
// device made for that sign-in (kept in memory, or this tab's sessionStorage on
// the web, which leaves the page and comes back).

const BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8787'
const STORAGE_KEY = 'atelier.auth.session'
/** Renew this long before the access token runs out. */
const REFRESH_MARGIN_SEC = 60

export interface AuthUser {
  id: string
  email: string | null
  email_confirmed_at?: string | null
  user_metadata?: Record<string, unknown>
}

export interface Session {
  access_token: string
  refresh_token: string
  expires_at: number
  expires_in?: number
  token_type?: string
  user: AuthUser
}

export type AuthEvent = 'INITIAL_SESSION' | 'SIGNED_IN' | 'SIGNED_OUT' | 'TOKEN_REFRESHED' | 'USER_UPDATED' | 'PASSWORD_RECOVERY'

export class AuthError extends Error {
  status: number
  code: string | null
  constructor(message: string, status: number, code: string | null) {
    super(message)
    this.status = status
    this.code = code
  }
}

type Listener = (event: AuthEvent, session: Session | null) => void
type Result<T> = { data: T; error: AuthError | null }

// ── storage ──────────────────────────────────────────────────────────────────

async function readStored(): Promise<Session | null> {
  try {
    const raw = Platform.OS === 'web'
      ? (typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null)
      : await AsyncStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const s = JSON.parse(raw)
    return s?.access_token && s?.refresh_token && s?.user?.id ? s as Session : null
  } catch {
    return null
  }
}

async function writeStored(s: Session | null): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined') return
      if (s) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
      else window.localStorage.removeItem(STORAGE_KEY)
    } else if (s) await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(s))
    else await AsyncStorage.removeItem(STORAGE_KEY)
  } catch {
    // storage full / private mode: the session still works until the app closes
  }
}

// ── state ────────────────────────────────────────────────────────────────────

let current: Session | null | undefined // undefined = not read from storage yet
let loading: Promise<Session | null> | null = null
let refreshing: Promise<Session | null> | null = null
const listeners = new Set<Listener>()
/** Sign-up keeps the password in memory only, so confirming the code also signs in. */
let pendingSignup: { email: string; password: string } | null = null
/** A checked recovery code, used by updateUser({ password }). */
let recovery: { email: string; code: string } | null = null

function emit(event: AuthEvent, session: Session | null) {
  for (const l of [...listeners]) {
    try { l(event, session) } catch (e) { console.warn('[Atelier] auth listener failed:', e) }
  }
}

async function loaded(): Promise<Session | null> {
  if (current !== undefined) return current
  if (!loading) loading = readStored().then((s) => { if (current === undefined) current = s; return current ?? null })
  return loading
}

async function setCurrent(s: Session | null, event: AuthEvent) {
  current = s
  await writeStored(s)
  emit(event, s)
}

// Web: another tab signed in or out.
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return
    const next = e.newValue ? (() => { try { return JSON.parse(e.newValue as string) as Session } catch { return null } })() : null
    const was = current
    current = next
    if (!next && was) emit('SIGNED_OUT', null)
    else if (next && !was) emit('SIGNED_IN', next)
    else if (next) emit('TOKEN_REFRESHED', next)
  })
}

// ── API ──────────────────────────────────────────────────────────────────────

async function call<T>(path: string, body: unknown): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}),
    })
  } catch {
    throw new AuthError('Couldn’t reach Atelier. Check your internet connection and try again.', 0, 'network')
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new AuthError(typeof json?.error === 'string' ? json.error : `Sign-in failed (${res.status})`, res.status, json?.code ?? null)
  return json as T
}

// ── Google ───────────────────────────────────────────────────────────────────

const GOOGLE_SECRET_KEY = 'atelier.auth.google'
let googleOptions: Promise<boolean> | null = null

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
const base64url = (b64: string) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** The part after # as key → value (no URLSearchParams: React Native's can't read). */
function hashParams(url: string): Record<string, string> {
  const i = url.indexOf('#')
  const out: Record<string, string> = {}
  if (i < 0) return out
  for (const pair of url.slice(i + 1).split('&')) {
    const [k, v = ''] = pair.split('=')
    try { if (k) out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' ')) } catch { /* bad escape */ }
  }
  return out
}

async function finishGoogle(url: string, verifier: string | null): Promise<Result<{ session: Session | null }>> {
  const p = hashParams(url)
  if (p.google_error) {
    if (p.google_error === 'google_cancelled') return { data: { session: null }, error: null }
    return { data: { session: null }, error: new AuthError(p.message || 'Google sign-in didn’t finish. Try again.', 400, p.google_error) }
  }
  if (!p.google || !verifier) return { data: { session: null }, error: new AuthError('Google sign-in didn’t finish. Try again.', 400, 'google_failed') }
  try {
    const { session } = await call<{ session: Session }>('/api/auth/google/finish', { handoff: p.google, verifier })
    await setCurrent(session, 'SIGNED_IN')
    return { data: { session }, error: null }
  } catch (e) {
    return { data: { session: null }, error: asAuthError(e) }
  }
}

const asAuthError = (e: unknown) => (e instanceof AuthError ? e : new AuthError((e as Error)?.message ?? 'Something went wrong.', 0, null))

async function refreshNow(s: Session): Promise<Session | null> {
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const { session } = await call<{ session: Session }>('/api/auth/refresh', { refresh_token: s.refresh_token })
        // Signed out (or in as someone else) while this was running: keep that.
        if (current?.refresh_token !== s.refresh_token) return current ?? null
        await setCurrent(session, 'TOKEN_REFRESHED')
        return session
      } catch (e) {
        const err = asAuthError(e)
        // Offline or the API briefly down: keep the session, try again later.
        if (err.status === 0 || err.status >= 500 || err.status === 429) return s
        if (current?.refresh_token === s.refresh_token) await setCurrent(null, 'SIGNED_OUT')
        return null
      } finally {
        refreshing = null
      }
    })()
  }
  return refreshing
}

const expiresSoon = (s: Session) => s.expires_at - Date.now() / 1000 < REFRESH_MARGIN_SEC

export const auth = {
  /** The current session (renewed first when it is about to run out), or null. */
  async getSession(): Promise<Result<{ session: Session | null }>> {
    const s = await loaded()
    if (s && expiresSoon(s)) return { data: { session: await refreshNow(s) }, error: null }
    return { data: { session: s }, error: null }
  },

  onAuthStateChange(cb: Listener) {
    listeners.add(cb)
    loaded().then((s) => { if (listeners.has(cb)) cb('INITIAL_SESSION', s) })
    return { data: { subscription: { unsubscribe: () => { listeners.delete(cb) } } } }
  },

  async signInWithPassword({ email, password }: { email: string; password: string }): Promise<Result<{ session: Session | null; user: AuthUser | null }>> {
    try {
      const { session } = await call<{ session: Session }>('/api/auth/sign-in', { email, password })
      await setCurrent(session, 'SIGNED_IN')
      return { data: { session, user: session.user }, error: null }
    } catch (e) {
      const err = asAuthError(e)
      if (err.code === 'email_not_confirmed') pendingSignup = { email: email.trim().toLowerCase(), password }
      return { data: { session: null, user: null }, error: err }
    }
  },

  /** Creates the account and emails a code; verifyOtp({ type: 'signup' }) then signs in. */
  async signUp({ email, password, options }: { email: string; password: string; options?: { data?: Record<string, unknown>; emailRedirectTo?: string } }):
    Promise<Result<{ session: Session | null; user: AuthUser | null }>> {
    try {
      await call('/api/auth/sign-up', { email, password, data: options?.data ?? {} })
      pendingSignup = { email: email.trim().toLowerCase(), password }
      return { data: { session: null, user: null }, error: null }
    } catch (e) {
      return { data: { session: null, user: null }, error: asAuthError(e) }
    }
  },

  async verifyOtp({ email, token, type }: { email: string; token: string; type: 'signup' | 'recovery' | 'email' }):
    Promise<Result<{ session: Session | null }>> {
    const e = email.trim().toLowerCase()
    try {
      if (type === 'recovery') {
        await call('/api/auth/recovery/check', { email: e, code: token })
        recovery = { email: e, code: token }
        emit('PASSWORD_RECOVERY', current ?? null)
        return { data: { session: current ?? null }, error: null }
      }
      const password = pendingSignup?.email === e ? pendingSignup.password : undefined
      const { session } = await call<{ session: Session | null }>('/api/auth/verify', { email: e, code: token, password })
      pendingSignup = null
      if (!session) return { data: { session: null }, error: new AuthError('Your email is confirmed. Sign in with your password.', 400, 'signin_required') }
      await setCurrent(session, 'SIGNED_IN')
      return { data: { session }, error: null }
    } catch (err) {
      return { data: { session: null }, error: asAuthError(err) }
    }
  },

  async resend({ email }: { type: 'signup'; email: string }): Promise<Result<null>> {
    try {
      await call('/api/auth/resend', { email })
      return { data: null, error: null }
    } catch (e) {
      return { data: null, error: asAuthError(e) }
    }
  },

  /** A new password, after verifyOtp({ type: 'recovery' }) accepted an emailed code. */
  async updateUser({ password }: { password: string }): Promise<Result<{ user: AuthUser | null }>> {
    if (!recovery) return { data: { user: null }, error: new AuthError('Ask for a code first, then enter it here.', 400, 'reauthentication_needed') }
    try {
      const { session } = await call<{ session: Session }>('/api/auth/recovery/complete', { ...recovery, password })
      recovery = null
      await setCurrent(session, current ? 'USER_UPDATED' : 'SIGNED_IN')
      return { data: { user: session.user }, error: null }
    } catch (e) {
      return { data: { user: null }, error: asAuthError(e) }
    }
  },

  /** Adopt tokens the API handed over (owner portal sign-in). */
  async setSession({ refresh_token }: { access_token: string; refresh_token: string }): Promise<Result<{ session: Session | null }>> {
    try {
      const { session } = await call<{ session: Session }>('/api/auth/refresh', { refresh_token })
      await setCurrent(session, 'SIGNED_IN')
      return { data: { session }, error: null }
    } catch (e) {
      return { data: { session: null }, error: asAuthError(e) }
    }
  },

  /** Whether the API offers "Continue with Google" (asked once per app start). */
  googleAvailable(): Promise<boolean> {
    if (!googleOptions) {
      googleOptions = fetch(`${BASE}/api/auth/options`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => j?.google === true)
        .catch(() => { googleOptions = null; return false })
    }
    return googleOptions
  },

  /**
   * Shoppers' Google sign-in. Phone: a browser sheet, then the session (or null
   * when it was closed). Web: this page goes to Google and comes back to /auth,
   * where takeGoogleReturn() finishes it.
   */
  async signInWithGoogle(): Promise<Result<{ session: Session | null }>> {
    try {
      const verifier = hex(Crypto.getRandomBytes(32))
      const challenge = base64url(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 }))
      const back = Platform.OS === 'web' ? `${window.location.origin}/auth` : Linking.createURL('auth')
      const start = `${BASE}/api/auth/google/start?to=${encodeURIComponent(back)}&challenge=${challenge}`
      if (Platform.OS === 'web') {
        window.sessionStorage.setItem(GOOGLE_SECRET_KEY, verifier)
        window.location.assign(start)
        return { data: { session: null }, error: null }
      }
      const result = await WebBrowser.openAuthSessionAsync(start, back)
      if (result.type !== 'success') return { data: { session: null }, error: null } // closed
      return finishGoogle(result.url, verifier)
    } catch (e) {
      return { data: { session: null }, error: asAuthError(e) }
    }
  },

  /** Web: finish a Google sign-in this page came back from (null when it didn't). */
  async takeGoogleReturn(): Promise<Result<{ session: Session | null }> | null> {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return null
    const url = window.location.href
    const p = hashParams(url)
    if (!p.google && !p.google_error) return null
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    const verifier = window.sessionStorage.getItem(GOOGLE_SECRET_KEY)
    window.sessionStorage.removeItem(GOOGLE_SECRET_KEY)
    return finishGoogle(url, verifier)
  },

  /** Sign out on this device: the sign-in is ended on the server too. */
  async signOut(_opts?: { scope?: 'local' | 'global' | 'others' }): Promise<{ error: null }> {
    const s = await loaded()
    pendingSignup = null
    recovery = null
    if (s) call('/api/auth/sign-out', { refresh_token: s.refresh_token }).catch(() => {})
    await setCurrent(null, 'SIGNED_OUT')
    return { error: null }
  },
}
