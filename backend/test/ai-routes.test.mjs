import { startApp, post } from './helpers.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

// With no Gemini key every AI feature answers with a MARKED fallback, so the app
// can tell it apart from a real answer without matching its text.
let app
before(async () => { app = await startApp() })
after(async () => { await app.close() })

const IMG = 'data:image/jpeg;base64,AAAA'
const MEASUREMENTS = { heightCm: 170, weightKg: 65, chestIn: 36, waistIn: 30, hipIn: 38, fitPreference: 'true-to-size' }

function assertFallback(body, reason = 'no_key') {
  assert.equal(body.fallback, true)
  assert.equal(body.fallbackReason, reason)
  assert.equal(body.retryable, reason !== 'no_key')
}

test('style: marked fallback, canned report kept for older app builds', async () => {
  const r = await post(app.url, '/api/style', { photoBase64: IMG })
  assert.equal(r.status, 200)
  assertFallback(r.body)
  assert.ok(r.body.archetype)
})

test('color: photo required (400, before any charge)', async () => {
  assert.equal((await post(app.url, '/api/color', {})).status, 400)
  const r = await post(app.url, '/api/color', { photoBase64: IMG })
  assertFallback(r.body)
  assert.ok(r.body.undertone)
})

test('size: validation, then a marked fallback', async () => {
  assert.equal((await post(app.url, '/api/size', {})).status, 400)
  assert.equal((await post(app.url, '/api/size', { measurements: MEASUREMENTS })).status, 400)
  const r = await post(app.url, '/api/size', { measurements: MEASUREMENTS, garmentImageBase64: IMG })
  assertFallback(r.body)
  assert.equal(r.body.caveat, 'No AI key configured.')
})

test('size (legacy catalog shape): heuristic answer, marked as a fallback', async () => {
  const garment = { name: 'Shirt', sizeChart: [{ size: 'M', chestIn: [36, 38], waistIn: [30, 32] }] }
  const r = await post(app.url, '/api/size', { measurements: MEASUREMENTS, garment })
  assert.equal(r.status, 200)
  assertFallback(r.body)
  assert.ok(r.body.size)
})

test('verdict: validation, then a marked fallback', async () => {
  assert.equal((await post(app.url, '/api/verdict', {})).status, 400)
  const r = await post(app.url, '/api/verdict', { garmentImageBase64: IMG })
  assertFallback(r.body)
  assert.equal(r.body.call, 'Maybe')
})

test('safety: keyword screen blocks; otherwise fails open', async () => {
  assert.equal((await post(app.url, '/api/safety/check', { name: 'Red bikini' })).body.safe, false)
  assert.equal((await post(app.url, '/api/safety/check', { name: 'Wool coat' })).body.safe, true)
  const r = await post(app.url, '/api/safety/check', { name: 'Wool coat', imageBase64: IMG })
  assert.equal(r.body.safe, true)
  assert.equal(r.body.fallback, true)
})

test('try-on: validation runs before any charge, and a missing key is not retryable', async () => {
  const noPhoto = await post(app.url, '/api/tryon', { garmentImageBase64: IMG })
  assert.equal(noPhoto.status, 400)
  assert.equal(noPhoto.body.error.type, 'MissingUserPhoto')
  assert.equal(noPhoto.body.retryable, false)

  const noKey = await post(app.url, '/api/tryon', { userPhotoBase64: IMG, garmentImageBase64: IMG })
  assert.equal(noKey.status, 200)
  assert.equal(noKey.body.fallback, true)
  assert.equal(noKey.body.retryable, false)
  assert.equal(noKey.body.error.type, 'MissingApiKey')
})

test('try-on: a restricted garment is refused before any charge, for every caller', async () => {
  const saved = process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY = 'restricted-test-key' // never reached: the refusal comes first
  try {
    const r = await post(app.url, '/api/tryon', { userPhotoBase64: IMG, garmentImageBase64: IMG, garmentName: 'Red bikini set' })
    assert.equal(r.status, 400)
    assert.equal(r.body.fallback, true)
    assert.equal(r.body.retryable, false)
    assert.equal(r.body.error.type, 'RestrictedGarment')
    assert.equal((await post(app.url, '/api/safety/check', { name: 'Zebra print dress' })).body.safe, true)
  } finally {
    if (saved === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = saved
  }
})

test('DEMO_MODE: no Gemini call and no credit for any feature; stand-ins are not retryable', async () => {
  // A key is set, so only DEMO_MODE stands between these calls and Gemini.
  const saved = { demo: process.env.DEMO_MODE, key: process.env.GEMINI_API_KEY, text: process.env.GEMINI_TEXT_API_KEY }
  process.env.DEMO_MODE = 'true'
  process.env.GEMINI_API_KEY = 'demo-test-key'
  process.env.GEMINI_TEXT_API_KEY = 'demo-test-key'
  try {
    const demo = (body) => { assert.equal(body.fallback, true); assert.equal(body.fallbackReason, 'demo'); assert.equal(body.retryable, false) }
    demo((await post(app.url, '/api/style', { photoBase64: IMG })).body)
    demo((await post(app.url, '/api/color', { photoBase64: IMG })).body)
    demo((await post(app.url, '/api/size', { measurements: MEASUREMENTS, garmentImageBase64: IMG })).body)
    demo((await post(app.url, '/api/verdict', { garmentImageBase64: IMG })).body)
    const safety = (await post(app.url, '/api/safety/check', { imageBase64: IMG })).body
    assert.equal(safety.safe, true) // fails open
    demo(safety)
    // An uploaded garment would need a live generation: a stand-in instead.
    const tryon = await post(app.url, '/api/tryon', { userPhotoBase64: IMG, garmentImageBase64: IMG })
    assert.equal(tryon.status, 200)
    demo(tryon.body)
    assert.equal(tryon.body.error.type, 'DemoMode')
    // Validation still runs first.
    assert.equal((await post(app.url, '/api/color', {})).status, 400)
  } finally {
    process.env.DEMO_MODE = saved.demo
    process.env.GEMINI_API_KEY = saved.key
    process.env.GEMINI_TEXT_API_KEY = saved.text
  }
})
