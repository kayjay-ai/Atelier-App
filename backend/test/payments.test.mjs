import './helpers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizePhone } from '../lib/cashfree.mjs'

test('normalizePhone: 10-digit Indian mobile from what people type', () => {
  assert.equal(normalizePhone('9876543210'), '9876543210')
  assert.equal(normalizePhone('+91 98765 43210'), '9876543210')
  assert.equal(normalizePhone('091-98765-43210'.replace(/^0/, '')), '9876543210')
  assert.equal(normalizePhone('09876543210'), '9876543210')
  assert.equal(normalizePhone(' 98765-43210 '), '9876543210')
})

test('normalizePhone: rejects anything Cashfree would refuse', () => {
  assert.equal(normalizePhone(''), null)
  assert.equal(normalizePhone(null), null)
  assert.equal(normalizePhone('12345'), null)
  assert.equal(normalizePhone('1234567890'), null) // mobiles start with 6-9
  assert.equal(normalizePhone('98765432101'), null)
})

test('creditPack.appCheckout: on unless B2C_APP_CHECKOUT turns it off, and needs APP_PUBLIC_URL', async () => {
  const { creditPack } = await import('../lib/payments.mjs')
  const saved = { on: process.env.B2C_APP_CHECKOUT, web: process.env.APP_PUBLIC_URL }
  try {
    process.env.B2C_APP_CHECKOUT = ''
    process.env.APP_PUBLIC_URL = 'https://app.example.com'
    assert.equal(creditPack.appCheckout(), true, 'blank = on')
    process.env.B2C_APP_CHECKOUT = 'true'
    assert.equal(creditPack.appCheckout(), true)
    for (const off of ['false', 'off', '0', 'NO']) {
      process.env.B2C_APP_CHECKOUT = off
      assert.equal(creditPack.appCheckout(), false, off)
    }
    process.env.B2C_APP_CHECKOUT = ''
    process.env.APP_PUBLIC_URL = '' // the in-app browser opens the web app's /pay pages
    assert.equal(creditPack.appCheckout(), false)
  } finally {
    process.env.B2C_APP_CHECKOUT = saved.on ?? ''
    process.env.APP_PUBLIC_URL = saved.web ?? ''
  }
})

test('order ids: each kind is recognised, and fits Cashfree (3-45 chars, letters, digits, _ and -)', async () => {
  const { kindOf } = await import('../lib/payments.mjs')
  const b2c = `atelier_${Date.now()}_${'a1b2c3d4'}`
  const b2b = `b2b_${Date.now()}_${'a1b2c3d4'}`
  assert.equal(kindOf(b2c)?.name, 'creditPack')
  assert.equal(kindOf(b2b)?.name, 'storeBilling')
  for (const id of [b2c, b2b]) assert.match(id, /^[A-Za-z0-9_-]{3,45}$/)
})

test('GET /api/payments/pricing reports whether the app may open checkout', async () => {
  const { startApp, get } = await import('./helpers.mjs')
  const app = await startApp()
  try {
    const r = await get(app.url, '/api/payments/pricing')
    assert.equal(r.status, 200)
    assert.ok(r.body.options.length > 0)
    assert.equal(typeof r.body.appCheckout, 'boolean')
  } finally {
    await app.close()
  }
})
