import './helpers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const prompts = await import('../lib/prompts.mjs')
const { usageCostUsd, metered, meterResponse } = await import('../lib/aiCost.mjs')
const { parsePromptTest, runPromptTest, startOfIndianDay, purgePromptTestPhotos } = await import('../lib/promptTest.mjs')
const wordingMod = await import('../lib/promptWording.mjs')

const PNG = `data:image/png;base64,${Buffer.from('a test photo, not a real one').toString('base64')}`
const PNG2 = `data:image/png;base64,${Buffer.from('a second test photo').toString('base64')}`
const WORDING_A = 'You are test stylist A: short, bold and kind to everyone.'
const WORDING_B = 'You are test stylist B: calm, precise and quietly funny.'

/** A stand-in for serviceDb(): `answer(q)` gives each query's result; queries and uploads are kept. */
function fakeDb(answer = () => ({ data: null, error: null })) {
  const calls = []
  const uploads = []
  const removed = []
  const db = {
    calls, uploads, removed, files: [],
    from(table) {
      const q = { table, action: 'select', values: null, filters: [], opts: {} }
      const chain = {
        select(_c, opts = {}) { q.opts = opts; return chain },
        insert(v) { q.action = 'insert'; q.values = v; return chain },
        eq(c, v) { q.filters.push([c, 'eq', v]); return chain },
        gte(c, v) { q.filters.push([c, 'gte', v]); return chain },
        in(c, v) { q.filters.push([c, 'in', v]); return chain },
        maybeSingle() { return chain },
        then(resolve, reject) { calls.push(q); return Promise.resolve(answer(q)).then(resolve, reject) },
      }
      return chain
    },
    storage: {
      from: (bucket) => ({
        upload: async (path, bytes, opts) => { uploads.push({ bucket, path, bytes, opts }); return { data: { path }, error: null } },
        list: async () => ({ data: db.files.filter((f) => !removed.includes(`prompt-tests/${f.name}`)), error: null }),
        remove: async (paths) => { removed.push(...paths); return { data: paths, error: null } },
        createSignedUrl: async (path) => ({ data: { signedUrl: `https://api.test/f/${path}` }, error: null }),
      }),
    },
  }
  return db
}

/** The usual answers: settings, today's count, and a logged insert. */
const usual = ({ used = 0, settings = [{ key: 'prompt_test_daily_limit', value: 20 }, { key: 'prompt_test_photo_days', value: 30 }] } = {}) => (q) => {
  if (q.table === 'app_settings') return { data: settings, error: null }
  if (q.table === 'prompt_activity' && q.action === 'select') return { data: null, count: used, error: null }
  return { data: null, error: null }
}

const usage = (input, output, image = 0) => ({
  promptTokenCount: input, candidatesTokenCount: output + image,
  candidatesTokensDetails: image ? [{ modality: 'TEXT', tokenCount: output }, { modality: 'IMAGE', tokenCount: image }] : undefined,
})

/** A Gemini text client that answers style JSON and keeps what it was asked. */
function fakeText(answer = { archetype: 'Quiet Edge', palettes: [], picks: [] }) {
  const asked = []
  return {
    asked,
    models: {
      generateContent: async (req) => {
        asked.push(req)
        return { text: JSON.stringify(answer), usageMetadata: usage(1000, 500) }
      },
    },
  }
}

test('with no published wording every prompt is exactly the code\'s own', () => {
  assert.equal(prompts.styleSystemPrompt(null, null), prompts.styleSystemPrompt())
  assert.ok(prompts.styleSystemPrompt().startsWith(`${prompts.STYLE_WORDING} Respond with strict JSON only`))
  assert.ok(prompts.sizeSystemPrompt().startsWith(`${prompts.SIZE_CATALOG_WORDING}\n\nRespond with strict JSON only`))
  assert.ok(prompts.sizeImageSystemPrompt().startsWith(`${prompts.SIZE_PHOTO_WORDING}\n\nRespond with strict JSON only`))
  // Too short or not text: the default, never a broken prompt.
  assert.equal(prompts.sizeSystemPrompt('short'), prompts.sizeSystemPrompt())
  assert.equal(prompts.sizeSystemPrompt(42), prompts.sizeSystemPrompt())
})

test('edited wording replaces only the opening; the answer format and catalog stay', () => {
  const style = prompts.styleSystemPrompt('id1 | Shirt | top', `  ${WORDING_A}  `)
  assert.ok(style.startsWith(`${WORDING_A} Respond with strict JSON only`))
  assert.ok(!style.includes('senior stylist'))
  assert.match(style, /"archetype"/)
  assert.match(style, /THE CATALOG[^\n]*\nid1 \| Shirt \| top/)
  const size = prompts.sizeImageSystemPrompt(WORDING_B)
  assert.ok(size.startsWith(`${WORDING_B}\n\nRespond with strict JSON only`))
  assert.match(size, /"detected"/)
})

test('cost estimate: input, text, thinking and image tokens at the model\'s prices', () => {
  // 1M input at $0.30 + 1M output at $2.50 on gemini-2.5-flash
  assert.equal(usageCostUsd('gemini-2.5-flash', usage(1e6, 1e6)), 2.8)
  // thinking counts as text output
  assert.equal(usageCostUsd('gemini-2.5-flash', { promptTokenCount: 0, candidatesTokenCount: 0, thoughtsTokenCount: 1e6 }), 2.5)
  // one 1K image on the economy image model: 1,120 tokens at $30 per million
  assert.equal(Math.round(usageCostUsd('gemini-3.1-flash-lite-image', usage(0, 0, 1120)) * 1e4) / 1e4, 0.0336)
  // an unknown model is priced like the dearest, never as free
  assert.ok(usageCostUsd('gemini-next', usage(1000, 1000)) > usageCostUsd('gemini-2.5-flash', usage(1000, 1000)))
  assert.equal(usageCostUsd('gemini-2.5-flash', undefined), 0)
})

test('the meter adds up only the calls made inside it', async () => {
  meterResponse('gemini-2.5-flash', { usageMetadata: usage(1e6, 0) }) // outside: ignored
  const [one, two] = await Promise.all([
    metered(async () => { meterResponse('gemini-2.5-flash', { usageMetadata: usage(1e6, 0) }); return 'a' }),
    metered(async () => { meterResponse('gemini-2.5-flash', { usageMetadata: usage(0, 1e6) }); throw new Error('boom') }),
  ])
  assert.deepEqual([one.result, one.cost.usd, one.cost.calls], ['a', 0.3, 1])
  assert.deepEqual([two.error.message, two.cost.usd, two.cost.calls], ['boom', 2.5, 1])
})

test('a test request is checked before anything runs', () => {
  const ok = { feature: 'style', a: { wording: WORDING_A }, by: 'vedant@example.com', inputs: {} }
  assert.equal(parsePromptTest({ ...ok, feature: 'size' }).error, 'feature must be one of style, size_catalog, size_photo, tryon')
  assert.match(parsePromptTest({ ...ok, by: '' }).error, /^by/)
  assert.match(parsePromptTest({ ...ok, a: { wording: 'short' } }).error, /^a\.wording/)
  assert.match(parsePromptTest({ ...ok, b: { wording: WORDING_B, versionId: 'nope' } }).error, /^b\.versionId/)
  assert.match(parsePromptTest({ ...ok, feature: 'tryon', inputs: { userPhotoBase64: PNG } }).error, /garmentImageBase64/)
  assert.match(parsePromptTest({ ...ok, feature: 'tryon', inputs: { userPhotoBase64: 'not a photo', garmentImageBase64: PNG } }).error, /userPhotoBase64/)
  assert.match(parsePromptTest({ ...ok, feature: 'size_photo', inputs: { garmentImageBase64: PNG } }).error, /measurements/)
  assert.match(parsePromptTest({ ...ok, feature: 'tryon', inputs: { userPhotoBase64: PNG, garmentImageBase64: PNG2, garmentName: 'Lace bikini set' } }).error, /./)

  const { value } = parsePromptTest({ ...ok, b: { wording: WORDING_B }, inputs: { measurements: { heightCm: '170', chestIn: -3, junk: 1, fitPreference: 'relaxed' }, occasion: 'office' } })
  assert.deepEqual(value.inputs, { photoBase64: null, measurements: { heightCm: 170, fitPreference: 'relaxed' }, occasion: 'office' })
  assert.equal(value.b.wording, WORDING_B)
  assert.equal(parsePromptTest(ok).value.b, null)
})

test('the published wording is read once for all features, and falls back to the code', async () => {
  const rows = [
    { feature: 'style', wording: WORDING_A },
    { feature: 'tryon', wording: 'short' }, // not usable → the code's own
    { feature: 'nope', wording: WORDING_B },
  ]
  let fail = null
  const db = fakeDb((q) => (fail ? { data: null, error: fail } : { data: rows, error: null }))
  assert.deepEqual(await wordingMod._test.fetchCurrent(db), { style: WORDING_A })
  const q = db.calls[0]
  assert.equal(q.table, 'prompt_versions')
  assert.deepEqual(q.filters, [['is_current', 'eq', true], ['status', 'eq', 'published']])
  // A passing failure keeps the last good wording.
  fail = { message: 'connection reset' }
  assert.deepEqual(await wordingMod._test.fetchCurrent(db), { style: WORDING_A })
  // The table not there yet: the code's own wording.
  wordingMod.resetWordingCache()
  fail = { code: '42P01', message: 'relation "public.prompt_versions" does not exist' }
  assert.deepEqual(await wordingMod._test.fetchCurrent(db), {})
  assert.deepEqual(await wordingMod._test.fetchCurrent(null), {})
  wordingMod.resetWordingCache()
  // No database (as in these tests): null for every feature.
  assert.equal(await wordingMod.currentWording('style'), null)
  await assert.rejects(wordingMod.currentWording('size'), /Unknown prompt feature/)
})

test('a style test runs A and B with their own wording, charges nothing and is logged with its cost', async () => {
  const db = fakeDb(usual({ used: 3 }))
  const text = fakeText()
  const { value } = parsePromptTest({ feature: 'style', a: { wording: WORDING_A }, b: { wording: WORDING_B }, by: 'vedant@example.com', inputs: { photoBase64: PNG, occasion: 'wedding' } })
  const { status, body } = await runPromptTest(db, value, { text, now: Date.parse('2026-12-23T10:00:00Z') })

  assert.equal(status, 200)
  assert.equal(body.a.ok, true)
  assert.equal(body.b.ok, true)
  assert.equal(body.a.result.archetype, 'Quiet Edge')
  assert.equal(body.creditsCharged, 0)
  assert.equal(body.costEstimated, true)
  // 1,000 in + 500 out on gemini-2.5-flash = $0.00155 a call, two calls
  assert.equal(body.a.costUsd, 0.00155)
  assert.equal(body.costUsd, 0.0031)
  assert.deepEqual([body.usedToday, body.dailyLimit, body.logged], [4, 20, true])

  const systems = text.asked.map((r) => r.config.systemInstruction)
  assert.ok(systems.some((s) => s.startsWith(`${WORDING_A} Respond with strict JSON only`)))
  assert.ok(systems.some((s) => s.startsWith(`${WORDING_B} Respond with strict JSON only`)))
  assert.ok(systems.every((s) => /THE CATALOG/.test(s)), 'the catalog goes in, as for a shopper')

  // Only the prompt tables and settings are touched: no credit ledger, store, shopper or usage row.
  assert.deepEqual([...new Set(db.calls.map((c) => c.table))].sort(), ['app_settings', 'prompt_activity'])
  const count = db.calls.find((c) => c.table === 'prompt_activity' && c.action === 'select')
  assert.deepEqual(count.filters, [['kind', 'eq', 'test'], ['at', 'gte', '2026-12-22T18:30:00.000Z']])
  const log = db.calls.find((c) => c.action === 'insert').values
  assert.equal(log.id, body.testId)
  assert.deepEqual([log.kind, log.feature, log.status, log.credits, log.cost_usd, log.by_email], ['test', 'style', 'ok', 0, 0.0031, 'vedant@example.com'])
  assert.equal(log.details.a.wording, WORDING_A)
  assert.equal(log.details.b.result.archetype, 'Quiet Edge')
  assert.deepEqual(log.details.inputs, { measurements: null, occasion: 'wedding' }, 'no image data in the log')
  assert.ok(!JSON.stringify(log).includes('base64'))
  // The test photo is kept privately under prompt-tests/, named by time first.
  assert.deepEqual(Object.keys(log.details.photos), ['user'])
  assert.equal(db.uploads[0].bucket, 'try-on-results')
  assert.match(db.uploads[0].path, new RegExp(`^prompt-tests/20261223100000-${body.testId}-user\\.png$`))
  assert.equal(log.details.photosDeleteAfter, '2027-01-22T10:00:00.000Z')
})

test('the daily limit, a missing table and a wrong version id are refused before Gemini is asked', async () => {
  const text = fakeText()
  const { value } = parsePromptTest({ feature: 'size_catalog', a: { wording: WORDING_A }, by: 'v', inputs: { measurements: { chestIn: 38 }, garment: { name: 'Oxford shirt' } } })

  let r = await runPromptTest(fakeDb(usual({ used: 20 })), value, { text })
  assert.equal(r.status, 429)
  assert.match(r.body.error, /daily limit of 20/)

  r = await runPromptTest(fakeDb(usual({ used: 2, settings: [{ key: 'prompt_test_daily_limit', value: 2 }] })), value, { text })
  assert.equal(r.status, 429)

  r = await runPromptTest(fakeDb((q) => (q.table === 'prompt_activity' ? { data: null, error: { code: '42P01', message: 'relation does not exist' } } : usual()(q))), value, { text })
  assert.equal(r.status, 503)
  assert.match(r.body.error, /prompts-admin\.sql/)

  const withVersion = { ...value, a: { ...value.a, versionId: '00000000-0000-4000-8000-000000000001' } }
  r = await runPromptTest(fakeDb((q) => (q.table === 'prompt_versions' ? { data: { id: 'x', feature: 'tryon' }, error: null } : usual()(q))), withVersion, { text })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /not a saved size_catalog version/)

  r = await runPromptTest(fakeDb(usual()), value, { text: null })
  assert.equal(r.status, 503)
  assert.equal(text.asked.length, 0)
})

test('a failed answer is reported, still costed, and logged as failed', async () => {
  const db = fakeDb(usual())
  const text = fakeText({ nothing: 'useful' }) // no "size": not the JSON the app needs
  const { value } = parsePromptTest({ feature: 'size_catalog', a: { wording: WORDING_A }, by: 'v', inputs: { measurements: { chestIn: 38 }, garment: { name: 'Oxford shirt', sizeChart: [{ size: 'M', chestIn: 40 }] } } })
  const { status, body } = await runPromptTest(db, value, { text })
  assert.equal(status, 200)
  assert.equal(body.a.ok, false)
  assert.match(body.a.error, /could not be read/)
  assert.equal(body.a.costUsd, 0.00155)
  assert.equal(body.b, null)
  assert.equal(db.calls.find((c) => c.action === 'insert').values.status, 'failed')
  assert.match(text.asked[0].config.systemInstruction, new RegExp(`^${WORDING_A}\\n\\nRespond`))
})

test('a try-on test uses the wording in the image request and keeps the results privately', async () => {
  const db = fakeDb(usual())
  const asked = []
  const image = {
    models: {
      generateContent: async (req) => {
        asked.push(req)
        if (req.config?.responseModalities) {
          const words = req.contents[0].parts.at(-1).text
          const data = Buffer.from(`result for ${words.slice(0, 30)}`).toString('base64')
          return { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data } }] } }], usageMetadata: usage(2000, 0, 1120) }
        }
        const last = req.contents[0].parts.at(-1).text
        const answer = /preparing a virtual try-on/.test(last) ? { garment: 'linen shirt', category: 'top', restricted: false }
          : /Detect the head/.test(last) ? []
          : { sameCustomer: true, garmentModelFaceVisible: false, anatomyOk: true, backgroundPreserved: true, framingPreserved: true, garmentApplied: true, garmentComplete: true, leftoverClothing: false, missingClothing: false, revealing: false, issue: '' }
        return { candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: usage(1500, 100) }
      },
    },
  }
  const { value } = parsePromptTest({
    feature: 'tryon', a: { wording: WORDING_A }, b: { wording: WORDING_B }, by: 'v',
    inputs: { userPhotoBase64: PNG, garmentImageBase64: PNG2, garmentName: 'Linen shirt', garmentColorHex: '#aa3311' },
  })
  const { status, body } = await runPromptTest(db, value, { image, imageModel: 'gemini-3.1-flash-lite-image' })

  assert.equal(status, 200)
  assert.equal(body.a.ok, true, body.a.error)
  assert.match(body.a.result.image, /^data:image\/png;base64,/)
  assert.equal(body.a.model, 'gemini-3.1-flash-lite-image')
  const gens = asked.filter((r) => r.config?.responseModalities).map((r) => r.contents[0].parts.at(-1).text)
  assert.ok(gens.some((t) => t.startsWith(`${WORDING_A} COLOUR IS MANDATORY`)), 'the locked colour rule follows the wording')
  assert.ok(gens.some((t) => t.startsWith(`${WORDING_B} `)))
  assert.ok(gens.every((t) => t.includes('Garment: Linen shirt') && t.endsWith('Output ONLY the final edited photo of the IMAGE 1 person.')))
  // per variant: plan + detect + verify (3 × 1,500 in / 100 out on 2.5 Flash) + one image (2,000 in + 1,120 image tokens)
  assert.equal(body.a.calls, 4)
  assert.equal(body.a.costUsd, Math.round((3 * (1500 * 0.30 + 100 * 2.50) + 2000 * 0.25 + 1120 * 30) / 1e6 * 1e6) / 1e6)
  const log = db.calls.find((c) => c.action === 'insert').values
  assert.deepEqual(Object.keys(log.details.photos).sort(), ['garment', 'resultA', 'resultB', 'user'])
  assert.ok(!JSON.stringify(log).includes('base64'), 'images are stored, never logged')
  assert.equal(log.details.inputs.garmentColorHex, '#AA3311')
})

test('the daily job deletes kept test photos after prompt_test_photo_days', async () => {
  const db = fakeDb(usual({ settings: [{ key: 'prompt_test_photo_days', value: 30 }] }))
  db.files = [
    { name: '20261101000000-old-user.png', updated_at: '2026-11-01T00:00:00Z' },
    { name: '20261222000000-new-user.png', updated_at: '2026-12-22T00:00:00Z' },
  ]
  assert.equal(await purgePromptTestPhotos(db, { now: Date.parse('2026-12-23T00:00:00Z') }), 1)
  assert.deepEqual(db.removed, ['prompt-tests/20261101000000-old-user.png'])
})

test('the India day starts at 18:30 UTC', () => {
  assert.equal(startOfIndianDay(Date.parse('2026-12-23T18:29:00Z')), '2026-12-22T18:30:00.000Z')
  assert.equal(startOfIndianDay(Date.parse('2026-12-23T18:31:00Z')), '2026-12-23T18:30:00.000Z')
})

test('every AI call\'s usage row gets its time and estimated cost, from the calls made inside the request', async () => {
  const express = (await import('express')).default
  const { newMeter, withMeter } = await import('../lib/aiCost.mjs')
  const { callCost } = await import('../app.mjs')
  const seen = []
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => {
    const json = res.json.bind(res) // as app.mjs does, so the row can read the answer
    res.json = (body) => { res.locals.responseBody = body; return json(body) }
    res.locals.meter = newMeter()
    res.locals.startedAt = Date.now() - 1200
    res.on('finish', () => seen.push(callCost(res)))
    withMeter(res.locals.meter, next)
  })
  app.post('/x', async (_req, res) => {
    await new Promise((r) => setTimeout(r, 5))
    meterResponse('gemini-2.5-flash', { usageMetadata: usage(1e6, 0) })
    await Promise.resolve()
    meterResponse('gemini-3.1-flash-lite-image', { usageMetadata: usage(0, 0, 1120) })
    res.json({ image: 'data:', model: 'gemini-3.1-flash-lite-image' })
  })
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/x`
    // Two at once: each request keeps its own meter.
    await Promise.all([1, 2].map(() => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.text())))
    await new Promise((r) => setTimeout(r, 10))
  } finally {
    await new Promise((r) => server.close(r))
  }
  assert.equal(seen.length, 2)
  for (const c of seen) {
    assert.equal(c.geminiCalls, 2)
    assert.equal(c.costUsd, 0.3336)
    assert.equal(c.model, 'gemini-3.1-flash-lite-image')
    assert.ok(c.ms >= 1200)
  }
})

test('a try-on notes its stages as text (seconds) and as a list in milliseconds', async () => {
  const { newMeter, withMeter } = await import('../lib/aiCost.mjs')
  const { runTryOnGeneration } = await import('../lib/tryon.mjs')
  const ai = {
    models: {
      generateContent: async (req) => {
        await new Promise((r) => setTimeout(r, 15))
        if (req.config?.responseModalities) {
          return { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: Buffer.from('a new picture').toString('base64') } }] } }], usageMetadata: usage(10, 0, 10) }
        }
        const last = req.contents[0].parts.at(-1).text
        const answer = /preparing a virtual try-on/.test(last) ? { garment: 'shirt', category: 'top', restricted: false }
          : /Detect the head/.test(last) ? []
          : { sameCustomer: true, garmentModelFaceVisible: false, anatomyOk: true, backgroundPreserved: true, framingPreserved: true, garmentApplied: true, garmentComplete: true, leftoverClothing: false, missingClothing: false, revealing: false }
        return { candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: usage(10, 10) }
      },
    },
  }
  const meter = newMeter()
  await withMeter(meter, () => runTryOnGeneration(ai, 'gemini-3.1-flash-lite-image', { userPhotoBase64: PNG, resolvedGarmentBase64: PNG2, garmentName: 'Shirt' }))
  const { stages, stageMs } = meter.notes
  assert.deepEqual(stageMs.map((s) => s.name), ['plan+detect', 'face', 'generate', 'verify'])
  assert.ok(stageMs.every((s) => Number.isInteger(s.ms) && s.ms >= 0))
  assert.ok(stageMs.find((s) => s.name === 'generate').ms >= 14, 'milliseconds, not seconds')
  assert.equal(stages.split(', ').length, 4)
  assert.match(stages, /^plan\+detect \d+\.\ds, face \d+\.\ds, generate \d+\.\ds, verify \d+\.\ds$/)
  assert.equal(meter.calls, 4)
})
