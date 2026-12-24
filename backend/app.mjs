import express from 'express'
import { domainOf } from './lib/safeFetch.mjs'
import { logUsage } from './lib/usage.mjs'
import { newMeter, withMeter, meterTotals } from './lib/aiCost.mjs'
import { logAppEvent } from './lib/clients.mjs'
import { callerOf } from './lib/identity.mjs'
import accountRoutes from './routes/account.mjs'
import paymentsRoutes, { webhookHandler } from './routes/payments.mjs'
import embedRoutes from './routes/embed.mjs'
import b2bRoutes from './routes/b2b.mjs'
import aiRoutes from './routes/ai.mjs'
import adminRoutes from './routes/admin.mjs'
import ownerRoutes from './routes/owner.mjs'
import authRoutes from './routes/auth.mjs'
import appDataRoutes, { APP_IMAGE_ROUTES } from './routes/appData.mjs'
import fileRoutes from './routes/files.mjs'
import reportRoutes from './routes/reports.mjs'
import supportRoutes from './routes/support.mjs'

// =============================================================================
// The Express app: shared middleware, then one route module per area.
//   routes/account.mjs   membership, partner credit status, sign-in helpers, events, delete account
//   routes/payments.mjs  B2C credit packs + the Cashfree webhook (lib/payments.mjs)
//   routes/embed.mjs     website-embed SSO, history, partner API
//   routes/b2b.mjs       store app session, notices, Plan & Credits, iPad checkout pages
//   routes/ai.mjs        style, colour, size, verdict, safety, garment-from-link, try-on
//   routes/reports.mjs   "Report this result" on AI answers (Play AI-content policy)
//   routes/support.mjs   "Raise a ticket" in Help & support (lib/support.mjs)
//   routes/admin.mjs     daily job, admin notifications, support tickets (shared-secret endpoints)
//   routes/owner.mjs     owner portal (/api/owner/*) and the store manager's invite link
// Who is calling is worked out once per request: lib/identity.mjs.
// =============================================================================

// CORS: the web app and this API are on different origins, so the browser blocks
// calls unless we echo an allowed Origin. Localhost covers dev (not allowed in
// production); production origins come from CORS_ALLOWED_ORIGINS (comma-separated).
const DEV_ORIGINS = [
  'http://localhost:5173', // Vite web app
  'http://localhost:5174', // alternate web port
  'http://localhost:8081', // Expo web
  'http://localhost:8082',
  'http://localhost:5199', // VERVE retail demo
]

// One usage_events row per AI feature call, written after the response is sent
// so it never slows or breaks the feature. Status comes from the response:
// every AI route marks a fallback with `fallback: true` (lib/ai.mjs).
const FEATURE_ROUTES = {
  '/api/style': 'style',
  '/api/color': 'color',
  '/api/size': 'size',
  '/api/verdict': 'verdict',
  '/api/tryon': 'tryon',
  '/api/garment/from-url': 'garment_from_url',
}
// Routes that take photos as base64 JSON: the only ones allowed a large body.
// Everything else is capped at 1 MB, so a flood of huge bodies can't exhaust memory.
const IMAGE_ROUTES = new Set(['/api/tryon', '/api/style', '/api/color', '/api/size', '/api/verdict', '/api/safety/check', '/api/embed/history', '/api/owner/logo', '/api/palette', '/api/admin/prompt-test', ...APP_IMAGE_ROUTES])
const IMAGE_BODY_LIMIT = '25mb'
const BODY_LIMIT = '1mb'

const INPUT_SOURCES = new Set(['link', 'screenshot', 'upload', 'gallery', 'camera', 'catalog'])

/**
 * The call's time and estimated Gemini cost, for usage_events.metadata:
 * ms (the whole request), geminiCalls, costUsd (an estimate, lib/aiCost.mjs),
 * and for a try-on the image model and the time of each stage: `stages` as text
 * ("plan+detect 2.1s, …", seconds) and `stageMs` as [{ name, ms }] (milliseconds).
 */
export function callCost(res) {
  const meter = res.locals.meter
  if (!meter) return {}
  const totals = meterTotals(meter)
  const body = res.locals.responseBody || {}
  return {
    ms: Date.now() - (res.locals.startedAt ?? Date.now()),
    geminiCalls: totals.calls,
    costUsd: totals.usd,
    ...(typeof body.model === 'string' ? { model: body.model } : {}),
    ...(totals.notes.stages ? { stages: totals.notes.stages } : {}),
    ...(totals.notes.stageMs?.length ? { stageMs: totals.notes.stageMs } : {}),
  }
}

async function recordUsage(req, res, feature) {
  try {
    const body = res.locals.responseBody || {}
    const code = res.statusCode
    const status = code === 402 ? 'paywall'
      : code === 401 ? 'denied'
      : code === 403 ? 'blocked'
      : code >= 400 ? 'error'
      : (body.fallback || body.demo || body.debug || body.error) ? 'fallback'
      : 'success'
    const rb = req.body || {}
    const { user, store, device } = await callerOf(req)
    const sourceUrl = feature === 'garment_from_url' ? rb.url : (rb.productUrl || rb.garmentImageUrl || null)
    const source = INPUT_SOURCES.has(rb.inputSource) ? rb.inputSource
      : feature === 'garment_from_url' ? 'link'
      : rb.productId ? 'catalog'
      : rb.garmentImageUrl ? 'link'
      : null

    await logUsage({
      userId: user?.id ?? null,
      feature,
      status,
      productName: rb.garmentName || body.name || null,
      metadata: {
        http: code,
        ...(body.size ? { size: body.size } : {}),
        ...(body.call ? { call: body.call } : {}),
        ...(rb.occasion ? { occasion: rb.occasion } : {}),
        ...(body.fallbackReason ? { fallbackReason: body.fallbackReason } : {}),
        ...callCost(res),
      },
      columns: {
        channel: store ? 'b2b' : 'b2c',
        company_id: store?.companyId ?? null,
        store_id: store?.clientId ?? null,
        device_id: device?.id ?? null,
        credits_used: feature === 'tryon' && status === 'success' ? 1 : 0,
        brand: rb.garmentBrand || body.brand || null,
        source,
        source_url: typeof sourceUrl === 'string' ? sourceUrl.slice(0, 1000) : null,
        domain: typeof sourceUrl === 'string' ? domainOf(sourceUrl) : null,
      },
    })

    if (code === 402) {
      await logAppEvent({
        event: 'credit_limit_hit', userId: user?.id, clientId: store?.clientId,
        companyId: store?.companyId, deviceId: device?.id, metadata: { feature },
      })
    }
  } catch (err) {
    console.warn('[Atelier] recordUsage failed:', err?.message)
  }
}

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  const allowedOrigins = [
    ...(process.env.NODE_ENV === 'production' ? [] : DEV_ORIGINS),
    ...(process.env.CORS_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
  ]

  app.use((req, res, next) => {
    const origin = req.headers.origin
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Atelier-Device, X-Embed-Session')
    if (req.method === 'OPTIONS') return res.sendStatus(204)
    next()
  })

  // Security headers on every answer (the HTML pages under /pay and /legal too).
  // HSTS only matters over HTTPS (Caddy); browsers ignore it on plain http.
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Strict-Transport-Security', 'max-age=31536000')
    next()
  })

  // The webhook needs the RAW body (its signature covers the exact bytes), so it
  // is registered before express.json().
  app.post('/api/payments/webhook', express.raw({ type: '*/*', limit: '2mb' }), webhookHandler)

  const imageJson = express.json({ limit: IMAGE_BODY_LIMIT })
  const json = express.json({ limit: BODY_LIMIT })
  app.use((req, res, next) => (IMAGE_ROUTES.has(req.path) ? imageJson : json)(req, res, next))

  // Request log: every route, every status.
  app.use((req, res, next) => {
    const start = Date.now()
    res.on('finish', () => {
      const ms = Date.now() - start
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'log'
      console[level](`[Atelier] ${req.method} ${req.path} → ${res.statusCode} (${ms}ms)`)
    })
    next()
  })

  app.use((req, res, next) => {
    const feature = req.method === 'POST' ? FEATURE_ROUTES[req.path] : null
    if (!feature) return next()
    const json = res.json.bind(res)
    res.json = (body) => { res.locals.responseBody = body; return json(body) }
    // Every Gemini call the route makes is added to this meter: its time and
    // estimated cost go on the usage_events row (lib/aiCost.mjs).
    res.locals.meter = newMeter()
    res.locals.startedAt = Date.now()
    // A repeated try-on answered from the held one (res.locals.replayed) was logged the first time.
    res.on('finish', () => { if (!res.locals.replayed) recordUsage(req, res, feature) })
    withMeter(res.locals.meter, next)
  })

  app.get('/', (_req, res) => res.redirect('/api/health'))
  app.get('/api/health', (_req, res) => res.json({ ok: true, ts: Date.now() }))
  // Plain /health for platform health checks (and quick "is it alive?" curls).
  app.get('/health', (_req, res) => res.json({ ok: true, ts: Date.now() }))
  // The oldest installed app (iPad / phone) still allowed. Older builds show a
  // blocking "Please update" screen with the store link (frontend/lib/appVersion.ts).
  app.get('/api/app/version', (_req, res) => {
    const v = (process.env.MIN_APP_VERSION || '').trim()
    res.json({
      minVersion: /^\d+(\.\d+){0,2}$/.test(v) ? v : null,
      storeUrl: {
        android: (process.env.APP_STORE_URL_ANDROID || '').trim() || 'https://play.google.com/store/apps/details?id=com.quasar.ateliermobile',
        ios: (process.env.APP_STORE_URL_IOS || '').trim() || null,
      },
    })
  })

  app.use(fileRoutes)
  app.use(authRoutes)
  app.use(appDataRoutes)
  app.use(accountRoutes)
  app.use(paymentsRoutes)
  app.use(embedRoutes)
  app.use(b2bRoutes)
  app.use(adminRoutes)
  app.use(ownerRoutes)
  app.use(reportRoutes)
  app.use(supportRoutes)
  app.use(aiRoutes)

  // Errors thrown synchronously or passed to next(err) (e.g. a malformed JSON
  // body): answer with JSON instead of Express's HTML error page.
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON body.' })
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'That request is too large.', message: 'That photo is too large — try a smaller one.' })
    console.error('[Atelier] unhandled route error:', err?.message)
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong — please try again.' })
  })

  return app
}
