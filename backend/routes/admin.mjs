import express from 'express'
import crypto from 'crypto'
import { sendNotification } from '../lib/notify.mjs'
import { CATEGORIES, notifyOwner } from '../lib/ownerNotify.mjs'
import { serviceDb } from '../lib/db.mjs'
import { runDailyJob } from '../jobs/daily.mjs'
import { REPLY_MAX, TICKET_STATUSES, getTicket, isTicketId, listTickets, replyToTicket, setTicketStatus } from '../lib/support.mjs'
import { allow, blocked, clientIp } from '../lib/rateLimit.mjs'
import { parsePromptTest, runPromptTest, getPromptTest } from '../lib/promptTest.mjs'

const router = express.Router()
export default router

// ---------------------------------------------------------------------------
// Server-to-server endpoints (never called by the apps). Each needs its own
// shared secret in a header; unset secret → the endpoint is off. A secret is
// never logged: the request log (app.mjs) writes only the method and path.
// ---------------------------------------------------------------------------
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest()

/** The header holds the secret: compared in constant time, whatever the lengths. */
function secretOk(req, header, envName) {
  const expected = process.env[envName]
  const given = req.headers[header]
  if (!expected || typeof given !== 'string') return false
  return crypto.timingSafeEqual(digest(given), digest(expected))
}

// x-admin-secret: after 10 wrong secrets from one IP in 15 minutes, that IP is
// refused (429) for the rest of the window, even with the right secret.
const BAD_SECRET_LIMIT = 10
const BAD_SECRET_WINDOW_MS = 15 * 60_000

/** Checks x-admin-secret; answers 401 or 429 itself and returns false when the call may not go on. */
function adminOk(req, res) {
  const ip = clientIp(req)
  if (blocked('admin-bad-secret', ip, BAD_SECRET_LIMIT, BAD_SECRET_WINDOW_MS)) {
    res.status(429).json({ error: 'too many wrong secrets: try again later' })
    return false
  }
  if (!secretOk(req, 'x-admin-secret', 'ADMIN_API_SECRET')) {
    allow('admin-bad-secret', ip, BAD_SECRET_LIMIT, BAD_SECRET_WINDOW_MS)
    res.status(401).json({ error: 'unauthorized' })
    return false
  }
  return true
}

// POST /api/jobs/daily — run the daily maintenance job (folder expiry, plan
// expiry, credit notifications). For an external scheduler; the Droplet's cron
// runs `npm run job:daily` directly instead.
router.post('/api/jobs/daily', async (req, res) => {
  if (!secretOk(req, 'x-job-secret', 'JOBS_SECRET')) return res.status(401).json({ error: 'unauthorized' })
  try {
    return res.json(await runDailyJob())
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
})

// POST /api/admin/notify — the admin dashboard's "Notify" / "Notify all"
// (spec §5.9). Body: { recipients: [{ type: 'b2b_store'|'b2c_user', id }],
// template, channels?, subject?, body?, sentBy? }. Respects the 24 h cooldown.
router.post('/api/admin/notify', async (req, res) => {
  if (!adminOk(req, res)) return
  const { recipients, template, channels, subject, body, sentBy } = req.body || {}
  if (!Array.isArray(recipients) || recipients.length === 0 || recipients.length > 500) {
    return res.status(400).json({ error: 'recipients must be a list of 1–500 { type, id }' })
  }
  const results = []
  for (const r of recipients) {
    results.push({
      ...r,
      ...(await sendNotification({
        recipientType: r?.type, recipientId: r?.id, template, channels, subject, body,
        trigger: 'manual', sentBy: sentBy ?? null,
      })),
    })
  }
  return res.json({ sent: results.filter((r) => r.sent).length, results })
})

// POST /api/admin/owner-notify — Atelier posts to owners' Notifications feed:
// deals & offers and gift cards (or any category). Body: { companyIds?: uuid[]
// | all: true, category, title, body, expiresAt?, cta?, code?, amountInr? }.
router.post('/api/admin/owner-notify', async (req, res) => {
  if (!adminOk(req, res)) return
  const b = req.body || {}
  if (!CATEGORIES.includes(b.category)) return res.status(400).json({ error: `category must be one of ${CATEGORIES.join(', ')}` })
  if (typeof b.title !== 'string' || !b.title.trim() || typeof b.body !== 'string' || !b.body.trim()) {
    return res.status(400).json({ error: 'title and body are required' })
  }
  const db = serviceDb()
  if (!db) return res.status(503).json({ error: 'no database' })
  let companyIds = Array.isArray(b.companyIds) ? b.companyIds.filter((id) => typeof id === 'string') : []
  if (b.all === true) {
    const { data, error } = await db.from('b2b_owners').select('company_id').not('activated_at', 'is', null)
    if (error) return res.status(500).json({ error: error.message })
    companyIds = (data ?? []).map((o) => o.company_id)
  }
  if (!companyIds.length || companyIds.length > 2000) return res.status(400).json({ error: 'give companyIds (1–2000) or all: true' })
  const kind = b.category === 'gift_cards' ? 'gift_card' : 'offer'
  const data = {
    expiresAt: typeof b.expiresAt === 'string' ? b.expiresAt : null,
    cta: typeof b.cta === 'string' ? b.cta.slice(0, 40) : null,
    code: typeof b.code === 'string' ? b.code.slice(0, 60) : null,
    amountInr: Number.isFinite(Number(b.amountInr)) ? Number(b.amountInr) : null,
  }
  const results = []
  for (const companyId of companyIds) {
    const r = await notifyOwner({
      companyId, category: b.category, title: b.title.trim(), body: b.body.trim(),
      data, link: ['deals', 'gift_cards'].includes(b.category) ? { screen: kind } : null,
    })
    results.push({ companyId, ...r })
  }
  return res.json({ posted: results.filter((r) => r.posted).length, results })
})

// ---------------------------------------------------------------------------
// Support tickets for the admin portal (lib/support.mjs). The portal may also
// read support_tickets / support_ticket_messages straight from RDS; a reply
// must come through here, so it is emailed by the API and saved with the ticket.
// ---------------------------------------------------------------------------
const NO_TICKETS = { error: 'support tickets are not set up (run database/migrations/support-tickets.sql)' }
// Calls a minute, for all callers together (the admin server is the only one).
const TICKET_LIMITS = { read: 300, write: 60 }

/** The secret, then the rate limit, then the database; null when it answered already. */
function ticketDb(req, res, kind = 'read') {
  if (!adminOk(req, res)) return null
  if (!allow(`admin-tickets-${kind}`, 'all', TICKET_LIMITS[kind], 60_000)) {
    res.status(429).json({ error: `too many ticket ${kind}s: at most ${TICKET_LIMITS[kind]} a minute` })
    return null
  }
  const db = serviceDb()
  if (!db) { res.status(503).json({ error: 'no database' }); return null }
  return db
}

function ticketError(res, r) {
  return r.missingSchema ? res.status(503).json(NO_TICKETS) : res.status(500).json({ error: r.error })
}

// GET /api/admin/tickets?status=open&source=shopper&category=payment&limit=50&offset=0
//   → { tickets: [...], total }  newest first
router.get('/api/admin/tickets', async (req, res) => {
  const db = ticketDb(req, res)
  if (!db) return
  const r = await listTickets(db, req.query)
  if (r.error) return ticketError(res, r)
  return res.json({ tickets: r.tickets, total: r.total })
})

// GET /api/admin/tickets/:id → { ticket, messages }  (messages: support's replies, oldest first)
router.get('/api/admin/tickets/:id', async (req, res) => {
  const db = ticketDb(req, res)
  if (!db) return
  if (!isTicketId(req.params.id)) return res.status(404).json({ error: 'no such ticket' })
  const r = await getTicket(db, req.params.id)
  if (r.error) return ticketError(res, r)
  if (!r.ticket) return res.status(404).json({ error: 'no such ticket' })
  return res.json({ ticket: r.ticket, messages: r.messages })
})

// PATCH /api/admin/tickets/:id { status } → { ticket }
router.patch('/api/admin/tickets/:id', async (req, res) => {
  const db = ticketDb(req, res, 'write')
  if (!db) return
  if (!isTicketId(req.params.id)) return res.status(404).json({ error: 'no such ticket' })
  const { status } = req.body || {}
  if (!TICKET_STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of ${TICKET_STATUSES.join(', ')}` })
  const r = await setTicketStatus(db, req.params.id, status)
  if (r.error) return ticketError(res, r)
  if (!r.ticket) return res.status(404).json({ error: 'no such ticket' })
  return res.json({ ticket: r.ticket })
})

// POST /api/admin/tickets/:id/reply { message, sentBy?, status? }
//   → { ticket, message, emailStatus: 'sent', saved }
// Emails the reply to the person (Reply-To: SUPPORT_TICKETS_EMAIL), then saves it.
// The email not sent → 502 and nothing saved, so the portal can safely retry.
router.post('/api/admin/tickets/:id/reply', async (req, res) => {
  const db = ticketDb(req, res, 'write')
  if (!db) return
  if (!isTicketId(req.params.id)) return res.status(404).json({ error: 'no such ticket' })
  const b = req.body || {}
  const message = typeof b.message === 'string' ? b.message.replace(/\r\n?/g, '\n').trim() : ''
  if (!message) return res.status(400).json({ error: 'message is required' })
  if (message.length > REPLY_MAX) return res.status(400).json({ error: `message is longer than ${REPLY_MAX} characters` })
  if (b.status !== undefined && !TICKET_STATUSES.includes(b.status)) {
    return res.status(400).json({ error: `status must be one of ${TICKET_STATUSES.join(', ')}` })
  }
  const sentBy = typeof b.sentBy === 'string' ? b.sentBy.trim().slice(0, 120) || null : null
  const r = await replyToTicket(db, req.params.id, { message, sentBy, status: b.status })
  if (r.emailStatus && r.emailStatus !== 'sent') {
    return res.status(r.emailStatus === 'skipped' ? 503 : 502).json({ error: `reply not sent: ${r.error}`, emailStatus: r.emailStatus })
  }
  if (r.error) return ticketError(res, r)
  if (!r.ticket) return res.status(404).json({ error: 'no such ticket' })
  return res.json({ ticket: r.ticket, message: r.message, emailStatus: r.emailStatus, saved: r.saved })
})

// ---------------------------------------------------------------------------
// Prompt tests for the admin portal's prompt editor (lib/promptTest.mjs). The
// portal saves and publishes wording itself (prompt_versions,
// publish_prompt_version()); the API reads the current one (lib/promptWording.mjs).
// A test charges no credit, touches no store or shopper, and is logged in
// prompt_activity with its estimated Gemini cost; at most prompt_test_daily_limit
// a day (India time), one at a time.
// ---------------------------------------------------------------------------

// POST /api/admin/prompt-test
//   { feature: 'style'|'size_catalog'|'size_photo'|'tryon',
//     a: { wording, versionId? }, b?: { wording, versionId? }, by: '<who>',
//     inputs: style        { photoBase64?, measurements?, occasion? }
//             size_catalog { measurements, garment: { name, fabric?, fit?, sizeChart? } }
//             size_photo   { measurements, garmentImageBase64, garmentName?, sizeChartText? }
//             tryon        { userPhotoBase64, garmentImageBase64, garmentName?, garmentColor?, garmentColorHex? } }
//   → { testId, feature, a: { ok, result | error, model?, costUsd, calls, ms }, b (or null),
//       costUsd, costEstimated: true, creditsCharged: 0, usedToday, dailyLimit, logged, photosKept, photoDays }
//   wording: only the editable part (lib/prompts.mjs); the API adds the locked parts.
//   result: the feature's own answer (style/size JSON; try-on { image: data URI }).
//   400 bad request · 409 a test is running · 429 daily limit · 503 not set up / live AI off
router.post('/api/admin/prompt-test', async (req, res) => {
  if (!adminOk(req, res)) return
  if (!allow('admin-prompt-test', 'all', 10, 60_000)) return res.status(429).json({ error: 'too many prompt tests: at most 10 a minute' })
  const parsed = parsePromptTest(req.body || {})
  if (parsed.error) return res.status(400).json({ error: parsed.error })
  try {
    const { status, body } = await runPromptTest(serviceDb(), parsed.value)
    return res.status(status).json(body)
  } catch (err) {
    console.error('[Atelier] prompt test failed:', err?.message || err)
    return res.status(500).json({ error: 'prompt test failed' })
  }
})

// GET /api/admin/prompt-tests/:id → { test (the prompt_activity row), photoLinks: { role: url }, photosDeleted }
//   photoLinks work for an hour; roles: user, garment, resultA, resultB (those kept).
router.get('/api/admin/prompt-tests/:id', async (req, res) => {
  if (!adminOk(req, res)) return
  if (!allow('admin-prompt-test-read', 'all', 300, 60_000)) return res.status(429).json({ error: 'too many reads: at most 300 a minute' })
  const db = serviceDb()
  if (!db) return res.status(503).json({ error: 'no database' })
  const { status, body } = await getPromptTest(db, req.params.id)
  return res.status(status).json(body)
})
