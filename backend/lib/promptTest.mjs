import crypto from 'crypto'
import { demoMode, imageClient, textClient, IMAGE_MODEL } from './ai.mjs'
import { metered } from './aiCost.mjs'
import { catalogOrNull } from './catalog.mjs'
import { askStyle, askSizeCatalog, askSizePhoto } from './featureAsks.mjs'
import { runTryOnGeneration, tryOnUserMessage } from './tryon.mjs'
import { restrictedGarmentName, RESTRICTED_GARMENT_MESSAGE } from './garmentSafety.mjs'
import { decodeDataUri } from './objectStore.mjs'
import { isMissingSchema } from './db.mjs'
import { PROMPT_FEATURES, cleanWording, WORDING_MIN, WORDING_MAX } from './promptWording.mjs'

// =============================================================================
// The admin portal's prompt test (POST /api/admin/prompt-test, routes/admin.mjs):
// one feature, run with wording A and (optionally) wording B on the same test
// photos, side by side. It runs the live feature's own request (lib/featureAsks.mjs,
// lib/tryon.mjs) with only the wording swapped, and:
//   - charges no credit to anyone (lib/spend.mjs is never called), touches no
//     store, shopper or embed partner, and saves no try-on or usage_events row;
//   - is logged in prompt_activity (kind 'test') with its estimated Gemini cost
//     (lib/aiCost.mjs), which is also what the daily limit counts;
//   - keeps the test photos and try-on results in private storage under
//     prompt-tests/, deleted after prompt_test_photo_days (the daily job).
// Test photos must be the team's own or someone who agreed: never a customer's.
// =============================================================================

export const DEFAULT_DAILY_LIMIT = 20
export const DEFAULT_PHOTO_DAYS = 30
export const PHOTO_BUCKET = 'try-on-results'
export const PHOTO_FOLDER = 'prompt-tests'
const PHOTO_MAX_BYTES = 10 * 1024 * 1024
const DAY_MS = 86_400_000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IST_OFFSET_MS = 330 * 60_000

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const photo = (v) => (typeof v === 'string' && decodeDataUri(v, { maxBytes: PHOTO_MAX_BYTES }) ? v : null)

/** Measurements as the app sends them: only known keys, numbers or short strings. */
function cleanMeasurements(m) {
  if (!m || typeof m !== 'object') return null
  const out = {}
  for (const k of ['heightCm', 'weightKg', 'chestIn', 'waistIn', 'hipIn']) {
    const n = Number(m[k])
    if (Number.isFinite(n) && n > 0 && n < 1000) out[k] = n
  }
  const usual = text(m.usualSize, 40)
  const fit = text(m.fitPreference, 40)
  if (usual) out.usualSize = usual
  if (fit) out.fitPreference = fit
  return out
}

/** The feature's inputs, cleaned: { value } or { error }. */
function parseInputs(feature, raw = {}) {
  const i = raw && typeof raw === 'object' ? raw : {}
  const measurements = cleanMeasurements(i.measurements)
  if (feature === 'style') {
    if (i.photoBase64 && !photo(i.photoBase64)) return { error: 'inputs.photoBase64 must be a data:image/…;base64 photo of at most 10 MB' }
    return { value: { photoBase64: photo(i.photoBase64), measurements, occasion: text(i.occasion, 80) } }
  }
  if (feature === 'size_catalog') {
    const g = i.garment && typeof i.garment === 'object' ? i.garment : null
    if (!measurements) return { error: 'inputs.measurements is required' }
    if (!g || !text(g.name, 120)) return { error: 'inputs.garment { name, fabric?, fit?, sizeChart? } is required' }
    const chart = Array.isArray(g.sizeChart) ? g.sizeChart.slice(0, 20) : []
    if (JSON.stringify(chart).length > 8000) return { error: 'inputs.garment.sizeChart is too long' }
    return { value: { measurements, garment: { name: text(g.name, 120), fabric: text(g.fabric, 120), fit: text(g.fit, 60), sizeChart: chart } } }
  }
  if (feature === 'size_photo') {
    if (!measurements) return { error: 'inputs.measurements is required' }
    if (!photo(i.garmentImageBase64)) return { error: 'inputs.garmentImageBase64 (a data:image/…;base64 photo of at most 10 MB) is required' }
    return { value: { measurements, garmentImageBase64: i.garmentImageBase64, garmentName: text(i.garmentName, 120), sizeChartText: text(i.sizeChartText, 4000) } }
  }
  // tryon
  if (!photo(i.userPhotoBase64)) return { error: 'inputs.userPhotoBase64 (a data:image/…;base64 photo of at most 10 MB) is required' }
  if (!photo(i.garmentImageBase64)) return { error: 'inputs.garmentImageBase64 (a data:image/…;base64 photo of at most 10 MB) is required' }
  const garmentName = text(i.garmentName, 120)
  if (restrictedGarmentName(garmentName)) return { error: RESTRICTED_GARMENT_MESSAGE }
  const hex = typeof i.garmentColorHex === 'string' && /^#[0-9a-f]{6}$/i.test(i.garmentColorHex) ? i.garmentColorHex.toUpperCase() : null
  return { value: { userPhotoBase64: i.userPhotoBase64, garmentImageBase64: i.garmentImageBase64, garmentName, garmentColor: text(i.garmentColor, 60), garmentColorHex: hex } }
}

function parseVariant(v, name) {
  if (!v || typeof v !== 'object') return { error: `${name} { wording, versionId? } is required` }
  const wording = cleanWording(v.wording)
  if (!wording) return { error: `${name}.wording must be ${WORDING_MIN}–${WORDING_MAX} characters` }
  if (v.versionId != null && !(typeof v.versionId === 'string' && UUID.test(v.versionId))) return { error: `${name}.versionId must be a prompt_versions id` }
  return { value: { wording, versionId: v.versionId ?? null } }
}

/**
 * The request body, checked: { value: { feature, a, b, inputs, by } } or { error }.
 * b is optional (a single wording); `by` is who ran it (prompt_activity.by_email).
 */
export function parsePromptTest(body = {}) {
  const b = body && typeof body === 'object' ? body : {}
  if (!PROMPT_FEATURES.includes(b.feature)) return { error: `feature must be one of ${PROMPT_FEATURES.join(', ')}` }
  const by = text(b.by, 200)
  if (!by) return { error: 'by (who runs the test, e.g. their email) is required' }
  const a = parseVariant(b.a, 'a')
  if (a.error) return a
  const second = b.b == null ? { value: null } : parseVariant(b.b, 'b')
  if (second.error) return second
  const inputs = parseInputs(b.feature, b.inputs)
  if (inputs.error) return inputs
  return { value: { feature: b.feature, a: a.value, b: second.value, inputs: inputs.value, by } }
}

/** Start of today in India (the team's day), as an ISO time. */
export function startOfIndianDay(now = Date.now()) {
  return new Date(Math.floor((now + IST_OFFSET_MS) / DAY_MS) * DAY_MS - IST_OFFSET_MS).toISOString()
}

const settingInt = (v, fallback) => {
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 ? n : fallback
}

/** prompt_test_daily_limit / prompt_test_photo_days from app_settings, or the defaults. */
export async function promptTestSettings(db) {
  try {
    const { data, error } = await db.from('app_settings').select('key, value').in('key', ['prompt_test_daily_limit', 'prompt_test_photo_days'])
    if (error) throw error
    const by = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]))
    return { dailyLimit: settingInt(by.prompt_test_daily_limit, DEFAULT_DAILY_LIMIT), photoDays: Math.max(1, settingInt(by.prompt_test_photo_days, DEFAULT_PHOTO_DAYS)) }
  } catch {
    return { dailyLimit: DEFAULT_DAILY_LIMIT, photoDays: DEFAULT_PHOTO_DAYS }
  }
}

/** Tests run today: { used } or { missingSchema } / { error }. */
async function testsToday(db, now) {
  const { count, error } = await db.from('prompt_activity').select('id', { count: 'exact', head: true })
    .eq('kind', 'test').gte('at', startOfIndianDay(now))
  if (error) return isMissingSchema(error) ? { missingSchema: true } : { error: error.message }
  return { used: count ?? 0 }
}

/** A version id must be one of this feature's saved versions. */
async function versionOk(db, feature, id) {
  if (!id) return true
  const { data, error } = await db.from('prompt_versions').select('id, feature').eq('id', id).maybeSingle()
  return !error && data?.feature === feature
}

/** Run one wording: { ok, result | error, costUsd, calls, ms, model? }. */
async function runVariant(feature, inputs, wording, clients) {
  const started = Date.now()
  const { result, error, cost } = await metered(async () => {
    if (feature === 'style') return askStyle(inputs, { catalog: catalogOrNull(), wording, client: clients.text })
    if (feature === 'size_catalog') return askSizeCatalog(inputs, { wording, client: clients.text })
    if (feature === 'size_photo') return askSizePhoto(inputs, { wording, client: clients.text })
    return runTryOnGeneration(clients.image, clients.imageModel, {
      userPhotoBase64: inputs.userPhotoBase64, resolvedGarmentBase64: inputs.garmentImageBase64,
      garmentName: inputs.garmentName, garmentColor: inputs.garmentColor, garmentColorHex: inputs.garmentColorHex,
      instruction: wording,
    })
  })
  const base = { costUsd: cost.usd, calls: cost.calls, tokens: cost.tokens, ms: Date.now() - started }
  if (error) return { ...base, ok: false, error: tryOnUserMessage(error) ?? String(error?.message || error).slice(0, 300) }
  if (feature === 'tryon') return { ...base, ok: true, result: { image: result.image }, model: result.model }
  if (!result.ok) return { ...base, ok: false, error: result.reason === 'rate_limit' ? 'Gemini rate limit: try again in a minute' : 'the answer could not be read (not the JSON the app needs)' }
  return { ...base, ok: true, result: result.data }
}

const extOf = (dataUri) => ({ 'image/png': 'png', 'image/webp': 'webp' }[decodeDataUri(dataUri, { maxBytes: 40 * 1024 * 1024 })?.contentType] ?? 'jpg')

/** Keep the test photos and try-on results; returns { role: path } of the ones stored. */
async function keepPhotos(db, testId, at, files) {
  const stamp = new Date(at).toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const kept = {}
  for (const [role, dataUri] of Object.entries(files)) {
    if (!dataUri) continue
    const file = decodeDataUri(dataUri, { maxBytes: 40 * 1024 * 1024 })
    if (!file) continue
    const path = `${PHOTO_FOLDER}/${stamp}-${testId}-${role}.${extOf(dataUri)}`
    const { error } = await db.storage.from(PHOTO_BUCKET).upload(path, file.bytes, { contentType: file.contentType })
    if (error) console.warn(`[Atelier] prompt test ${testId}: ${role} photo not kept:`, error.message)
    else kept[role] = path
  }
  return kept
}

// One test at a time (the API runs as one process), so the daily count can't be raced.
let running = false

/**
 * Run a checked prompt test (parsePromptTest's value). Returns { status, body }.
 * `deps` is for tests: { text, image, imageModel, now }.
 */
export async function runPromptTest(db, test, deps = {}) {
  if (!db) return { status: 503, body: { error: 'no database' } }
  if (demoMode()) return { status: 503, body: { error: 'live AI is off (DEMO_MODE): prompt tests need it on' } }
  const clients = {
    text: deps.text !== undefined ? deps.text : textClient(),
    image: deps.image !== undefined ? deps.image : imageClient(),
    imageModel: deps.imageModel ?? IMAGE_MODEL,
  }
  if (!(test.feature === 'tryon' ? clients.image : clients.text)) return { status: 503, body: { error: 'no Gemini key on the server' } }
  if (running) return { status: 409, body: { error: 'another prompt test is still running: wait for it to finish' } }
  running = true
  try {
    const now = deps.now ?? Date.now()
    const settings = await promptTestSettings(db)
    const today = await testsToday(db, now)
    if (today.missingSchema) return { status: 503, body: { error: 'prompt tests are not set up (run database/migrations/prompts-admin.sql)' } }
    if (today.error) return { status: 500, body: { error: today.error } }
    if (today.used >= settings.dailyLimit) {
      return { status: 429, body: { error: `the daily limit of ${settings.dailyLimit} prompt tests is used up: try again tomorrow (India time)`, usedToday: today.used, dailyLimit: settings.dailyLimit } }
    }
    for (const [name, v] of [['a', test.a], ['b', test.b]]) {
      if (v && !(await versionOk(db, test.feature, v.versionId))) return { status: 400, body: { error: `${name}.versionId is not a saved ${test.feature} version` } }
    }

    const testId = crypto.randomUUID()
    const [a, b] = await Promise.all([
      runVariant(test.feature, test.inputs, test.a.wording, clients),
      test.b ? runVariant(test.feature, test.inputs, test.b.wording, clients) : null,
    ])
    const costUsd = Math.round(((a.costUsd || 0) + (b?.costUsd || 0)) * 1e6) / 1e6

    const photos = await keepPhotos(db, testId, now, {
      user: test.inputs.userPhotoBase64 ?? test.inputs.photoBase64,
      garment: test.inputs.garmentImageBase64,
      resultA: a.ok ? a.result?.image : null,
      resultB: b?.ok ? b.result?.image : null,
    })
    // The log row: everything but image data (those are the private storage paths in `photos`).
    const summary = (v, wording, versionId) => v && {
      ok: v.ok, versionId, wording, costUsd: v.costUsd, calls: v.calls, tokens: v.tokens, ms: v.ms,
      ...(v.ok ? (test.feature === 'tryon' ? { model: v.model } : { result: v.result }) : { error: v.error }),
    }
    const inputsLogged = Object.fromEntries(Object.entries(test.inputs).filter(([k]) => !/Base64$/.test(k)))
    const { error: logError } = await db.from('prompt_activity').insert({
      id: testId, kind: 'test', feature: test.feature,
      version_id: test.a.versionId, version_b_id: test.b?.versionId ?? null,
      by_email: test.by, status: a.ok && (!b || b.ok) ? 'ok' : 'failed',
      cost_usd: costUsd, credits: 0,
      details: {
        a: summary(a, test.a.wording, test.a.versionId), b: summary(b, test.b?.wording, test.b?.versionId),
        inputs: inputsLogged, photos, photosDeleteAfter: new Date(now + settings.photoDays * DAY_MS).toISOString(),
      },
    })
    if (logError) console.error(`[Atelier] prompt test ${testId} ran but was not logged:`, logError.message)

    const shown = (v) => v && { ok: v.ok, ...(v.ok ? { result: v.result } : { error: v.error }), ...(v.model ? { model: v.model } : {}), costUsd: v.costUsd, calls: v.calls, ms: v.ms }
    return {
      status: 200,
      body: {
        testId, feature: test.feature, a: shown(a), b: shown(b),
        costUsd, costEstimated: true, creditsCharged: 0,
        usedToday: today.used + (logError ? 0 : 1), dailyLimit: settings.dailyLimit,
        logged: !logError, photosKept: Object.keys(photos), photoDays: settings.photoDays,
      },
    }
  } finally {
    running = false
  }
}

/**
 * One logged test again (GET /api/admin/prompt-tests/:id): the prompt_activity
 * row, with links to its photos that work for an hour, while they are kept.
 */
export async function getPromptTest(db, id) {
  if (!UUID.test(String(id))) return { status: 404, body: { error: 'no such prompt test' } }
  const { data, error } = await db.from('prompt_activity')
    .select('id, at, kind, feature, version_id, version_b_id, by_email, status, cost_usd, credits, details')
    .eq('id', id).eq('kind', 'test').maybeSingle()
  if (error) return isMissingSchema(error) ? { status: 503, body: { error: 'prompt tests are not set up (run database/migrations/prompts-admin.sql)' } } : { status: 500, body: { error: error.message } }
  if (!data) return { status: 404, body: { error: 'no such prompt test' } }
  const photos = data.details?.photos ?? {}
  const expired = data.details?.photosDeleteAfter && Date.parse(data.details.photosDeleteAfter) < Date.now()
  const links = {}
  if (!expired) {
    for (const [role, path] of Object.entries(photos)) {
      const { data: link } = await db.storage.from(PHOTO_BUCKET).createSignedUrl(path, 3600)
      if (link?.signedUrl) links[role] = link.signedUrl
    }
  }
  return { status: 200, body: { test: data, photoLinks: links, photosDeleted: !!expired } }
}

/** The daily job: delete kept test photos older than prompt_test_photo_days. Returns how many. */
export async function purgePromptTestPhotos(db, { now = Date.now() } = {}) {
  const { photoDays } = await promptTestSettings(db)
  const cutoff = now - photoDays * DAY_MS
  const bucket = db.storage.from(PHOTO_BUCKET)
  let deleted = 0
  // Names start with the time, so the oldest are listed first; a run deletes up to 10,000.
  for (let round = 0; round < 10; round++) {
    const { data, error } = await bucket.list(PHOTO_FOLDER, { limit: 1000 })
    if (error) {
      if (error.statusCode === 503) return 'storage not set up'
      throw new Error(error.message)
    }
    const old = (data ?? []).filter((f) => f.updated_at && Date.parse(f.updated_at) < cutoff).map((f) => `${PHOTO_FOLDER}/${f.name}`)
    if (!old.length) break
    const { error: removeError } = await bucket.remove(old)
    if (removeError) throw new Error(removeError.message)
    deleted += old.length
    if (old.length < (data ?? []).length) break
  }
  return deleted
}

export const _test = { reset: () => { running = false } }
