import { startApp, post, get } from './helpers.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

// Paying on the website from the Android app: a payment token stands for an
// account on the payment routes and nowhere else.

const saved = { url: process.env.APP_PUBLIC_URL, on: process.env.APP_WEB_CHECKOUT }
const UID = '11111111-1111-4111-8111-111111111111'
let app
before(async () => { process.env.APP_PUBLIC_URL = 'https://app.example.com/'; process.env.APP_WEB_CHECKOUT = ''; app = await startApp() })
after(async () => { process.env.APP_PUBLIC_URL = saved.url ?? ''; process.env.APP_WEB_CHECKOUT = saved.on ?? ''; await app.close() })

/** Run fn with the database answering the one lookup a token needs. */
async function withUser(row, fn) {
  const { serviceDb } = await import('../lib/db.mjs')
  const { getUserFromPayToken } = await import('../lib/auth.mjs')
  process.env.DATABASE_URL = 'postgres://x:x@127.0.0.1:1/x'
  const db = serviceDb()
  const real = db.query
  db.query = async () => ({ rows: row ? [row] : [] })
  try { return await fn(getUserFromPayToken) } finally { db.query = real; process.env.DATABASE_URL = '' }
}

const sealedOf = (token) => token.slice('atelier-pay.'.length)

test('the link opens the website’s checkout page, with the token after # only', async () => {
  const { payLinkFor, PAY_TOKEN_MS } = await import('../lib/payLink.mjs')
  const { url, expiresAt } = payLinkFor(UID, 1_000)
  const u = new URL(url)
  assert.equal(u.origin + u.pathname, 'https://app.example.com/checkout')
  assert.equal(u.search, '', 'nothing a server would log')
  assert.match(u.hash, /^#pay=atelier-pay\.[A-Za-z0-9_-]+$/)
  assert.ok(!url.includes(UID))
  assert.equal(Date.parse(expiresAt), 1_000 + PAY_TOKEN_MS)
})

test('a payment token names its account until it runs out, is changed, or the account is gone or banned', async () => {
  const { payTokenFor, PAY_TOKEN_MS } = await import('../lib/payLink.mjs')
  const { seal } = await import('../lib/auth.mjs')
  const row = { id: UID, email: 'a@example.com', banned_until: null }
  const good = sealedOf(payTokenFor(UID))
  await withUser(row, async (read) => {
    assert.equal((await read(good))?.id, UID)
    assert.equal(await read(sealedOf(payTokenFor(UID, Date.now() - PAY_TOKEN_MS - 1))), null, 'run out')
    assert.equal(await read(good.slice(0, -2) + (good.endsWith('AA') ? 'BB' : 'AA')), null, 'changed')
    // Other sealed values (the Google sign-in handoff) are not payment tokens.
    assert.equal(await read(seal({ rt: 'x', uid: UID, exp: Date.now() + 60_000 })), null)
  })
  await withUser(null, async (read) => assert.equal(await read(good), null, 'deleted account'))
  await withUser({ ...row, banned_until: '2999-01-01' }, async (read) => assert.equal(await read(good), null, 'banned'))
})

test('only the payment routes look at a payment token', async () => {
  const { callerOf, payerOf } = await import('../lib/identity.mjs')
  const { payTokenFor } = await import('../lib/payLink.mjs')
  const req = { headers: { authorization: `Bearer ${payTokenFor(UID)}` } }
  await withUser({ id: UID, email: 'a@example.com', banned_until: null }, async () => {
    const { serviceDb } = await import('../lib/db.mjs')
    const db = serviceDb()
    const rpc = db.rpc
    db.rpc = async () => ({ data: null, error: null }) // not a store login
    try {
      const payer = await payerOf(req)
      assert.equal(payer.user?.id, UID)
      assert.equal(payer.fromApp, true)
      assert.equal((await callerOf(req)).user, null, 'not a sign-in')
    } finally { db.rpc = rpc }
  })
})

test('a payment link needs a sign-in; the page needs a live token', async () => {
  assert.equal((await post(app.url, '/api/pay/link', {})).status, 401)
  assert.equal((await get(app.url, '/api/pay/session')).status, 401)
  assert.equal((await get(app.url, '/api/pay/session', { Authorization: 'Bearer atelier-pay.nope' })).status, 401)
})

test('APP_WEB_CHECKOUT turns it off, and pricing says so', async () => {
  const { webCheckoutOn } = await import('../lib/payLink.mjs')
  assert.equal(webCheckoutOn(), true)
  assert.equal((await get(app.url, '/api/payments/pricing')).body.webCheckout, true)
  try {
    for (const off of ['off', 'false', '0', 'NO']) {
      process.env.APP_WEB_CHECKOUT = off
      assert.equal(webCheckoutOn(), false, off)
    }
    assert.equal((await get(app.url, '/api/payments/pricing')).body.webCheckout, false)
  } finally { process.env.APP_WEB_CHECKOUT = '' }
})
