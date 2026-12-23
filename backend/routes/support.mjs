import express from 'express'
import { callerOf, ownerOf } from '../lib/identity.mjs'
import { serviceDb } from '../lib/db.mjs'
import { allow } from '../lib/rateLimit.mjs'
import { createTicket, parseTicketInput } from '../lib/support.mjs'

// =============================================================================
// POST /api/support/tickets  { category, subject, message, platform?, appVersion? }
//   → { ticket: { id, number, ref, status, createdAt }, confirmationEmail }
//
// "Raise a ticket" in Help & support (shopper app, store app, owner portal).
// Signed-in callers only: the sign-in pages keep the plain support email.
// Where it came from (shopper / store / owner) is worked out here from the
// caller. The ticket and its emails: lib/support.mjs. The admin portal's side
// (list, reply, status): routes/admin.mjs.
// =============================================================================

const router = express.Router()
export default router

const TICKETS_PER_HOUR = 5
const TICKETS_PER_DAY = 15

router.post('/api/support/tickets', async (req, res) => {
  const { user, store } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in to raise a ticket.' })
  if (!user.email) return res.status(400).json({ error: 'Your account has no email address for our reply. Please email Atelier support instead.' })

  const parsed = parseTicketInput(req.body)
  if (parsed.error) return res.status(400).json({ error: parsed.error, field: parsed.field })

  if (!allow('support-ticket-hour', user.id, TICKETS_PER_HOUR, 60 * 60_000) ||
      !allow('support-ticket-day', user.id, TICKETS_PER_DAY, 24 * 60 * 60_000)) {
    return res.status(429).json({ error: 'You’ve raised several tickets already. We’ll reply to those soon; please try again later.' })
  }

  const db = serviceDb()
  if (!db) return res.status(503).json({ error: 'Tickets aren’t available right now. Please email Atelier support instead.' })

  let source = 'shopper'
  let companyId = null
  let storeId = null
  if (store) {
    source = 'store'
    companyId = store.companyId ?? null
    storeId = store.clientId ?? null
  } else {
    const { ctx } = await ownerOf(req)
    if (ctx) {
      source = 'owner'
      companyId = ctx.company?.company_id ?? ctx.owner?.company_id ?? null
    }
  }

  const r = await createTicket(db, { user, source, companyId, storeId, input: parsed.value })
  if (r.error) {
    console.error(`[Atelier] raising a ticket failed${r.missingSchema ? ' (support-tickets.sql not applied)' : ''}:`, r.error)
    return res.status(503).json({ error: 'Couldn’t raise your ticket right now. Please try again, or email Atelier support.' })
  }
  return res.json({ ticket: r.ticket, confirmationEmail: r.confirmationEmail })
})
