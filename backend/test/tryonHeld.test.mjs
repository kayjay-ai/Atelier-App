import { startApp, post, get } from './helpers.mjs'
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { heldTryOn, startHeldTryOn, validRequestId, clearHeldTryOns } from '../lib/tryonResults.mjs'

// A dropped connection never costs a credit: the try-on's answer is held under
// the app's requestId, read again with GET /api/tryon/result/:requestId, and a
// repeated POST gets the same answer without a second generation.

const IMG = 'data:image/jpeg;base64,AAAA'
const RESULT = 'iVBORw0KGgoRESULT' // the stand-in Gemini's "image"
const id = () => crypto.randomUUID()

let app
let imageCalls = 0
let gate = null // a promise the stand-in image model waits on
let failImages = false
const realFetch = globalThis.fetch

const geminiReply = (parts) => new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] }), {
  status: 200, headers: { 'Content-Type': 'application/json' },
})

before(async () => {
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (!u.includes('generativelanguage.googleapis.com')) return realFetch(url, init)
    if (/-image(-preview)?:generateContent/.test(u)) {
      imageCalls++
      if (gate) await gate
      if (failImages) return new Response(JSON.stringify({ error: { code: 400, message: 'bad request', status: 'INVALID_ARGUMENT' } }), { status: 400 })
      return geminiReply([{ inlineData: { mimeType: 'image/png', data: RESULT } }])
    }
    // Plan and QA passes: one answer that satisfies both.
    return geminiReply([{ text: JSON.stringify({
      garment: 'shirt', category: 'top', sameCustomer: true, anatomyOk: true, backgroundPreserved: true,
      framingPreserved: true, garmentApplied: true, garmentComplete: true,
    }) }])
  }
  process.env.GEMINI_API_KEY = 'held-tryon-test-key'
  app = await startApp()
})
after(async () => {
  globalThis.fetch = realFetch
  process.env.GEMINI_API_KEY = ''
  await app.close()
})
beforeEach(() => { imageCalls = 0; gate = null; failImages = false; clearHeldTryOns() })

const tryOn = (requestId) => post(app.url, '/api/tryon', { userPhotoBase64: IMG, garmentImageBase64: IMG, garmentName: 'Shirt', requestId })

test('the answer is held: read it again, and a repeat is not generated (or charged) twice', async () => {
  const rid = id()
  const first = await tryOn(rid)
  assert.equal(first.status, 200)
  assert.equal(first.body.image, `data:image/png;base64,${RESULT}`)
  assert.equal(imageCalls, 1)

  const again = await get(app.url, `/api/tryon/result/${rid}`)
  assert.equal(again.status, 200)
  assert.deepEqual(again.body, first.body)

  const repeat = await tryOn(rid)
  assert.deepEqual(repeat.body, first.body)
  assert.equal(imageCalls, 1)
})

test('while it runs: 202, and a repeated POST waits for the same try-on', async () => {
  let release
  gate = new Promise((r) => { release = r })
  const rid = id()
  const running = tryOn(rid)
  while (imageCalls === 0) await new Promise((r) => setTimeout(r, 5)) // generation has started
  const pending = await get(app.url, `/api/tryon/result/${rid}`)
  assert.equal(pending.status, 202)
  assert.deepEqual(pending.body, { pending: true })

  const joined = tryOn(rid)
  await new Promise((r) => setTimeout(r, 30))
  release()
  const [a, b] = await Promise.all([running, joined])
  assert.equal(a.body.image, `data:image/png;base64,${RESULT}`)
  assert.deepEqual(b.body, a.body)
  assert.equal(imageCalls, 1)
  assert.equal((await get(app.url, `/api/tryon/result/${rid}`)).status, 200)
})

test('a failed generation is held too, so the app shows the real message', async () => {
  failImages = true
  const rid = id()
  const first = await tryOn(rid)
  assert.equal(first.body.fallback, true)
  const again = await get(app.url, `/api/tryon/result/${rid}`)
  assert.deepEqual(again.body, first.body)
})

test('no requestId (older app builds): works as before, nothing held', async () => {
  const r = await tryOn(undefined)
  assert.equal(r.body.image, `data:image/png;base64,${RESULT}`)
  const unknown = await get(app.url, `/api/tryon/result/${id()}`)
  assert.equal(unknown.status, 404)
  assert.equal(unknown.body.error.type, 'UnknownTryOn')
  assert.equal((await get(app.url, '/api/tryon/result/short')).status, 400)
})

test('held answers belong to one caller, and only the first answer counts', () => {
  const rid = id()
  const finish = startHeldTryOn('user:a', rid)
  finish(200, { image: 'x' })
  finish(500, { fallback: true })
  assert.deepEqual(heldTryOn('user:a', rid).body, { image: 'x' })
  assert.equal(heldTryOn('user:b', rid), null)
  assert.equal(validRequestId('../../etc'), false)
  assert.equal(validRequestId(rid), true)
})

test('the phone disconnects mid-generation: the try-on finishes and its image can be fetched', async () => {
  let release
  gate = new Promise((r) => { release = r })
  const rid = id()
  const abort = new AbortController()
  const dropped = realFetch(`${app.url}/api/tryon`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: abort.signal,
    body: JSON.stringify({ userPhotoBase64: IMG, garmentImageBase64: IMG, garmentName: 'Shirt', requestId: rid }),
  }).catch((e) => e)
  while (imageCalls === 0) await new Promise((r) => setTimeout(r, 5))
  abort.abort() // the connection is gone while Gemini works
  assert.equal((await dropped).name, 'AbortError')
  release()
  let held
  for (let i = 0; i < 50; i++) {
    held = await get(app.url, `/api/tryon/result/${rid}`)
    if (held.status !== 202) break
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.equal(held.status, 200)
  assert.equal(held.body.image, `data:image/png;base64,${RESULT}`)
  assert.equal(imageCalls, 1)
})
