import './helpers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'crypto'

for (const k of ['GOOGLE_PLAY_SERVICE_ACCOUNT', 'GOOGLE_PLAY_RTDN_TOKEN', 'GOOGLE_PLAY_USER_CHOICE', 'GOOGLE_PLAY_BILLING']) process.env[k] = ''

test('Google Play product ids: one per item, in the characters Play Console allows', async () => {
  const { playProductFor } = await import('../lib/playBilling.mjs')
  assert.equal(playProductFor.creditPack('per_generation'), 'credits_1')
  assert.equal(playProductFor.creditPack('pack_30'), 'credits_30')
  assert.equal(playProductFor.creditPack('pack_100'), 'credits_100')
  assert.equal(playProductFor.creditPack('nope'), null)
  assert.equal(playProductFor.storeTopup('topup_500'), 'store_topup_500')
  assert.equal(playProductFor.storePlan('Business'), 'store_plan_business')
  for (const id of ['credits_1', 'store_topup_1200', 'store_plan_scale']) assert.match(id, /^[a-z0-9][a-z0-9._]*$/)
})

test('playOrderKey: Google order ids fit our order-id rules (and the status routes)', async () => {
  const { playOrderKey } = await import('../lib/playBilling.mjs')
  const shopper = playOrderKey('gp_', 'GPA.3345-1234-5678-90123', 'tok')
  const renewal = playOrderKey('b2b_gp_', 'GPA.3345-1234-5678-90123..2', 'tok')
  assert.equal(shopper, 'gp_GPA_3345_1234_5678_90123')
  assert.equal(renewal, 'b2b_gp_GPA_3345_1234_5678_90123__2')
  assert.match(renewal, /^b2b_[A-Za-z0-9_]{1,80}$/)
  assert.match(shopper, /^[A-Za-z0-9_-]{1,64}$/)
  // No order id (some test purchases): stable, from the token.
  assert.equal(playOrderKey('gp_', null, 'abc'), playOrderKey('gp_', undefined, 'abc'))
  assert.notEqual(playOrderKey('gp_', null, 'abc'), playOrderKey('gp_', null, 'abd'))
})

test('Google Play order ids are not Cashfree orders (the reconcile job and status checks skip Cashfree for them)', async () => {
  const { kindOf } = await import('../lib/payments.mjs')
  assert.equal(kindOf('gp_GPA_1'), null)
  assert.equal(kindOf('b2b_gp_GPA_1')?.name, 'storeBilling')
  const { isPlayOrderId } = await import('../lib/b2bBilling.mjs')
  assert.equal(isPlayOrderId('b2b_gp_GPA_1'), true)
  assert.equal(isPlayOrderId('b2b_1700000000000_ab12cd34'), false)
})

test('indiaState: what people type → Google\'s state names', async () => {
  const { indiaState, INDIA_STATES } = await import('../lib/alternativeBilling.mjs')
  assert.equal(INDIA_STATES.length, 36)
  assert.equal(indiaState('Maharashtra'), 'MAHARASHTRA')
  assert.equal(indiaState(' tamil  nadu '), 'TAMIL NADU')
  assert.equal(indiaState('Jammu & Kashmir'), 'JAMMU AND KASHMIR')
  assert.equal(indiaState('New Delhi'), 'DELHI')
  assert.equal(indiaState('Orissa'), 'ODISHA')
  assert.equal(indiaState('MH'), 'MAHARASHTRA')
  assert.equal(indiaState('Atlantis'), null)
  assert.equal(indiaState(''), null)
  assert.equal(indiaState(null), null)
})

test('splitInclusive: a GST-inclusive shopper price into pre-tax and tax', async () => {
  const { splitInclusive } = await import('../lib/alternativeBilling.mjs')
  assert.deepEqual(splitInclusive(350), { preTaxInr: 296.61, taxInr: 53.39 })
  assert.deepEqual(splitInclusive(15), { preTaxInr: 12.71, taxInr: 2.29 })
})

test('externalTransactionBody: one-time, first plan payment and renewal, as Google expects', async () => {
  const { externalTransactionBody } = await import('../lib/alternativeBilling.mjs')
  const base = { pre_tax_inr: 296.61, tax_inr: 53.39, transaction_time: '2026-12-24T10:00:00.000Z', region_code: 'IN', administrative_area: 'KERALA' }
  const once = externalTransactionBody({ ...base, item_kind: 'credit_pack', external_token: 'TOKEN123456' })
  assert.deepEqual(once, {
    originalPreTaxAmount: { priceMicros: '296610000', currency: 'INR' },
    originalTaxAmount: { priceMicros: '53390000', currency: 'INR' },
    transactionTime: '2026-12-24T10:00:00.000Z',
    userTaxAddress: { regionCode: 'IN', administrativeArea: 'KERALA' },
    oneTimeTransaction: { externalTransactionToken: 'TOKEN123456' },
  })
  const first = externalTransactionBody({ ...base, item_kind: 'store_plan', external_token: 'TOKEN123456' })
  assert.deepEqual(first.recurringTransaction, { externalTransactionToken: 'TOKEN123456', externalSubscription: { subscriptionType: 'RECURRING' } })
  assert.equal(first.oneTimeTransaction, undefined)
  const renewal = externalTransactionBody({ ...base, item_kind: 'store_plan', external_token: null, initial_transaction_id: 'b2b_1_ab' })
  assert.deepEqual(renewal.recurringTransaction, { initialExternalTransactionId: 'b2b_1_ab', externalSubscription: { subscriptionType: 'RECURRING' } })
})

test('checkAppCashfree: Android pays with Cashfree only after Google\'s choice screen; web, iPad and old builds unchanged', async () => {
  const { checkAppCashfree } = await import('../lib/alternativeBilling.mjs')
  assert.doesNotThrow(() => checkAppCashfree({ os: null, platform: 'native', externalTransactionToken: null })) // older build / iPad
  assert.doesNotThrow(() => checkAppCashfree({ os: 'android', platform: 'web', externalTransactionToken: null }))
  assert.throws(() => checkAppCashfree({ os: 'android', platform: 'native', externalTransactionToken: null }), { code: 'use_google_play' })
  process.env.GOOGLE_PLAY_USER_CHOICE = ''
  assert.throws(() => checkAppCashfree({ os: 'android', platform: 'native', externalTransactionToken: 'TOKEN1234567' }), { code: 'user_choice_off' })
  process.env.GOOGLE_PLAY_USER_CHOICE = 'on'
  try {
    assert.doesNotThrow(() => checkAppCashfree({ os: 'android', platform: 'native', externalTransactionToken: 'TOKEN1234567' }))
    assert.throws(() => checkAppCashfree({ os: 'android', platform: 'native', externalTransactionToken: 'bad token <>' }), { code: 'bad_token' })
  } finally {
    process.env.GOOGLE_PLAY_USER_CHOICE = ''
  }
})

test('service account: JSON, base64 JSON, or nothing; the token request is a signed RS256 JWT', async () => {
  const gp = await import('../lib/googlePlay.mjs')
  assert.equal(gp.googlePlayConfigured(), false)
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const key = { client_email: 'play@example.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), token_uri: 'https://oauth2.example/token' }
  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT = Buffer.from(JSON.stringify(key)).toString('base64')
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url) === key.token_uri) return new Response(JSON.stringify({ access_token: 'at-1', expires_in: 3600 }), { status: 200 })
    return new Response(JSON.stringify({ purchaseState: 0, orderId: 'GPA.1' }), { status: 200 })
  }
  try {
    assert.equal(gp.googlePlayConfigured(), true)
    const r = await gp.getProductPurchase('credits_30', 'tok.en-1')
    assert.equal(r.orderId, 'GPA.1')
    const assertion = new URLSearchParams(calls[0].init.body).get('assertion')
    const [h, c, s] = assertion.split('.')
    const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'))
    assert.equal(ok, true)
    const claims = JSON.parse(Buffer.from(c.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString())
    assert.equal(claims.iss, key.client_email)
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/androidpublisher')
    assert.equal(calls[1].url, 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.quasar.ateliermobile/purchases/products/credits_30/tokens/tok.en-1')
    assert.equal(calls[1].init.headers.Authorization, 'Bearer at-1')
  } finally {
    globalThis.fetch = realFetch
    process.env.GOOGLE_PLAY_SERVICE_ACCOUNT = ''
  }
})

test('routes: Play verify needs sign-in; notifications need the push secret', async () => {
  const { startApp, post } = await import('./helpers.mjs')
  const app = await startApp()
  try {
    assert.equal((await post(app.url, '/api/payments/play/verify', { productId: 'credits_1', purchaseToken: 'x'.repeat(20) })).status, 401)
    assert.equal((await post(app.url, '/api/b2b/play/verify', { productId: 'store_topup_100', purchaseToken: 'x'.repeat(20) })).status, 401)
    assert.equal((await post(app.url, '/api/b2b/play/prepare', { kind: 'topup', itemId: 'topup_100' })).status, 401)
    // No GOOGLE_PLAY_RTDN_TOKEN set: every push is refused.
    assert.equal((await post(app.url, '/api/payments/google/rtdn?token=', { message: {} })).status, 401)
    process.env.GOOGLE_PLAY_RTDN_TOKEN = 's3cret-push-token'
    assert.equal((await post(app.url, '/api/payments/google/rtdn?token=wrong', { message: {} })).status, 401)
    const data = Buffer.from(JSON.stringify({ version: '1.0', packageName: 'com.quasar.ateliermobile', eventTimeMillis: '1', testNotification: { version: '1.0' } })).toString('base64')
    const r = await post(app.url, '/api/payments/google/rtdn?token=s3cret-push-token', { message: { data, messageId: '1' } })
    assert.equal(r.status, 200)
    assert.equal(r.body.test, true)
    // Another app's message is acknowledged and ignored.
    const other = Buffer.from(JSON.stringify({ packageName: 'com.other.app', subscriptionNotification: { notificationType: 2, purchaseToken: 't' } })).toString('base64')
    assert.equal((await post(app.url, '/api/payments/google/rtdn?token=s3cret-push-token', { message: { data: other } })).body.ignored, 'other_package')
  } finally {
    process.env.GOOGLE_PLAY_RTDN_TOKEN = ''
    await app.close()
  }
})

test('GET /api/payments/pricing names the Google Play product of each pack', async () => {
  const { startApp, get } = await import('./helpers.mjs')
  const app = await startApp()
  try {
    const r = await get(app.url, '/api/payments/pricing')
    assert.equal(r.status, 200)
    assert.ok(r.body.options.every((o) => typeof o.playProductId === 'string'))
    assert.equal(r.body.play.enabled, false) // no service account in tests
    assert.equal(r.body.play.states.length, 36)
  } finally {
    await app.close()
  }
})
