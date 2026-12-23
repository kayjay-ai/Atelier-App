import express from 'express'
import fs from 'fs'
import path from 'path'
import { TRYON_DIR, catalogOrNull, catalogPromptLines, groundPicks } from '../lib/catalog.mjs'
import { styleSystemPrompt, sizeSystemPrompt, sizeImageSystemPrompt, colorSystemPrompt, verdictSystemPrompt, paletteSystemPrompt } from '../lib/prompts.mjs'
import { recommendSize } from '../lib/sizeHeuristic.mjs'
import { STYLE_FALLBACK, COLOR_FALLBACK, ATELIER_BUSY_MESSAGE } from '../lib/fallbacks.mjs'
import { describeDataUrl, fetchGarmentAsDataUrl, runTryOnGeneration, tryOnUserMessage } from '../lib/tryon.mjs'
import { askJson, markFallback, imagePart, measurementsLine, imageClient, IMAGE_MODEL, describeGeminiError, demoMode, DEMO_MESSAGE } from '../lib/ai.mjs'
import { spender } from '../lib/spend.mjs'
import { featureSpec, RATE_WINDOW_MS, PER_IP_AI_CALLS, GARMENT_LINK_PER_CALLER } from '../lib/features.mjs'
import { creditContextFromBody } from '../lib/credits.mjs'
import { clientActive } from '../lib/clients.mjs'
import { suspendedByExpiry } from '../lib/b2bBilling.mjs'
import { serviceDb } from '../lib/db.mjs'
import { getMembership, membershipEnabled } from '../lib/membership.mjs'
import { shopperBlock } from '../lib/consent.mjs'
import { embedSessionOf } from '../lib/embedSession.mjs'
import { callerOf } from '../lib/identity.mjs'
import { allow, clientIp } from '../lib/rateLimit.mjs'
import { garmentFromUrl } from '../lib/garmentFromUrl.mjs'
import { heldTryOn, startHeldTryOn, validRequestId } from '../lib/tryonResults.mjs'
import { cleanSwatches, normalizeHex } from '../lib/colorSwatch.mjs'
import { restrictedGarmentName, RESTRICTED_GARMENT_MESSAGE } from '../lib/garmentSafety.mjs'

// =============================================================================
// The AI features. Every one runs the same steps, in this order:
//   1. gates     — embed-partner toggle, B2B store feature off (features.mjs),
//                  shopper under 18 / no consent (lib/consent.mjs) / paused
//   2. validate  — a bad request is refused before anything is charged
//   3. payer     — who pays: a verified embed partner, or a signed-in member /
//                  store. Anonymous calls are refused whenever a database is
//                  configured (only local development runs without one).
//   4. limit     — per-caller and per-IP call limits (features.mjs perCaller)
//   5. reserve   — spend a credit (lib/spend.mjs; free features charge nothing)
//   6. ask       — the Gemini call (lib/ai.mjs)
//   7. answer    — the result, or a marked fallback with the credit refunded
// =============================================================================

const router = express.Router()
export default router

const hasBearer = (req) => /^Bearer\s+/i.test(req.headers.authorization || '')

/** True when the caller's embed session has this feature switched off. */
function embedFeatureOff(req, embedKey) {
  const session = embedSessionOf(req)
  if (!session) return false // no embed session → the feature keeps its own gating
  if (session.features?.[embedKey] === false) {
    console.info(`[Atelier] blocked ${embedKey} for ${session.clientId}:${session.externalUserId} (disabled)`)
    return true
  }
  return false
}

const refusal = (res, status, type, message, { retryable = false } = {}) => {
  res.status(status).json({ fallback: true, retryable, message, error: { status, type, message } })
  return null
}

/**
 * Step 3: who pays for this call. Sends the refusal and returns null when the
 * caller can't be trusted. Returns { partner, caller, key }:
 *   partner — the embed partner paying (credits.mjs context), or null. It comes
 *             only from a VERIFIED embed session; a companyId in the body must
 *             match it. (Without a database — local development — the body's
 *             companyId is used as before.)
 *   caller  — the signed-in caller (lib/identity.mjs) when not a partner
 *   key     — who the call limits count against
 */
async function payerOf(req, res) {
  const asked = creditContextFromBody(req.body || {}).companyId
  const session = embedSessionOf(req)
  if (session) {
    if (asked && String(asked) !== session.clientId) {
      return refusal(res, 403, 'ClientMismatch', 'This embed session belongs to another partner.')
    }
    return {
      // credit_ledger.user_id references profiles, so an embed user is kept as a guest id.
      partner: { companyId: session.clientId, userId: null, guestId: `${session.clientId}:${session.externalUserId}`, referrerOrigin: null },
      caller: {},
      key: `embed:${session.clientId}:${session.externalUserId}`,
    }
  }
  if (asked) {
    if (membershipEnabled()) return refusal(res, 401, 'InvalidSession', 'Your session expired — reload the page to sign in again.')
    const partner = creditContextFromBody(req.body || {})
    return { partner, caller: {}, key: `dev-partner:${partner.userId ?? partner.guestId ?? clientIp(req)}` }
  }
  const caller = await callerOf(req)
  if (caller.tokenInvalid) {
    return refusal(res, 401, 'InvalidToken', 'Your session expired — please sign in again to keep trying things on.')
  }
  const key = caller.device ? `device:${caller.device.id}` : caller.user ? `user:${caller.user.id}` : `ip:${clientIp(req)}`
  return { partner: null, caller, key }
}

/** Sends a 401 and returns true for an anonymous caller while a database is configured. */
function refuseAnonymous(res, payer) {
  if (payer.partner || payer.caller.user || !membershipEnabled()) return false
  refusal(res, 401, 'SignInRequired', 'Sign in to use this feature.')
  return true
}

/** Step 4. Sends a 429 and returns true when the caller or its IP is over the limit. */
function rateLimited(req, res, name, perCaller, payer) {
  const ok = allow('ai-ip', clientIp(req), PER_IP_AI_CALLS, RATE_WINDOW_MS)
    && allow(`ai-${name}`, payer.key, perCaller, RATE_WINDOW_MS)
  if (ok) return false
  console.warn(`[Atelier] ${name}: rate limited (${payer.key})`)
  res.set('Retry-After', '60')
  refusal(res, 429, 'RateLimited', 'You’re going a little fast — wait a minute and try again.', { retryable: true })
  return true
}

/** Steps 3 + 4 for a feature; null when a refusal was sent. */
async function admit(req, res, feature) {
  const payer = await payerOf(req, res)
  if (!payer) return null
  if (refuseAnonymous(res, payer)) return null
  if (rateLimited(req, res, feature, featureSpec(feature).perCaller, payer)) return null
  return payer
}

/**
 * Why a store may not use a feature now, or null. `reason` lets the app answer
 * without matching the sentence: 'plan_ended' opens Plan & Credits.
 * @returns {Promise<{ message: string, reason: 'plan_ended' | 'store_paused' | 'not_activated' | 'feature_off' } | null>}
 */
async function storeBlocked(store, storeKey) {
  if (!clientActive(store)) {
    // Paused because the plan or trial ran out: the app stays open so staff can renew.
    const lapsed = store.status === 'suspended' && await suspendedByExpiry(serviceDb(), store.clientId).catch(() => false)
    return lapsed
      ? { reason: 'plan_ended', message: 'Your plan has ended — renew it in Plan & Credits to keep using try-ons.' }
      : { reason: 'store_paused', message: 'Your account is paused — contact Atelier support.' }
  }
  // No plan bought yet: every AI feature, free ones too, waits for the first plan
  // (paying for it activates the store). Only a context that says so (activated === false).
  if (store.activated === false) {
    return { reason: 'not_activated', message: 'Buy credits in Plan & Credits first to activate your store — try-ons and the other features start once it’s active.' }
  }
  // Paused by the store or its owner: only its plan credits are on hold
  // (store-pause-plan-credits.sql), so consume_store_credit() decides — it
  // still spends top-up credits and refuses with 'paused' when none are left.
  if (store.features[storeKey] === false) return { reason: 'feature_off', message: 'This feature is not enabled for your company.' }
  return null
}

/**
 * A shopper (every AI feature, free ones too) who is under 18, hasn't given
 * consent yet or withdrew it (lib/consent.mjs), or paused their account
 * (member-plan-controls.sql). { message, reason } or null.
 */
async function memberBlocked(user) {
  const block = await shopperBlock(user.id)
  if (block) return block
  const m = await getMembership(user.id).catch(() => null) // can't tell → let it through; try-on re-checks
  return m?.paused ? { reason: 'paused', message: 'Your account is paused — resume it on the Premium page to use Atelier again.' } : null
}

/**
 * Step 1. Sends the refusal and returns true when the caller may not use `feature`.
 * A failed store lookup lets the call through (the free features) unless
 * `storeLookupRequired` (try-on, which spends the store's credits).
 */
async function gateBlocked(req, res, feature, { storeLookupRequired = false } = {}) {
  const spec = featureSpec(feature)
  if (spec.embedKey && embedFeatureOff(req, spec.embedKey)) {
    res.status(403).json({ error: 'feature_disabled', message: 'This feature is not enabled for your account.' })
    return true
  }
  // Embed users are the partner's customers: the partner handles their consent.
  if (!membershipEnabled() || !hasBearer(req) || embedSessionOf(req)) return false
  const { user, store, storeError } = await callerOf(req)
  if (store && !spec.storeKey) return false
  if (storeError) {
    console.error(`[Atelier] company lookup failed (${feature}):`, storeError.message)
    if (!storeLookupRequired) return false
    res.status(503).json({
      fallback: true, retryable: true, message: ATELIER_BUSY_MESSAGE,
      error: { status: 503, type: 'CompanyLookupFailed', message: 'Store lookup failed.' },
    })
    return true
  }
  if (store) {
    const blocked = await storeBlocked(store, spec.storeKey)
    if (!blocked) return false
    console.info(`[Atelier] blocked ${feature} for company ${store.clientId}: ${blocked.reason}`)
    res.status(403).json({ fallback: true, error: blocked.message, message: blocked.message, reason: blocked.reason })
    return true
  }
  const blocked = user ? await memberBlocked(user) : null
  if (!blocked) return false
  console.info(`[Atelier] blocked ${feature} for member ${user.id}: ${blocked.reason}`)
  res.status(403).json({ fallback: true, error: blocked.message, message: blocked.message, reason: blocked.reason })
  return true
}

/** Steps 1–5 for the text features (JSON answers). */
async function textFeature(req, res, { feature, validate, ask, fallback }) {
  if (await gateBlocked(req, res, feature)) return
  const body = req.body || {}
  const invalid = validate?.(body)
  if (invalid) return res.status(400).json(invalid)
  // DEMO_MODE: a marked stand-in, before any credit is reserved.
  if (demoMode()) return res.json(markFallback(fallback(body, 'demo'), 'demo'))
  const payer = await admit(req, res, feature)
  if (!payer) return
  const spend = await spender.reserve({ feature, partner: payer.partner, caller: payer.caller })
  if (!spend.ok) return res.status(spend.status).json(spend.body)
  const out = await ask(body)
  if (out.ok) return res.json(out.data)
  await spend.refund()
  return res.json(markFallback(fallback(body, out.reason), out.reason))
}

// ── Style ("Style me") ──────────────────────────────────────────────────────
// "picks" are products from Atelier's own catalog (backend/data/products.json),
// so only Atelier's shoppers get them: an embed partner's customers shop the
// partner's catalog, not ours. The model sees the catalog in the prompt, and
// groundPicks keeps only real products, filled in from the catalog.
const ownShopper = (req) => !embedSessionOf(req) && !creditContextFromBody(req.body || {}).companyId

router.post('/api/style', (req, res) => {
  const catalog = ownShopper(req) ? catalogOrNull() : null
  return textFeature(req, res, {
    feature: 'style',
    ask: ({ measurements, occasion, photoBase64 }) => askJson({
      label: 'Style',
      system: styleSystemPrompt(catalog ? catalogPromptLines(catalog) : null),
      parts: [
        ...(photoBase64 ? [imagePart(photoBase64)] : []),
        {
          text: `${measurementsLine(measurements, 'Measurements') ?? 'No measurements provided.'}
Occasion: ${occasion || 'everyday'}
${photoBase64 ? 'A photo of the client is attached — read their colouring and proportions directly from it.' : 'No photo provided — work from measurements alone.'}

Please give me your stylist's read on what I should be wearing.`,
        },
      ],
      accept: (d) => {
        if (!d.archetype) return false
        const { picks, dropped } = groundPicks(d.picks, catalog)
        if (dropped.length) console.warn(`[Atelier] Style: dropped ${dropped.length} pick(s) not in the catalog: ${dropped.join(', ')}`)
        d.picks = picks
        if (Array.isArray(d.palettes)) {
          d.palettes = d.palettes.map((p) => ({ ...p, colors: cleanSwatches(p?.colors) })).filter((p) => p.name && p.colors.length)
        }
        return true
      },
    }),
    fallback: () => STYLE_FALLBACK,
  })
})

// ── Colour analysis ─────────────────────────────────────────────────────────
router.post('/api/color', (req, res) => textFeature(req, res, {
  feature: 'color',
  validate: ({ photoBase64 }) => (photoBase64 ? null : { error: 'A photo is required for colour analysis.', message: ATELIER_BUSY_MESSAGE }),
  ask: ({ photoBase64 }) => askJson({
    label: 'Colour',
    system: colorSystemPrompt(),
    parts: [imagePart(photoBase64), { text: 'Please analyse my colouring and recommend a palette.' }],
    accept: (d) => {
      if (!d.undertone) return false
      d.picks = [] // this prompt has no catalog, so any pick would be made up
      d.flatteringColors = cleanSwatches(d.flatteringColors)
      d.avoid = cleanSwatches(d.avoid)
      return d.flatteringColors.length > 0
    },
  }),
  fallback: () => COLOR_FALLBACK,
}))

// ── Size Assist ─────────────────────────────────────────────────────────────
// Two request shapes: the legacy catalog one ({ measurements, garment } with a
// size chart) and the current bring-your-own one ({ measurements,
// garmentImageBase64, garmentName, sizeChartText }).
const SIZE_FALLBACK = {
  demo: { size: 'M', confidence: 'low', explanation: DEMO_MESSAGE, caveat: 'Sample answer — live AI is off.' },
  no_key: { size: 'M', confidence: 'low', explanation: 'Size assistant unavailable — add your measurements and try again.', caveat: 'No AI key configured.' },
  other: { size: 'M', confidence: 'low', explanation: 'Could not analyse the garment image — try pasting the size chart below for a better result.', caveat: 'AI analysis unavailable right now.' },
}

router.post('/api/size', (req, res) => {
  const legacy = !!req.body?.garment && !req.body?.garmentImageBase64
  return textFeature(req, res, {
    feature: 'size',
    validate: ({ measurements, garmentImageBase64 }) => {
      if (!measurements) return { error: 'measurements is required.' }
      if (!legacy && !garmentImageBase64) return { error: 'garmentImageBase64 is required for image-based sizing.' }
      return null
    },
    ask: legacy
      ? ({ measurements, garment }) => askJson({
          label: 'Size (catalog)',
          system: sizeSystemPrompt(),
          parts: [{
            text: `Garment: ${garment.name || 'this piece'}
Fabric: ${garment.fabric || 'unknown'}
Fit: ${garment.fit || 'unknown'}
Size chart: ${JSON.stringify(garment.sizeChart || [])}
${measurementsLine(measurements, 'Client')}`,
          }],
          accept: (d) => !!d.size,
        })
      : ({ measurements, garmentImageBase64, garmentName, sizeChartText }) => askJson({
          label: 'Size (image)',
          system: sizeImageSystemPrompt(),
          parts: [
            imagePart(garmentImageBase64),
            {
              text: `Garment name: ${garmentName || 'unknown'}${sizeChartText ? `\nRetailer size chart (pasted by user):\n${sizeChartText}` : '\nNo size chart provided — infer from the garment image.'}

${measurementsLine(measurements)}`,
            },
          ],
          accept: (d) => !!d.size,
        }),
    // The catalog path falls back to the size-chart heuristic, the image path to a canned answer.
    fallback: ({ measurements, garment }, reason) => (legacy
      ? recommendSize(measurements, garment.sizeChart || [])
      : SIZE_FALLBACK[reason === 'no_key' || reason === 'demo' ? reason : 'other']),
  })
})

// ── "Should I buy it?" ──────────────────────────────────────────────────────
router.post('/api/verdict', (req, res) => textFeature(req, res, {
  feature: 'verdict',
  validate: ({ garmentImageBase64 }) => (garmentImageBase64 ? null : { error: 'garmentImageBase64 is required.' }),
  ask: ({ garmentImageBase64, userPhotoBase64, measurements, palette, garmentName, garmentBrand, garmentDescription }) => {
    const context = []
    if (garmentName) context.push(`Garment: ${garmentName}`)
    if (garmentBrand) context.push(`Brand: ${garmentBrand}`)
    if (garmentDescription) context.push(`Description: ${garmentDescription}`)
    if (measurements) context.push(measurementsLine(measurements))
    if (palette) context.push(`Client colour profile: ${palette.season}, ${palette.undertone} undertone. Flattering colours: ${palette.flatteringColors?.map((c) => c.name).join(', ')}.`)
    if (userPhotoBase64) context.push('A photo of the client is provided as the second image — read their colouring and proportions directly from it.')
    if (context.length === 0) context.push('No client profile provided — judge purely by the garment itself.')
    return askJson({
      label: 'Verdict',
      system: verdictSystemPrompt(),
      parts: [
        imagePart(garmentImageBase64),
        ...(userPhotoBase64 ? [imagePart(userPhotoBase64)] : []),
        { text: context.join('\n') },
      ],
      accept: (d) => !!d.call,
    })
  },
  fallback: (_body, reason) => (reason === 'demo'
    ? { call: 'Maybe', verdict: DEMO_MESSAGE, whyItWorks: '—', theCatch: '—', wearItWith: '—' }
    : reason === 'no_key'
    ? { call: 'Maybe', verdict: 'Style assistant is unavailable right now.', whyItWorks: 'Unable to analyse — no AI key configured.', theCatch: '—', wearItWith: '—' }
    : { call: 'Maybe', verdict: 'The assistant is busy — try again in a moment.', whyItWorks: '—', theCatch: '—', wearItWith: '—' }),
}))

// ── In / outside the shopper's palette (on each try-on) ─────────────────────
// Free (no credit). Body: { garmentImageBase64, flatteringColors: [{ name, hex }],
// avoid?: [{ name, hex }] }, the shopper's colour analysis. Answers { inPalette,
// garmentColor: { name, hex }, closest: { name, hex } | null, note }; a stand-in
// is marked fallback: true and the app shows no tag for it.
const swatchLine = (list) => cleanSwatches(list).slice(0, 24).map((c) => `${String(c.name).slice(0, 40)} (${c.hex})`).join(', ')
router.post('/api/palette', (req, res) => textFeature(req, res, {
  feature: 'palette',
  validate: ({ garmentImageBase64, flatteringColors }) => (!garmentImageBase64
    ? { error: 'garmentImageBase64 is required.' }
    : !cleanSwatches(flatteringColors).length ? { error: 'flatteringColors is required: run a colour analysis first.' } : null),
  ask: ({ garmentImageBase64, flatteringColors, avoid }) => askJson({
    label: 'Palette',
    system: paletteSystemPrompt(),
    parts: [
      imagePart(garmentImageBase64),
      { text: `Colours to choose: ${swatchLine(flatteringColors)}.\nColours to avoid: ${swatchLine(avoid) || 'none given'}.` },
    ],
    accept: (d) => {
      if (typeof d.inPalette !== 'boolean') return false
      const hex = normalizeHex(d.garmentColor?.hex)
      d.garmentColor = hex ? { name: String(d.garmentColor?.name || 'Garment colour').slice(0, 60), hex } : null
      const closestHex = normalizeHex(d.closest?.hex)
      d.closest = closestHex && d.closest?.name ? { name: String(d.closest.name).slice(0, 60), hex: closestHex } : null
      d.note = typeof d.note === 'string' ? d.note.slice(0, 200) : ''
      return true
    },
  }),
  fallback: () => ({ inPalette: false, garmentColor: null, closest: null, note: '' }),
}))

// ── Garment safety screen ───────────────────────────────────────────────────
// A keyword screen, then a vision check. Fails open: an unclear or failed check
// never blocks a garment.
router.post('/api/safety/check', async (req, res) => {
  const { imageBase64, name = '', description = '' } = req.body || {}
  if (restrictedGarmentName(name, description)) {
    return res.json({ safe: false, reason: RESTRICTED_GARMENT_MESSAGE })
  }
  if (!imageBase64) return res.json({ safe: true })
  // The vision check is a Gemini call: same caller rules and limits as the other features.
  if (demoMode()) return res.json(markFallback({ safe: true }, 'demo'))
  if (!(await admit(req, res, 'safety'))) return
  const out = await askJson({
    label: 'Safety check',
    parts: [
      imagePart(imageBase64),
      { text: 'Classify this garment image. Reply with JSON only: {"safe": true} if it is regular clothing (outerwear, tops, bottoms, dresses, shoes, accessories, activewear). Reply with {"safe": false, "reason": "<one sentence>"} if it is lingerie, underwear, swimwear, bikini, or explicitly revealing/sheer garments. When uncertain, reply {"safe": true}.' },
    ],
    accept: (d) => typeof d.safe === 'boolean',
  })
  return res.json(out.ok ? out.data : markFallback({ safe: true }, out.reason))
})

// ── Garment from a product link ─────────────────────────────────────────────
router.post('/api/garment/from-url', async (req, res) => {
  const { url } = req.body || {}
  if (!url || typeof url !== 'string' || url.length > 2048) return res.status(400).json({ error: 'url is required.' })
  // The server fetches the page for the caller: signed-in callers only, and limited.
  const payer = await payerOf(req, res)
  if (!payer || refuseAnonymous(res, payer)) return
  if (rateLimited(req, res, 'garment_from_url', GARMENT_LINK_PER_CALLER, payer)) return
  const { status, body } = await garmentFromUrl(url)
  return res.status(status).json(body)
})

// ── Virtual try-on ──────────────────────────────────────────────────────────
// Same steps as the text features, plus: a debug stub, pre-generated demo images,
// and a fetch of the garment when only its URL was sent.
const tryOnFailed = (status, type, message, { retryable = true, text = ATELIER_BUSY_MESSAGE } = {}) => ({
  status,
  body: { fallback: true, retryable, message: text, error: { status, type, message } },
})

router.post('/api/tryon', async (req, res) => {
  const body = req.body || {}
  const { userPhotoBase64, garmentImageBase64, garmentImageUrl, garmentColor, garmentColorHex, garmentName, productId, forceLive, requestId } = body

  if (embedFeatureOff(req, featureSpec('tryon').embedKey)) {
    return res.status(403).json({ error: 'feature_disabled', message: 'This feature is not enabled for your account.' })
  }

  // DEBUG_TRYON: skip the paid image API entirely and return an instant stub
  // (labelled DEBUG in the app). No Gemini call, no credit, no membership gate.
  if ((process.env.DEBUG_TRYON ?? 'false') === 'true') {
    console.log('[Atelier] /api/tryon: DEBUG STUB returned — no Gemini image call, no credit consumed')
    return res.json({
      image: garmentImageBase64 || garmentImageUrl || userPhotoBase64 || null,
      debug: true, demo: false, credits: null, membership: null,
      message: 'Debug stub — no try-on image was generated.',
    })
  }

  // Embed partners (a verified embed session) pay from their own pool, so their
  // users skip the member and store gates. Everyone else: a bad token is refused
  // rather than treated as anonymous, and a store login honours its status,
  // feature toggle and iPad block.
  const payer = await payerOf(req, res)
  if (!payer) return
  const { caller } = payer
  if (!payer.partner) {
    if (await gateBlocked(req, res, 'tryon', { storeLookupRequired: true })) return
    if (caller.device?.status === 'blocked') {
      const msg = 'This device has been blocked — contact your Atelier admin.'
      return res.status(403).json({ fallback: true, error: msg, message: msg })
    }
  }

  // DEMO_MODE: never call Gemini. Catalog products with a pre-generated image
  // get it (free); anything else gets a marked stand-in, no credit spent.
  if (demoMode()) {
    if (productId && !forceLive && !garmentImageUrl && fs.existsSync(path.join(TRYON_DIR, `${productId}.png`))) {
      return res.json({ image: `/tryon/${productId}.png`, demo: true, credits: null })
    }
    console.info('[Atelier] /api/tryon: DEMO_MODE — no Gemini image call, no credit consumed')
    return res.json({
      fallback: true, retryable: false, fallbackReason: 'demo',
      message: 'Live try-on is switched off while Atelier is in preview. No credit was used.',
      error: { status: null, type: 'DemoMode', message: 'DEMO_MODE is on: no Gemini call.' },
    })
  }

  // A live generation (and any fetch of the garment link) needs a caller who
  // pays, within the call limits.
  if (refuseAnonymous(res, payer)) return
  // The same try-on sent again (the app lost the first answer): its answer, never a second charge.
  const earlier = heldTryOn(payer.key, requestId)
  if (earlier) {
    const { status, body: out } = earlier.done ? earlier : await earlier.promise
    console.info('[Atelier] /api/tryon: repeated requestId, answered from the held try-on')
    res.locals.replayed = true
    return res.status(status).json(out)
  }
  if (rateLimited(req, res, 'tryon', featureSpec('tryon').perCaller, payer)) return
  // From here on every answer is held under the app's requestId, so a dropped
  // connection loses nothing (lib/tryonResults.mjs, GET /api/tryon/result/:id).
  // Nothing async runs between the check above and this line.
  const finish = startHeldTryOn(payer.key, requestId)
  const reply = (status, out) => { finish(status, out); return res.status(status).json(out) }
  const send = ({ status, body: out }) => reply(status, out)
  try {
    return await liveTryOn(body, payer, reply, send)
  } catch (err) {
    // Whatever went wrong, the held try-on gets an answer (a repeat would otherwise wait on it).
    console.error('[Atelier] /api/tryon failed unexpectedly:', err?.message || err)
    if (!res.headersSent) return send(tryOnFailed(500, 'TryOnFailed', 'Try-on failed.'))
  }
})

// A try-on's answer again, for an app whose connection dropped while it ran
// (lib/tryonResults.mjs). Only the caller who started it can read it: 202
// while it still runs, then the answer the POST gave (image or stand-in).
router.get('/api/tryon/result/:requestId', async (req, res) => {
  const { requestId } = req.params
  if (!validRequestId(requestId)) return res.status(400).json(tryOnFailed(400, 'InvalidRequestId', 'requestId is not valid.', { retryable: false }).body)
  const payer = await payerOf(req, res)
  if (!payer) return
  const held = heldTryOn(payer.key, requestId)
  if (!held) {
    return res.status(404).json(tryOnFailed(404, 'UnknownTryOn', 'No try-on with this requestId for this caller.', {
      retryable: false, text: 'That try-on could not be found — please try again.',
    }).body)
  }
  if (!held.done) return res.status(202).json({ pending: true })
  return res.status(held.status).json(held.body)
})

/** The live try-on after it is held: validate, reserve a credit, generate, answer. */
async function liveTryOn(body, payer, reply, send) {
  const { userPhotoBase64, garmentImageBase64, garmentImageUrl, garmentColor, garmentColorHex, garmentName, productId } = body
  const { caller } = payer
  // Validate before charging.
  if (!userPhotoBase64) {
    console.info('[Atelier] /api/tryon called without a user photo — refusing to generate.')
    return send(tryOnFailed(400, 'MissingUserPhoto', 'userPhotoBase64 was not provided.', {
      retryable: false, text: 'Add a photo to your profile so I can fit this to you.',
    }))
  }
  const ai = imageClient()
  if (!ai) {
    console.info('[Atelier] GEMINI_API_KEY not set — try-on cannot run live.')
    return reply(200, {
      fallback: true, retryable: false, message: ATELIER_BUSY_MESSAGE,
      error: { status: null, type: 'MissingApiKey', message: 'GEMINI_API_KEY is not set.' },
    })
  }
  if (!garmentImageBase64 && !garmentImageUrl) {
    return send(tryOnFailed(400, 'MissingGarmentImage', 'garmentImageBase64 or garmentImageUrl was not provided.', { retryable: false }))
  }
  // The app asks /api/safety/check first; the route enforces it too, for every caller.
  if (restrictedGarmentName(garmentName)) {
    return send(tryOnFailed(400, 'RestrictedGarment', 'The garment is not supported for try-on.', {
      retryable: false, text: RESTRICTED_GARMENT_MESSAGE,
    }))
  }
  let resolvedGarmentBase64 = garmentImageBase64
  if (!resolvedGarmentBase64) {
    try {
      resolvedGarmentBase64 = await fetchGarmentAsDataUrl(garmentImageUrl)
    } catch (err) {
      return send(tryOnFailed(502, 'GarmentFetchFailed', err instanceof Error ? err.message : 'Failed to fetch garment image'))
    }
  }

  const userPhoto = describeDataUrl(userPhotoBase64)
  const garmentImage = describeDataUrl(resolvedGarmentBase64)
  console.log(`[Atelier] /api/tryon: user photo (${userPhoto.mimeType}, ${userPhoto.bytes} bytes), garment (${garmentImage.mimeType}, ${garmentImage.bytes} bytes), product=${productId || 'n/a'}`)

  const spend = await spender.reserve({ feature: 'tryon', partner: payer.partner, caller })
  if (!spend.ok) return reply(spend.status, spend.body)

  try {
    const { image, model } = await runTryOnGeneration(ai, IMAGE_MODEL, {
      userPhotoBase64, resolvedGarmentBase64, garmentName, garmentColor, garmentColorHex,
    })
    console.log(`[Atelier] /api/tryon: success with ${model}`)
    // model: which Gemini image model produced it (shown in the app's console).
    return reply(200, { image, model, demo: false, ...spend.balances() })
  } catch (err) {
    await spend.refund()
    const errorInfo = describeGeminiError(err)
    const friendly = tryOnUserMessage(err)
    console.error('[Atelier] Try-on generation failed:', errorInfo, err?.modelText ? `model: ${err.modelText}` : '')
    if (/billing|quota|permission|PERMISSION_DENIED|RESOURCE_EXHAUSTED/i.test(String(errorInfo.message))) {
      console.error('[Atelier] Hint: ensure billing is enabled on your Google AI Studio / Cloud project for image-generation models.')
    }
    // A specific reason (e.g. the photo was refused) won't change on retry; "busy" will.
    // Gemini's own error text stays in the server log; production answers carry only its status and type.
    const shown = process.env.NODE_ENV === 'production' ? { ...errorInfo, message: 'Generation failed.' } : errorInfo
    return reply(200, { fallback: true, retryable: !friendly, message: friendly ?? ATELIER_BUSY_MESSAGE, error: shown })
  }
}
