import { startApp, post } from './helpers.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { groundPicks, catalogPromptLines, loadProducts, MAX_PICKS } from '../lib/catalog.mjs'
import { styleSystemPrompt } from '../lib/prompts.mjs'

// The Style Assistant only ever recommends products in backend/data/products.json.

const products = loadProducts()
const linen = products.find((p) => p.id === 'maison-linen-trouser')

test('groundPicks: unknown products are dropped; what is shown comes from the catalog', () => {
  const { picks, dropped } = groundPicks([
    { id: 'maison-linen-trouser', color: 'sand', why: '  Easy, long line.  ' },
    { id: 'gucci-loafer', color: 'Black', why: 'Made up.' },
    { id: 'MAISON-LINEN-TROUSER', color: 'Ivory' }, // a repeat
    { name: 'Oraline Midi Dress', color: 'Blush' }, // by name; a colour it isn't made in
    'soren-cotton-shirt',
    null,
  ], products)
  assert.deepEqual(dropped, ['gucci-loafer', '?'])
  const base = (id) => { const p = products.find((x) => x.id === id); return { id, name: p.name, category: p.category } }
  assert.deepEqual(picks, [
    { ...base('maison-linen-trouser'), color: 'Sand', why: 'Easy, long line.' },
    base('oraline-midi-dress'),
    base('soren-cotton-shirt'),
  ])
})

test('groundPicks: capped, and empty without a catalog or a list', () => {
  assert.equal(groundPicks(products.map((p) => ({ id: p.id })), products).picks.length, MAX_PICKS)
  assert.deepEqual(groundPicks([{ id: linen.id }], null), { picks: [], dropped: [] })
  assert.deepEqual(groundPicks('maison-linen-trouser', products), { picks: [], dropped: [] })
})

test('style prompt: lists every catalog id when given one, asks for no picks without', () => {
  const withCatalog = styleSystemPrompt(catalogPromptLines(products))
  for (const p of products) assert.ok(withCatalog.includes(`- ${p.id} | ${p.name} |`), p.id)
  assert.match(withCatalog, /never invent a product/)
  const without = styleSystemPrompt()
  assert.match(without, /"picks": \[\]/)
  assert.doesNotMatch(without, /THE CATALOG/)
})

// ── /api/style with a stand-in Gemini ────────────────────────────────────────
let app
let reply = null // what the stand-in Gemini answers
let lastPrompt = ''
const realFetch = globalThis.fetch

before(async () => {
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) return realFetch(url, init)
    lastPrompt = JSON.stringify(JSON.parse(init.body).systemInstruction ?? '')
    const body = { candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify(reply) }] }, finishReason: 'STOP' }] }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  process.env.GEMINI_API_KEY = 'style-picks-test-key'
  app = await startApp()
})
after(async () => {
  globalThis.fetch = realFetch
  process.env.GEMINI_API_KEY = ''
  await app.close()
})

const report = (picks) => ({ archetype: 'The Quiet Edit', narrative: 'x', palettes: [], silhouettes: [], outfits: [], picks })

test('/api/style: the catalog is in the prompt and only real picks come back', async () => {
  reply = report([
    { id: 'maison-linen-trouser', color: 'Espresso', why: 'Long and easy.' },
    { id: 'invented-velvet-blazer', color: 'Plum', why: 'Not ours.' },
  ])
  const r = await post(app.url, '/api/style', { photoBase64: 'data:image/jpeg;base64,AAAA' })
  assert.equal(r.status, 200)
  assert.notEqual(r.body.fallback, true)
  assert.ok(lastPrompt.includes('maison-linen-trouser'))
  assert.deepEqual(r.body.picks, [{ id: linen.id, name: linen.name, category: linen.category, color: 'Espresso', why: 'Long and easy.' }])
})

test('/api/style: a report with no valid picks is still a report, with picks []', async () => {
  reply = report([{ id: 'nope' }])
  const r = await post(app.url, '/api/style', {})
  assert.notEqual(r.body.fallback, true)
  assert.deepEqual(r.body.picks, [])
  reply = { ...report(undefined) }
  assert.deepEqual((await post(app.url, '/api/style', {})).body.picks, [])
})

test('/api/color: picks are always empty (that prompt has no catalog)', async () => {
  reply = { undertone: 'warm', season: 'Warm Autumn', flatteringColors: [{ name: 'Clay', hex: '#B97A56' }], avoid: [], narrative: 'x', picks: [{ id: 'maison-linen-trouser' }] }
  const r = await post(app.url, '/api/color', { photoBase64: 'data:image/jpeg;base64,AAAA' })
  assert.notEqual(r.body.fallback, true)
  assert.deepEqual(r.body.picks, [])
})

test('/api/style: an embed partner\'s customer gets no Atelier catalog and no picks', async () => {
  reply = report([{ id: 'maison-linen-trouser' }])
  const r = await post(app.url, '/api/style', { companyId: 'verve', guestId: 'guest-1', photoBase64: 'data:image/jpeg;base64,AAAA' }, { Origin: 'http://localhost:5199' })
  assert.equal(r.status, 200)
  assert.ok(!lastPrompt.includes('maison-linen-trouser'))
  assert.deepEqual(r.body.picks, [])
})
