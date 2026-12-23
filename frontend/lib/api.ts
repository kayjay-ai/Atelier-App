import type { Measurements, CustomerMeasurements, TryOnResult, SizeResult, VerdictResult, ColorAnalysisResult, StyleResult, Membership, MembershipAction, SafetyResult, PurchaseType, PricingOption, PaletteMatch, ColorSwatch } from './types'
import { auth } from './auth'
import { deviceKeySync, getDeviceKey, deviceName, devicePlatform, appVersion } from './device'
import { reportNetworkFailure, reportNetworkOk } from './offline'
import { awaitHeldTryOn } from './tryOnAttempt'
import * as Crypto from 'expo-crypto'
import { Platform } from 'react-native'

const BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8787'

/** fetch, telling the offline window (lib/offline) whether the request got through at all. */
async function netFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    const res = await fetch(input, init)
    reportNetworkOk()
    return res
  } catch (e) {
    reportNetworkFailure()
    throw e
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  try {
    const { data } = await auth.getSession()
    const token = data.session?.access_token
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
    // Lets the server attribute B2B usage to this iPad (devices table).
    const device = deviceKeySync()
    if (device) headers['X-Atelier-Device'] = device
    return headers
  } catch {
    return {}
  }
}

export async function checkHealth(): Promise<boolean> {
  try {
    const res = await netFetch(`${BASE}/api/health`, { method: 'GET' })
    return res.ok
  } catch {
    return false
  }
}

/**
 * The readable reason in an API error reply. Replies carry a sentence in
 * `message` and/or `error`, but `error` is sometimes a details object
 * ({ status, type, message }) — never show that as "[object Object]".
 */
function errorText(body: any): string {
  if (!body || typeof body !== 'object') return ''
  if (typeof body.message === 'string' && body.message) return body.message
  if (typeof body.error === 'string') return body.error
  if (typeof body.error?.message === 'string') return body.error.message
  return ''
}

/**
 * POST JSON and read the answer. A network failure (or `timeoutMs` passing
 * with no answer) throws an Error with no `status`; an HTTP error throws one
 * with the status.
 */
async function post<T>(path: string, body: unknown, { timeoutMs }: { timeoutMs?: number } = {}): Promise<T> {
  let res: Response
  const abort = timeoutMs ? new AbortController() : null
  const timer = abort ? setTimeout(() => abort.abort(), timeoutMs) : null
  try {
    res = await netFetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: JSON.stringify(body),
      signal: abort?.signal,
    })
  } catch (e: any) {
    console.error(`[Atelier] Network error calling ${BASE}${path}:`, e?.message)
    throw new Error('Couldn’t reach Atelier. Check your internet connection and try again.')
  } finally {
    if (timer) clearTimeout(timer)
  }
  return readReply<T>(path, res)
}

/** An API reply as post() returns it: the body, or a thrown Error for an HTTP error (402 is a body). */
async function readReply<T>(path: string, res: Response): Promise<T> {
  if (!res.ok && res.status !== 402) {
    let detail = ''
    let reason: unknown
    let field: unknown
    try {
      const body = await res.json()
      detail = errorText(body)
      reason = body?.reason
      field = body?.field
    } catch {}
    // The server refused a shopper who hasn't given consent (or withdrew it on
    // another device) or is under 18: reload the profile so AccountGate asks.
    if (reason === 'consent_required' || reason === 'under_age') {
      import('./store').then(({ useProfileStore }) => {
        const p = useProfileStore.getState()
        if (p.ownerId) p.hydrate(p.ownerId, true)
      }).catch(() => {})
    }
    // A refusal (4xx: plan ended, paused, rate limited…) is an answer the screen
    // shows, not a fault: a warning, so the dev overlay doesn't treat it as a crash.
    if (res.status >= 500) console.error(`[Atelier] ${path} returned ${res.status}`, detail)
    else console.warn(`[Atelier] ${path} returned ${res.status}`, detail)
    throw Object.assign(new Error(detail || `Server error ${res.status} on ${path}`), {
      status: res.status,
      reason: typeof reason === 'string' ? reason : undefined,
      // The form field the refusal is about, when the server names one.
      field: typeof field === 'string' ? field : undefined,
    })
  }
  return res.json() as Promise<T>
}

export async function fetchGarmentFromUrl(url: string): Promise<{
  imageBase64: string
  name?: string
  brand?: string
  price?: string
  description?: string
  sizeChartText?: string
  error?: string
}> {
  return post('/api/garment/from-url', { url })
}

export async function checkGarmentSafety(payload: {
  imageBase64?: string
  name?: string
  description?: string
}): Promise<SafetyResult> {
  try {
    return await post<SafetyResult>('/api/safety/check', payload)
  } catch {
    // Fail open if safety endpoint unreachable (never silently block)
    return { safe: true }
  }
}

export async function fetchColorAnalysis(photoBase64: string): Promise<ColorAnalysisResult> {
  return post<ColorAnalysisResult>('/api/color', { photoBase64 })
}

export async function fetchStyleAnalysis(payload: {
  photoBase64?: string
  measurements?: Measurements
  occasion?: string
}): Promise<StyleResult> {
  return post<StyleResult>('/api/style', payload)
}

export async function fetchTryOn(
  garmentImageBase64: string,
  garmentName: string,
  userPhotoBase64?: string,
  // For the admin Activity page only: where the garment came from.
  context: { inputSource?: 'link' | 'screenshot' | 'gallery'; productUrl?: string; garmentBrand?: string } = {},
): Promise<TryOnResult> {
  // The server holds the answer under this id (backend/lib/tryonResults.mjs): if
  // the connection drops while it generates, the app asks for it again instead
  // of losing a credit that was already spent.
  const requestId = Crypto.randomUUID()
  let r: TryOnResult & { model?: string }
  try {
    r = await post<TryOnResult & { model?: string }>('/api/tryon', {
      garmentImageBase64,
      garmentName: garmentName || 'garment',
      userPhotoBase64,
      requestId,
      ...context,
    }, { timeoutMs: TRYON_WAIT_MS })
  } catch (e: any) {
    if (e?.status) throw e // the server answered: a refusal, not a dropped connection
    console.warn('[Atelier] try-on connection lost — asking the server for its result')
    const held = await awaitHeldTryOn(() => fetchHeldTryOn(requestId))
    if (!held) throw e
    r = await readReply<TryOnResult & { model?: string }>('/api/tryon', new Response(JSON.stringify(held.body), { status: held.status }))
  }
  // Older backends don't send it — "not reported" means the API runs pre-3.1 code.
  if (r.image) console.info(`[Atelier] try-on image model: ${r.model ?? 'not reported (old backend)'}`)
  return r
}

// A try-on takes 10–25 s; past this the connection is treated as lost (the
// result is then fetched with fetchHeldTryOn, so a slow one is not wasted).
const TRYON_WAIT_MS = 90_000

/** A try-on's held answer: 202 while it still runs (GET /api/tryon/result/:requestId). */
async function fetchHeldTryOn(requestId: string): Promise<{ status: number; body: any }> {
  const res = await netFetch(`${BASE}/api/tryon/result/${encodeURIComponent(requestId)}`, { headers: await authHeaders() })
  return { status: res.status, body: await res.json().catch(() => null) }
}

export async function fetchSizeAssist(payload: {
  measurements: Measurements | CustomerMeasurements
  garmentImageBase64: string
  garmentName?: string
  sizeChartText?: string
}): Promise<SizeResult> {
  return post<SizeResult>('/api/size', payload)
}

/** Cancel (buying off) or undo; pause or resume. `expired`: credits removed on resume after a month ended while paused. */
export function setMembershipControl(action: MembershipAction): Promise<Membership & { expired?: number }> {
  return post<Membership & { expired?: number }>('/api/membership/controls', { action })
}

export type ReportFeature = 'tryon' | 'size' | 'verdict' | 'style' | 'color'
export type ReportReason = 'offensive' | 'sexual' | 'distorted' | 'harmful' | 'inaccurate' | 'other'

/** "Report this result" on an AI answer (routes/reports.mjs). refId: the saved try-on / result id. */
export function reportAiResult(r: { feature: ReportFeature; reason: ReportReason; note?: string; refId?: string | null }): Promise<{ ok: true }> {
  return post<{ ok: true }>('/api/ai/report', { ...r, refId: r.refId ?? undefined })
}

export type TicketCategory = 'question' | 'problem' | 'payment' | 'account' | 'feedback' | 'other'
export interface RaisedTicket {
  ticket: { id: string; number: number; ref: string; status: 'open' | 'in_progress' | 'resolved' | 'closed'; createdAt: string }
  /** Whether the confirmation email went out ('sent'); the ticket is saved either way. */
  confirmationEmail: 'sent' | 'failed' | 'skipped'
}

/** "Raise a ticket" in Help & support (routes/support.mjs). Signed-in only; we reply by email. */
export function raiseSupportTicket(t: { category: TicketCategory; subject: string; message: string }): Promise<RaisedTicket> {
  return post<RaisedTicket>('/api/support/tickets', { ...t, platform: devicePlatform(), appVersion: appVersion() })
}

export async function fetchMembership(): Promise<Membership | null> {
  try {
    const res = await netFetch(`${BASE}/api/membership`, {
      method: 'GET',
      headers: { ...(await authHeaders()) },
    })
    if (!res.ok) return null
    return (await res.json()) as Membership
  } catch {
    return null
  }
}

// ── Cashfree credit purchases ───────────────────────────────────────────────
// Credits are NEVER granted here — these only start checkout and ask the SERVER
// to verify. The balance is set server-side after Cashfree confirms the payment.

export interface CreatePaymentResult {
  orderId: string
  paymentSessionId: string
  mode: 'sandbox' | 'production'
  type: PurchaseType
  amount: number
  credits: number
  currency: string
  /** Phone / tablet app: the checkout page to open in an in-app browser (null on the web; missing on older servers). */
  checkoutUrl?: string | null
}

/** Public pricing (single source of truth lives on the server). */
export interface PricingPayload {
  freeCredits: number
  options: PricingOption[]
  /** Whether the phone / tablet app may open checkout itself (missing on older servers = no). */
  appCheckout?: boolean
  /** Selling through Google Play in the Android app (missing on older servers = no). */
  play?: PlayInfo
}

/** The server's Google Play settings (backend/lib/playBilling.mjs playInfo). */
export interface PlayInfo {
  /** The server verifies Google Play purchases. Off = the Android app can't buy. */
  enabled: boolean
  /** Google's choice screen (Google Play or Cashfree) for users in India. */
  userChoice: boolean
  packageName: string
  /** Google's names for India's states (asked before paying with Cashfree). */
  states: string[]
}

/** A Google Play purchase the server checked (POST /api/payments/play/verify). */
export interface PlayVerifyResult {
  status: 'granted' | 'pending' | 'review' | 'cancelled'
  credits?: number
  membership: Membership | null
}

/** Ask the server to verify a credit pack bought through Google Play; it adds the credits once. */
export function verifyPlayCreditPack(productId: string, purchaseToken: string): Promise<PlayVerifyResult> {
  return post<PlayVerifyResult>('/api/payments/play/verify', { productId, purchaseToken })
}

export async function fetchPricing(): Promise<PricingPayload | null> {
  try {
    const res = await netFetch(`${BASE}/api/payments/pricing`, { method: 'GET' })
    if (!res.ok) return null
    return (await res.json()) as PricingPayload
  } catch {
    return null
  }
}

/** Ask the server to create a Cashfree order for a purchase type. Secrets stay server-side. */
export async function createPayment(
  type: PurchaseType, phone?: string, platform: 'web' | 'native' = 'web',
  /** Android: the token from Google Play's choice screen (the shopper chose Cashfree) and their state. */
  choice?: { externalTransactionToken: string; state: string },
): Promise<CreatePaymentResult> {
  const res = await netFetch(`${BASE}/api/payments/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ type, phone, platform, ...(Platform.OS === 'android' ? { os: 'android' } : {}), ...(choice ?? {}) }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(errorText(body) || 'Could not start checkout.')
  return body as CreatePaymentResult
}

/** Server-verified payment status. `membership` reflects the server-side credit grant. */
export interface PaymentStatus {
  paid: boolean
  /** Cashfree's order status: ACTIVE (not paid yet), PAID, EXPIRED, TERMINATED… */
  orderStatus: string
  /** Paid, but held for Atelier to check by hand (missing on older servers). */
  review?: boolean
  membership: Membership | null
}

export async function getPaymentStatus(orderId: string): Promise<PaymentStatus> {
  const res = await netFetch(`${BASE}/api/payments/status/${encodeURIComponent(orderId)}`, {
    method: 'GET',
    headers: { ...(await authHeaders()) },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(errorText(body) || 'Could not verify payment.')
  return body as PaymentStatus
}

export async function fetchVerdict(payload: {
  garmentImageBase64: string
  userPhotoBase64?: string
  measurements?: Measurements
  palette?: Pick<ColorAnalysisResult, 'undertone' | 'season' | 'flatteringColors'>
  garmentName?: string
  garmentBrand?: string
  garmentDescription?: string
}): Promise<VerdictResult> {
  return post<VerdictResult>('/api/verdict', payload)
}

/** Whether a garment's colour is in the shopper's palette (their colour analysis). Free: no credit. */
export async function fetchPaletteMatch(payload: {
  garmentImageBase64: string
  flatteringColors: ColorSwatch[]
  avoid?: ColorSwatch[]
}): Promise<PaletteMatch> {
  return post<PaletteMatch>('/api/palette', payload)
}

// ─── B2B store session + events ───────────────────────────────────────────────

export interface StoreSession {
  device: { id: string; storeId: string | null; name: string | null; status: 'active' | 'blocked' | 'sign_out_requested' } | null
  signOut: boolean
  settings: { lowCreditPct: number; graceDays: number }
  notice: { id: string; template: string; subject: string | null; body: string | null; linkUrl: string | null; sentAt: string } | null
  /** Paused because the plan or trial ran out (not by an admin): the app stays open so staff can renew. Missing on older servers. */
  suspendedByExpiry?: boolean
}

/**
 * Register this iPad with the server and fetch device status, thresholds and any
 * admin message. `heartbeat` refreshes without logging a new session.
 * Returns null when the server can't be reached — the app keeps working.
 */
export async function startStoreSession(heartbeat = false): Promise<StoreSession | null> {
  try {
    const deviceKey = await getDeviceKey()
    const res = await netFetch(`${BASE}/api/b2b/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: JSON.stringify({ deviceKey, deviceName: deviceName(), platform: devicePlatform(), appVersion: appVersion(), heartbeat }),
    })
    if (!res.ok) return null
    return (await res.json()) as StoreSession
  } catch {
    return null
  }
}

// ─── Store notifications (the store app's Notifications tab; backend lib/storeNotify.mjs) ──

export type StoreNotificationCategory = 'credits' | 'plan' | 'payments' | 'customers' | 'devices' | 'messages'
export interface StoreNotification {
  id: string
  category: StoreNotificationCategory
  title: string
  body: string
  /** Where tapping it goes. */
  link: { screen: 'plan' | 'customers' | 'customer' | 'company'; folderId?: string } | null
  read: boolean
  createdAt: string
  /** 'atelier' = a message or reminder from Atelier; 'store' = an event at this store. */
  from: 'store' | 'atelier'
}

async function storeCall<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
  let res: Response
  try {
    res = await netFetch(`${BASE}${path}`, {
      method,
      headers: { ...(await authHeaders()), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'Can’t reach Atelier right now. Check your connection and try again.', 'network', {})
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const { error: _error, code, ...extra } = json ?? {}
    throw new ApiError(res.status, errorText(json) || `Server error ${res.status}`, typeof code === 'string' ? code : null, extra)
  }
  return json as T
}

/** The store's feed (newest first, last 60 days) and its unread count. */
export function fetchStoreNotifications(q: { category?: StoreNotificationCategory | null; unreadOnly?: boolean } = {}) {
  const p = new URLSearchParams()
  if (q.category) p.set('category', q.category)
  if (q.unreadOnly) p.set('unread_only', 'true')
  const qs = p.toString()
  return storeCall<{ items: StoreNotification[]; unread: number }>('GET', `/api/b2b/notifications${qs ? `?${qs}` : ''}`)
}
export const fetchStoreUnreadCount = () => storeCall<{ count: number }>('GET', '/api/b2b/notifications/unread-count')
export const setStoreNotificationRead = (id: string, read: boolean) =>
  storeCall<{ ok: true }>('PATCH', `/api/b2b/notifications/${encodeURIComponent(id)}`, { read })
export const markAllStoreNotificationsRead = () => storeCall<{ ok: true }>('POST', '/api/b2b/notifications/read-all', {})

export async function dismissStoreNotice(id: string): Promise<void> {
  try {
    await netFetch(`${BASE}/api/b2b/notice/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
      headers: { ...(await authHeaders()) },
    })
  } catch {}
}

export type AppEvent =
  | 'customer_captured' | 'garment_selected' | 'result_saved' | 'result_shared'  // B2B
  | 'profile_completed' | 'garment_added' | 'paywall_viewed'                     // B2C

/** Fire-and-forget analytics event for the admin dashboard. Never throws. */
export function postEvent(event: AppEvent, data: { folderId?: string; metadata?: Record<string, unknown> } = {}): void {
  void (async () => {
    try {
      await netFetch(`${BASE}/api/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ event, ...data }),
      })
    } catch {}
  })()
}

// ─── B2C account ──────────────────────────────────────────────────────────────

/**
 * Privacy → Delete my photos: the server deletes the profile photo and every
 * saved fitting with its images. The account, credits, size and style stay.
 */
export async function deleteMyPhotos(): Promise<void> {
  const res = await netFetch(`${BASE}/api/account/photos/delete`, {
    method: 'POST',
    headers: { ...(await authHeaders()) },
  })
  if (!res.ok) {
    let msg = ''
    try { msg = errorText(await res.json()) } catch {}
    throw new Error(msg || `Could not delete your photos (${res.status}).`)
  }
}

/**
 * The consent step (privacy policy, "Consent"): the shopper confirms they are
 * 18 or older and agrees to Atelier processing their photos and measurements.
 * The server records the time. Deleting photos withdraws it.
 */
export async function giveConsent(): Promise<{ consentAt: string; version: string }> {
  const res = await netFetch(`${BASE}/api/account/consent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ adult: true, accept: true }),
  })
  let body: any = null
  try { body = await res.json() } catch {}
  if (!res.ok) throw new Error(errorText(body) || `That didn’t go through (${res.status}). Please try again.`)
  return body
}

/** Permanently delete the signed-in consumer account (server removes photos + data). */
export async function deleteAccount(): Promise<void> {
  const res = await netFetch(`${BASE}/api/account/delete`, {
    method: 'POST',
    headers: { ...(await authHeaders()) },
  })
  if (!res.ok) {
    let msg = ''
    try { msg = errorText(await res.json()) } catch {}
    throw new Error(msg || `Could not delete your account (${res.status}).`)
  }
}

/**
 * Forgot password (shoppers and store logins): emails a one-time code. The
 * reply is the same whether or not the email has an account. Then
 * auth.verifyOtp({ type: 'recovery' }) + updateUser({ password }).
 * Throws ApiError (code 'cooldown' carries extra.retryInSec).
 */
/** Emails a one-time password code. reason 'change' = signed in, changing it (only the email's wording differs). */
export async function requestPasswordReset(email: string, reason?: 'change'): Promise<{ sent: true; resendInSec: number }> {
  let res: Response
  try {
    res = await netFetch(`${BASE}/api/auth/password-reset`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reason ? { email, reason } : { email }),
    })
  } catch {
    throw new ApiError(0, 'Can’t reach Atelier right now. Check your connection and try again.', 'network', {})
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const { error: _error, code, ...extra } = json ?? {}
    throw new ApiError(res.status, errorText(json) || `Server error ${res.status}`, typeof code === 'string' ? code : null, extra)
  }
  return { sent: true, resendInSec: Number(json?.resendInSec) || 60 }
}

// ─── B2B payments (Cashfree) ─────────────────────────────────────────────────
// The server decides prices, credits and what this store may buy; the app only
// names the item, confirms the Terms, and asks the server to verify afterwards.

export interface B2BPlanOption {
  id: string
  name: string
  priceInr: number      // excl. GST
  gstInr: number
  totalInr: number      // what the store is charged
  cycle: 'monthly' | 'annual'
  credits: number
  current: boolean
  action: 'choose' | 'upgrade' | 'renew' | 'switch' | null
  allowed: boolean
  reason: string | null
  /** Its Google Play subscription (Android). Missing on older servers. */
  playProductId?: string
}

export interface B2BTopupPack {
  id: string
  credits: number
  priceInr: number      // excl. GST
  gstInr: number
  totalInr: number      // what the store is charged
  allowed: boolean
  reason: string | null
  /** Offered with the store's plan (b2b-topup-rules.sql). Missing on older servers. */
  onPlan?: boolean
  /** The plans that offer this pack, e.g. ['Pro', 'Business', 'Scale']. */
  availableOn?: string[]
  /** Its Google Play product (Android). Missing on older servers. */
  playProductId?: string
}

/**
 * The store's top-up rules (database/migrations/b2b-topup-rules.sql): on a
 * running monthly plan that isn't cancelled, once plan credits are at
 * thresholdPct% or less, after the last top-up is used up, at most
 * maxPerCycle a billing month. The server decides; this only explains it.
 */
export interface B2BTopupRules {
  open: boolean
  /** Why top-ups are closed right now (null when open). */
  reason: string | null
  thresholdPct: number
  thresholdCredits: number
  planCreditsLeft: number
  planCreditsIncluded: number
  topupCreditsLeft: number
  boughtThisCycle: number
  maxPerCycle: number
}

export interface B2BPayment {
  orderId: string
  kind: 'plan' | 'topup'
  itemName: string
  amountInr: number     // total charged, incl. GST
  credits: number
  status: 'paid' | 'failed' | 'review'   // review = received, held for Atelier to check
  createdAt: string
  paidAt: string | null
}

export interface B2BBilling {
  enabled: boolean
  setup?: { cashfree: boolean; terms: boolean; database?: boolean } // missing on older servers
  mode: 'sandbox' | 'production'
  gstInclusive: boolean
  gstRate: number
  renewWindowDays: number
  terms: { url: string; version: string } | null
  store: {
    planId: string | null
    planName: string | null
    planCreditsIncluded: number
    renewalAt: string | null
    trialEndsAt: string | null
    planCredits: number
    topupCredits: number
    totalCredits: number
  }
  plans: B2BPlanOption[]
  packs: B2BTopupPack[]
  /** Missing on older servers, null before the database update. */
  topups?: B2BTopupRules | null
  payments: B2BPayment[]
  /** Cancel / pause / reserve. Missing on older servers, null before the database update. */
  controls?: B2BPlanControls | null
  /** Automatic renewal (b2b-autopay.sql). Missing on older servers. */
  autopay?: B2BAutopay | null
  /** Selling through Google Play in the Android app. Missing on older servers. */
  play?: PlayInfo
  /** The store's plan when Google Play bills it. Missing on older servers. */
  playPlan?: { productId: string; planId: string; autoRenewing: boolean; expiresAt: string | null } | null
}

/** What to buy through Google Play (POST /api/b2b/play/prepare). */
export interface B2BPlayPrepare {
  productId: string
  productType: 'inapp' | 'subs'
  basePlanId: string | null
  /** Tag the purchase with these, so the server can tell whose it is. */
  accountId: string
  profileId: string
  /** A plan change: the Google Play subscription it replaces, and how. */
  replace: { oldProductId: string; purchaseToken: string; mode: 'charge-full-price' | 'deferred' } | null
}

export function prepareB2BPlayPurchase(payload: { kind: 'plan' | 'topup'; itemId: string; acceptTerms: boolean; termsVersion: string }): Promise<B2BPlayPrepare> {
  return post<B2BPlayPrepare>('/api/b2b/play/prepare', payload)
}

/** Ask the server to verify a store purchase made through Google Play; it applies it once. */
export function verifyB2BPlayPurchase(productId: string, purchaseToken: string): Promise<B2BPaymentStatus> {
  return post<B2BPaymentStatus>('/api/b2b/play/verify', { productId, purchaseToken })
}

/**
 * The store's automatic renewal (backend/lib/autopay.mjs): a Cashfree mandate,
 * capped at the plan's price + GST, charged on the day each cycle ends.
 */
export interface B2BAutopay {
  /** False until Cashfree and the database are set up. */
  available: boolean
  /** pending = waiting for the bank to approve the mandate; on_hold = paused at the bank. */
  state: 'off' | 'pending' | 'on' | 'on_hold'
  /** upi, card or enach (bank mandate), once known. */
  method: string | null
  maxAmountInr: number | null
  /** The mandate allows at least the current plan's price + GST. */
  coversPlan: boolean
  /** The day the next renewal is charged, while it's on. */
  nextRenewalAt: string | null
  nextAmountInr: number | null
  lastError: string | null
  canTurnOn: boolean
  /** Why it can't be turned on (null when it can, or when it's on). */
  reason: string | null
  /**
   * A plan payment needs an authorised mandate first: buying a plan is
   * "set up automatic renewal" then "pay". Missing on older servers.
   */
  required?: boolean
  /** The mandate is authorised (on, or waiting for the bank): plans up to maxAmountInr can be paid. */
  authorised?: boolean
}

export interface B2BAutopayStart {
  /** The mandate already covers the plan: nothing to authorise, go straight to paying. */
  covered?: boolean
  subscriptionId: string
  sessionId: string | null
  mode: 'sandbox' | 'production'
  maxAmountInr: number
  methods: string[]
  /** iPad / phone: the page to open for authorisation. Null on web. */
  checkoutUrl: string | null
}

/**
 * A store's cancel / pause / reserve state (database/migrations/store-plan-controls.sql).
 * The can* flags say which buttons to offer; the server re-checks every change.
 */
export interface B2BPlanControls {
  paused: boolean
  pausedAt: string | null
  /** Set when the plan is cancelled: it ends at `endsAt` (the end of the cycle), with no grace days. */
  cancelledAt: string | null
  endsAt: string | null
  /** Credits set aside for the end of the cycle that are locked right now. */
  reservedCredits: number
  /** What a try-on may spend now: usable credits minus the reserve; 0 while paused. */
  spendableCredits: number
  reserveReleasesAt: string | null
  /** Reserved credits unlock this many days before the cycle ends. */
  releaseDays: number
  canCancel: boolean
  canUndoCancel: boolean
  canPause: boolean
  canResume: boolean
  canReserve: boolean
  reserveMax: number
}

export type B2BPlanAction = 'cancel' | 'undo_cancel' | 'pause' | 'resume' | 'reserve'

export interface B2BOrder {
  orderId: string
  paymentSessionId: string
  mode: 'sandbox' | 'production'
  amountInr: number     // total charged, incl. GST
  baseAmountInr: number
  gstInr: number
  credits: number
  itemName: string
  /** iPad / phone: the page to open for checkout (the web app's /pay/checkout). */
  checkoutUrl?: string | null
}

export type B2BPaymentStatus = { status: 'paid' | 'pending' | 'failed' | 'review'; result: Record<string, unknown> | null }

async function getJson<T>(path: string): Promise<T> {
  let res: Response
  try {
    res = await netFetch(`${BASE}${path}`, { headers: await authHeaders() })
  } catch {
    throw new Error(`Cannot reach the Atelier server at ${BASE}.`)
  }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(errorText(body) || `Server error ${res.status}`)
  return body as T
}

export function fetchB2BBilling(): Promise<B2BBilling> {
  return getJson<B2BBilling>('/api/b2b/billing')
}

/** Cancel the plan (or undo it), pause / resume the store, or reserve credits (0 releases them). */
export function setB2BPlanControl(action: B2BPlanAction, credits?: number): Promise<B2BBilling> {
  return post<B2BBilling>('/api/b2b/billing/controls', { action, credits })
}

export function createB2BOrder(payload: {
  kind: 'plan' | 'topup'
  itemId: string
  acceptTerms: boolean
  termsVersion: string
  platform: 'web' | 'native'
  /** Android: the token from Google Play's choice screen (the store chose Cashfree). */
  externalTransactionToken?: string
}): Promise<B2BOrder> {
  return post<B2BOrder>('/api/b2b/payments', { ...payload, ...(Platform.OS === 'android' ? { os: 'android' } : {}) })
}

/** Turn on automatic renewal for the current plan; the store then authorises the mandate at Cashfree. */
export function startB2BAutopay(payload: { acceptTerms: boolean; termsVersion: string; platform: 'web' | 'native'; planId?: string }): Promise<B2BAutopayStart> {
  return post<B2BAutopayStart>('/api/b2b/autopay', payload)
}

export function fetchB2BPaymentStatus(orderId: string): Promise<B2BPaymentStatus> {
  return getJson<B2BPaymentStatus>(`/api/b2b/payments/${encodeURIComponent(orderId)}`)
}

/** Hosted checkout page on the API, opened in an in-app browser on iPad. */
export function b2bCheckoutUrl(paymentSessionId: string): string {
  return `${BASE}/pay/b2b/checkout?session=${encodeURIComponent(paymentSessionId)}`
}

// ─── Owner portal (/api/owner/*, backend/routes/owner.mjs) ────────────────────

/** An API refusal with its machine-readable code and any extra fields (e.g. per-field errors). */
export class ApiError extends Error {
  status: number
  code: string | null
  extra: Record<string, any>
  constructor(status: number, message: string, code: string | null, extra: Record<string, any>) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

async function ownerCall<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, auth = true): Promise<T> {
  let res: Response
  try {
    res = await netFetch(`${BASE}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(auth ? await authHeaders() : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'Can’t reach Atelier right now. Check your connection and try again.', 'network', {})
  }
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const { error: _error, code, ...extra } = json ?? {}
    throw new ApiError(res.status, errorText(json) || `Server error ${res.status}`, typeof code === 'string' ? code : null, extra)
  }
  return json as T
}

/** Any signed-in API call: JSON in and out; a refusal throws ApiError (status, code, message). */
export function apiCall<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  return ownerCall<T>(method, path, body)
}

export type OwnerPurpose = 'activation' | 'reset'
export interface OwnerSessionTokens { accessToken: string; refreshToken: string; expiresAt: number; sessionExpiresAt: string }
export interface CodeSent { maskedEmail: string; resendInSec: number; expiresInSec: number }

export const ownerVerify = (orgCode: string, email: string, purpose: OwnerPurpose) =>
  ownerCall<CodeSent>('POST', purpose === 'reset' ? '/api/owner/forgot' : '/api/owner/activate/verify', { org_code: orgCode, email }, false)
export const ownerResendCode = (email: string, purpose: OwnerPurpose) =>
  ownerCall<CodeSent>('POST', '/api/owner/otp/resend', { email, purpose }, false)
export const ownerConfirmCode = (email: string, code: string, purpose: OwnerPurpose) =>
  ownerCall<{ token: string; expiresInSec: number }>('POST', '/api/owner/otp/confirm', { email, code, purpose }, false)
export const ownerTokenStatus = (token: string) =>
  ownerCall<{ valid: boolean; reason?: 'token_expired' | 'already_active'; purpose?: OwnerPurpose }>('POST', '/api/owner/token/status', { token }, false)
export const ownerSetPassword = (token: string, password: string) =>
  ownerCall<{ session: OwnerSessionTokens }>('POST', '/api/owner/password', { token, password }, false)
export const ownerLogin = (email: string, password: string, remember: boolean) =>
  ownerCall<{ session: OwnerSessionTokens }>('POST', '/api/owner/login', { email, password, remember }, false)
export const ownerLogout = () => ownerCall<{ ok: true }>('POST', '/api/owner/logout', {})

export type OwnerNotificationCategory = 'purchases' | 'payments' | 'store_activity' | 'deals' | 'gift_cards' | 'account'
export interface NotifyPrefs {
  categories: Record<OwnerNotificationCategory, boolean>
  email: boolean
  inApp: true
}
export interface OwnerProfile {
  owner: { id: string; name: string; email: string; phone: string; activatedAt: string | null }
  organization: { id: string; name: string; legalName: string; logoUrl: string | null; code: string }
  totalStores: number
  notifyPrefs: NotifyPrefs
  /** The Customer Data Protection Terms for the organization (missing on older servers). */
  dataTerms?: OwnerDataTerms
}
export interface OwnerDataTerms {
  version: string
  path: string
  /** False until the database is set up for acceptances. */
  available: boolean
  accepted: { at: string; name: string; email: string } | null
}
export const fetchOwnerMe = () => ownerCall<OwnerProfile & { unread: number }>('GET', '/api/owner/me')
/** The organization's logo, one for the whole company (portal and every store): PNG, JPEG or WebP, up to 2 MB. */
export const setOwnerLogo = (dataUri: string) => ownerCall<{ logoUrl: string | null }>('POST', '/api/owner/logo', { dataUri })
export const removeOwnerLogo = () => ownerCall<{ logoUrl: null }>('DELETE', '/api/owner/logo')
/** A change to name or phone needs `code` (from sendOwnerProfileCode); notifyPrefs don't. */
export const updateOwnerProfile = (patch: { name?: string; phone?: string; code?: string; notifyPrefs?: Partial<NotifyPrefs> }) =>
  ownerCall<OwnerProfile>('PATCH', '/api/owner/profile', patch)
/** Accept the Customer Data Protection Terms (that version) for the organization. */
export const acceptOwnerDataTerms = (version: string) =>
  ownerCall<OwnerProfile>('POST', '/api/owner/terms/accept', { version, accept: true })
/** Profile → Edit, step 1: email a 6-digit code to the signed-in owner. */
export const sendOwnerProfileCode = () =>
  ownerCall<{ maskedEmail: string; resendInSec: number; expiresInSec: number }>('POST', '/api/owner/profile/code', {})
/** Change password, step 1: email a 6-digit code to the signed-in owner. */
export const sendOwnerPasswordCode = () =>
  ownerCall<{ maskedEmail: string; resendInSec: number; expiresInSec: number }>('POST', '/api/owner/profile/password/code', {})
/** Step 2: the emailed code and the new password. */
export const changeOwnerPassword = (code: string, next: string) =>
  ownerCall<{ ok: true }>('POST', '/api/owner/profile/password', { code, next })

/** Delete company account, step 1: email a 6-digit code to the signed-in owner. */
export const sendOwnerDeleteAccountCode = () =>
  ownerCall<{ maskedEmail: string; resendInSec: number; expiresInSec: number }>('POST', '/api/owner/account/delete/code', {})
/**
 * Step 2: the company's name, typed to confirm, and the emailed code. Deletes
 * the company for good (backend/lib/ownerAccount.mjs); the owner is signed out.
 */
export const deleteOwnerCompanyAccount = (confirmName: string, code: string) =>
  ownerCall<{ ok: true; stores: number; creditsRemoved: number }>('POST', '/api/owner/account/delete', { confirmName, code })

export interface OwnerSession { id: string; device: string; createdAt: string; lastActiveAt: string; expiresAt: string; remember: boolean; current: boolean }
export const fetchOwnerSessions = () => ownerCall<{ sessions: OwnerSession[] }>('GET', '/api/owner/sessions')
export const signOutOtherOwnerSessions = () => ownerCall<{ ok: true }>('DELETE', '/api/owner/sessions')

export type OwnerStoreStatus = 'invited' | 'pending' | 'active' | 'low_credits' | 'expired' | 'invite_expired' | 'deactivated'
export interface OwnerStoreRow {
  id: string
  name: string
  city: string
  state: string
  address: string
  pincode: string
  location: string
  managerName: string
  managerEmail: string
  managerPhone: string
  status: OwnerStoreStatus
  needsAttention: boolean
  emailNotDelivered: boolean
  devices: number
  packageName: string | null
  creditsUsed: number
  creditsTotal: number
  usableCredits: number
  topupCredits: number
  lastPaymentAt: string | null
  renewalAt: string | null
  trialEndsAt: string | null
  createdAt: string
  invitedAt: string | null
  activatedAt: string | null
  deactivatedAt: string | null
  invite: { id: string; status: string; sentAt: string; expiresAt: string; emailStatus: string } | null
  /** Paused by the store or the owner (missing on older servers). */
  paused?: boolean
}
export interface OwnerSummary {
  totalStores: number
  byStatus: Record<OwnerStoreStatus, number>
  connectedDevices: number
  creditsUsedThisMonth: number
  creditsUsedPct: number
  needsAttention: number
  /** Stores that can be paused, and how many are (null before the database update; missing on older servers). */
  pausableStores?: number | null
  pausedStores?: number | null
}
export type OwnerSortKey = 'name' | 'location' | 'manager' | 'status' | 'devices' | 'package' | 'credits' | 'lastPayment' | 'created'
export interface OwnerStoreQuery { search?: string; status?: string[]; sort?: OwnerSortKey | null; dir?: 'asc' | 'desc'; page?: number }
export interface OwnerStorePage { stores: OwnerStoreRow[]; total: number; page: number; pageSize: number; pages: number }
export interface OwnerStoreDetail {
  store: OwnerStoreRow
  /** `code`: the 6-digit device code (missing on older servers). */
  devices: { id: string; name: string; code?: string | null; type: string; lastActiveAt: string | null; online: boolean; blocked: boolean }[]
  credits: { packageName: string | null; packageCredits: number; used: number; remaining: number; topup: number; startsAt: string | null; endsAt: string | null }
  usage: { day: string; used: number }[]
  payments: { id: string; date: string; package: string; amount: number; currency: string; method: string | null; last4: string | null; status: 'paid' | 'failed' | 'on_hold'; invoiceUrl: string | null }[]
  /** Cancel / pause / reserve (missing on older servers; null when unavailable). */
  controls?: B2BPlanControls | null
}
export interface AddStoreInput {
  storeName: string
  city: string
  state: string
  address: string
  pincode: string
  managerName: string
  managerEmail: string
  countryCode: string
  managerPhone: string
  note: string
}
type InviteResult = { store: OwnerStoreRow; emailStatus: 'sent' | 'failed' | 'skipped' }

export const fetchOwnerSummary = () => ownerCall<OwnerSummary>('GET', '/api/owner/dashboard/summary')
export function fetchOwnerStores(q: OwnerStoreQuery): Promise<OwnerStorePage> {
  const params = new URLSearchParams()
  if (q.search) params.set('search', q.search)
  if (q.status?.length) params.set('status', q.status.join(','))
  if (q.sort) params.set('sort', q.sort)
  if (q.dir) params.set('dir', q.dir)
  if (q.page) params.set('page', String(q.page))
  const qs = params.toString()
  return ownerCall<OwnerStorePage>('GET', `/api/owner/stores${qs ? `?${qs}` : ''}`)
}
const storePath = (id: string) => `/api/owner/stores/${encodeURIComponent(id)}`
export const fetchOwnerStore = (id: string) => ownerCall<OwnerStoreDetail>('GET', storePath(id))
export const addOwnerStore = (input: AddStoreInput) => ownerCall<InviteResult>('POST', '/api/owner/stores', input)
export const resendStoreInvite = (id: string) => ownerCall<InviteResult>('POST', `${storePath(id)}/invite/resend`, {})
export const fetchStoreInviteLink = (id: string) => ownerCall<{ url: string; expiresAt: string }>('GET', `${storePath(id)}/invite/link`)
export const changeStoreInviteEmail = (id: string, email: string) => ownerCall<InviteResult>('PATCH', `${storePath(id)}/invite`, { email })
export const revokeStoreInvite = (id: string) => ownerCall<{ ok: true }>('DELETE', `${storePath(id)}/invite`)
export const deleteInvitedStore = (id: string) => ownerCall<{ ok: true }>('DELETE', storePath(id))
export const deactivateOwnerStore = (id: string) => ownerCall<{ store: OwnerStoreRow }>('POST', `${storePath(id)}/deactivate`, {})
/** Pause (or resume) every store of the organization. `failed`: names of stores that couldn't be changed. */
export const pauseAllOwnerStores = (pause: boolean) =>
  ownerCall<{ changed: number; unchanged: number; failed: string[] }>('POST', '/api/owner/stores/pause-all', { pause })
/** Cancel / undo, pause / resume, or reserve credits for a store (credits: 0 releases). */
export const changeOwnerStorePlan = (id: string, action: B2BPlanAction, credits?: number) =>
  ownerCall<OwnerStoreDetail>('POST', `${storePath(id)}/plan`, { action, credits })
/** Remove a deactivated store; one with payment records is only hidden (they're kept). */
export const removeOwnerStore = (id: string) => ownerCall<{ ok: true; paymentRecordsKept: boolean }>('POST', `${storePath(id)}/remove`, {})

export interface OwnerNotificationLink { screen: 'store' | 'profile' | 'offer' | 'gift_card' | 'add-store'; storeId?: string; section?: string }
export interface OwnerNotification {
  id: string
  category: OwnerNotificationCategory
  title: string
  body: string
  storeId: string | null
  storeName: string | null
  link: OwnerNotificationLink | null
  data: { expiresAt?: string | null; cta?: string | null; code?: string | null; amountInr?: number | null } | null
  read: boolean
  createdAt: string
}
export function fetchOwnerNotifications(q: {
  category?: OwnerNotificationCategory | null
  /** Any of these categories (sent comma-separated). */
  categories?: OwnerNotificationCategory[]
  unreadOnly?: boolean; cursor?: string | null
}) {
  const params = new URLSearchParams()
  const cats = q.categories?.length ? q.categories : q.category ? [q.category] : []
  if (cats.length) params.set('category', cats.join(','))
  if (q.unreadOnly) params.set('unread_only', 'true')
  if (q.cursor) params.set('cursor', q.cursor)
  const qs = params.toString()
  return ownerCall<{ items: OwnerNotification[]; nextCursor: string | null }>('GET', `/api/owner/notifications${qs ? `?${qs}` : ''}`)
}
export const fetchOwnerUnread = () => ownerCall<{ count: number }>('GET', '/api/owner/notifications/unread-count')
export const setOwnerNotificationRead = (id: string, read: boolean) =>
  ownerCall<{ ok: true }>('PATCH', `/api/owner/notifications/${encodeURIComponent(id)}`, { read })
export const markAllOwnerNotificationsRead = () => ownerCall<{ ok: true }>('POST', '/api/owner/notifications/read-all', {})
export const deleteOwnerNotification = (id: string) => ownerCall<{ ok: true }>('DELETE', `/api/owner/notifications/${encodeURIComponent(id)}`)

// ─── Store manager: accepting an owner's invite (/invite?token=…) ─────────────
/** signInRequired: the email has a confirmed Atelier account, which accepts by signing in (older APIs: hasAccount only). */
export interface StoreInvite { storeName: string; city: string; organization: string; managerName: string; managerEmail: string; hasAccount: boolean; signInRequired?: boolean; expiresAt: string }
export const fetchStoreInvite = (token: string) => ownerCall<StoreInvite>('GET', `/api/invites/${encodeURIComponent(token)}`, undefined, false)
/** Emails the invited manager a 6-digit code for setting the store login's password. */
export const sendStoreInviteCode = (token: string) =>
  ownerCall<{ sent: true; resendInSec: number }>('POST', `/api/invites/${encodeURIComponent(token)}/code`, {}, false)
/**
 * code: the emailed code, which sets `password` for a new or an existing account.
 * signedIn: send this browser's session, for an existing account that just signed in to accept.
 */
export const acceptStoreInvite = (token: string, password?: string, signedIn = false, code?: string) =>
  ownerCall<{ email: string; storeName: string; hadAccount: boolean; passwordSet?: boolean }>('POST', `/api/invites/${encodeURIComponent(token)}/accept`, { password, code }, signedIn)
