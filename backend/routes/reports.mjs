import express from 'express'
import { callerOf } from '../lib/identity.mjs'
import { logAppEvent } from '../lib/clients.mjs'
import { sendEmail } from '../lib/email.mjs'
import { allow } from '../lib/rateLimit.mjs'

// =============================================================================
// POST /api/ai/report  { feature, reason, note?, refId? } → { ok: true }
//
// "Report this result" on every AI answer (try-on image, size, verdict, style,
// colour). Google Play's AI-generated content policy asks for a way to flag
// offensive output without leaving the app. Not an AI call, so none of the
// routes/ai.mjs steps apply: signed-in callers only, limited per caller.
//
// Each report is an app_events row (event 'ai_result_reported', kept 180 days
// by lib/retention.mjs) and, when CONTENT_REPORTS_EMAIL is set, an email to
// that inbox. No photo is attached: refId (the try-on / result id) is enough
// to look it up, and a photo should not travel by email.
// =============================================================================

const router = express.Router()
export default router

export const REPORT_FEATURES = new Set(['tryon', 'size', 'verdict', 'style', 'color'])
export const REPORT_REASONS = {
  offensive: 'Offensive or hateful',
  sexual: 'Sexual or revealing',
  distorted: 'Distorted body or wrong person',
  harmful: 'Harmful or dangerous advice',
  inaccurate: 'Wrong or misleading',
  other: 'Something else',
}
const REPORTS_PER_HOUR = 20
const NOTE_MAX = 500

router.post('/api/ai/report', async (req, res) => {
  const { feature, reason, note, refId } = req.body || {}
  const { user, store, device } = await callerOf(req)
  if (!user) return res.status(401).json({ error: 'Sign in to report a result.' })
  if (!REPORT_FEATURES.has(feature) || !Object.hasOwn(REPORT_REASONS, reason)) {
    return res.status(400).json({ error: 'Choose what is wrong with this result.' })
  }
  if (!allow('ai-report', user.id, REPORTS_PER_HOUR, 60 * 60_000)) {
    return res.status(429).json({ error: 'You’ve sent a lot of reports. Please try again later.' })
  }
  const cleanNote = typeof note === 'string' ? note.trim().slice(0, NOTE_MAX) : ''
  const cleanRef = typeof refId === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(refId) ? refId : null
  const channel = store ? 'b2b' : 'b2c'

  await logAppEvent({
    event: 'ai_result_reported', channel, userId: user.id,
    clientId: store?.clientId, companyId: store?.companyId, deviceId: device?.id,
    metadata: { feature, reason, note: cleanNote || null, refId: cleanRef },
  })
  console.info(`[Atelier] AI result reported: ${feature}/${reason} by ${user.id}${store ? ` (store ${store.clientId})` : ''}`)

  const to = (process.env.CONTENT_REPORTS_EMAIL || '').trim()
  if (to) {
    const sent = await sendEmail({
      to,
      subject: `Atelier: AI ${feature} result reported (${REPORT_REASONS[reason]})`,
      body: [
        `Feature: ${feature}`,
        `Reason: ${REPORT_REASONS[reason]}`,
        `Result id: ${cleanRef ?? 'not saved'}`,
        `Account: ${user.id}${store ? `\nStore: ${store.clientId}` : ''}`,
        cleanNote ? `Note from the user:\n${cleanNote}` : 'No note.',
        'The report is also in app_events (event ai_result_reported).',
      ].join('\n\n'),
    }).catch((err) => ({ status: 'failed', error: err?.message }))
    if (sent.status === 'failed') console.warn('[Atelier] AI report email failed:', sent.error)
  }
  return res.json({ ok: true })
})
