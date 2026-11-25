import { startApp, post, get } from './helpers.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

// The protections in front of the paid and sensitive routes. A database is
// "configured" here (an address nothing listens on), so the server applies its
// sign-in rules; no request reaches a real database, Gemini or Cashfree.
const NO_DB = 'http://127.0.0.1:9'
const IMG = 'data:image/jpeg;base64,AAAA'
const MEASUREMENTS = { heightCm: 170, weightKg: 65, chestIn: 36, waistIn: 30, hipIn: 38, fitPreference: 'true-to-size' }

let app
const withDb = () => { process.env.SUPABASE_URL = NO_DB; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key' }
const withoutDb = () => { process.env.SUPABASE_URL = ''; process.env.SUPABASE_SERVICE_ROLE_KEY = '' }
before(async () => { withDb(); app = await startApp() })
after(async () => { withoutDb(); await app.close() })

const { isPrivateIP, assertPublicUrl } = await import('../lib/safeFetch.mjs')
const { signJwt, verifyJwt } = await import('../lib/jwt.mjs')
const { mintSession } = await import('../lib/embedSession.mjs')
const { allow } = await import('../lib/rateLimit.mjs')

test('anonymous AI calls are refused before anything is charged or fetched', async () => {
  const calls = [
    ['/api/tryon', { userPhotoBase64: IMG, garmentImageBase64: IMG }],
    ['/api/tryon', { userPhotoBase64: IMG, garmentImageUrl: 'http://169.254.169.254/latest/meta-data/' }],
    ['/api/style', { photoBase64: IMG }],
    ['/api/color', { photoBase64: IMG }],
    ['/api/size', { measurements: MEASUREMENTS, garmentImageBase64: IMG }],
    ['/api/verdict', { garmentImageBase64: IMG }],
    ['/api/safety/check', { name: 'Wool coat', imageBase64: IMG }],
  ]
  for (const [path, body] of calls) {
    const r = await post(app.url, path, body)
    assert.equal(r.status, 401, path)
    assert.equal(r.body.error.type, 'SignInRequired', path)
    assert.equal(r.body.retryable, false, path)
  }
  const link = await post(app.url, '/api/garment/from-url', { url: 'https://example.com/product' })
  assert.equal(link.status, 401)
  // The free keyword screen still answers without a sign-in.
  assert.equal((await post(app.url, '/api/safety/check', { name: 'Red bikini' })).body.safe, false)
})

test('a companyId in the body without an embed session is refused', async () => {
  for (const path of ['/api/tryon', '/api/style']) {
    const r = await post(app.url, path, { companyId: 'verve', guestId: 'anyone', userPhotoBase64: IMG, garmentImageBase64: IMG, photoBase64: IMG })
    assert.equal(r.status, 401, path)
    assert.equal(r.body.error.type, 'InvalidSession', path)
  }
})

test('a verified embed session pays from its own partner, and must match a named one', async () => {
  const token = mintSession({ atelierUserId: '00000000-0000-4000-8000-000000000001', clientId: 'demo', externalUserId: 'shopper-1' })
  const mismatch = await post(app.url, '/api/style', { companyId: 'verve', photoBase64: IMG }, { 'X-Embed-Session': token })
  assert.equal(mismatch.status, 403)
  assert.equal(mismatch.body.error.type, 'ClientMismatch')
  // The partner's credits are checked (the unreachable database answers 503): the partner path, not a free call.
  const charged = await post(app.url, '/api/style', { photoBase64: IMG }, { 'X-Embed-Session': token })
  assert.equal(charged.status, 503)
  assert.equal(charged.body.error.type, 'CreditCheckFailed')
  // A forged session is not a session.
  const forged = signJwt({ sub: 'x', cid: 'demo', ext: 'y', kind: 'embed' }, 'not-the-server-key-at-all-0123456789')
  const r = await post(app.url, '/api/style', { companyId: 'demo', photoBase64: IMG }, { 'X-Embed-Session': forged })
  assert.equal(r.status, 401)
})

test('events need a sign-in; partner balances are not readable by naming a partner', async () => {
  assert.equal((await post(app.url, '/api/events', { event: 'garment_added' })).status, 401)
  const credits = await get(app.url, '/api/credits?companyId=verve')
  assert.equal(credits.status, 200)
  assert.equal(credits.body.enabled, false)
  assert.equal(credits.body.companyRemaining, null)
})

test('large bodies only on the photo routes; JSON errors and headers', async () => {
  const big = 'x'.repeat(2 * 1024 * 1024)
  const small = await post(app.url, '/api/events', { event: 'garment_added', metadata: { big } })
  assert.equal(small.status, 413)
  const photo = await post(app.url, '/api/style', { photoBase64: `data:image/jpeg;base64,${big}` })
  assert.equal(photo.status, 401, 'a photo route accepts the body (and then wants a sign-in)')
  const res = await fetch(`${app.url}/api/health`)
  assert.equal(res.headers.get('x-powered-by'), null)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(res.headers.get('x-frame-options'), 'DENY')
})

test('AI calls are limited per caller', async () => {
  withoutDb() // local-development rules: anonymous callers are allowed, keyed by IP
  try {
    let limited = null
    for (let i = 0; i < 125 && !limited; i++) {
      const r = await post(app.url, '/api/safety/check', { name: 'Wool coat', imageBase64: IMG })
      if (r.status === 429) limited = r
    }
    assert.ok(limited, 'the 121st safety check in 10 minutes is refused')
    assert.equal(limited.body.error.type, 'RateLimited')
    assert.equal(limited.body.retryable, true)
  } finally {
    withDb()
  }
})

test('in production, embeds stay off without ATELIER_EMBED_SECRET', async () => {
  const saved = { env: process.env.NODE_ENV, secret: process.env.ATELIER_EMBED_SECRET }
  process.env.NODE_ENV = 'production'
  process.env.ATELIER_EMBED_SECRET = ''
  try {
    const r = await post(app.url, '/api/embed/session', { token: 'a.b.c' })
    assert.equal(r.status, 503)
    assert.equal(r.body.error, 'embed_off')
    assert.throws(() => mintSession({ atelierUserId: 'a', clientId: 'demo', externalUserId: 'b' }))
  } finally {
    process.env.NODE_ENV = saved.env
    process.env.ATELIER_EMBED_SECRET = saved.secret ?? ''
  }
})

test('link fetcher: private addresses in every spelling are refused', () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:0:a9fe:a9fe',
    '::127.0.0.1', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1', '2001::1', 'fe80::1%eth0', 'fd00::1', 'fec0::1', 'ff02::1',
    '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::', 'not-an-ip']) {
    assert.equal(isPrivateIP(ip), true, ip)
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '142.250.183.14']) assert.equal(isPrivateIP(ip), false, ip)
  for (const url of ['http://[::ffff:127.0.0.1]:8787/', 'http://2130706433/', 'http://0x7f.1/', 'file:///etc/passwd',
    'http://user:pw@example.com/', 'http://example.com:22/', 'http://localhost/', 'http://metadata.google.internal/']) {
    assert.throws(() => assertPublicUrl(url), url)
  }
  assert.doesNotThrow(() => assertPublicUrl('https://www.example.com/p/123'))
})

test('partner tokens must be short-lived even without iat, and need a real key', () => {
  const key = 'a-partner-shared-secret-0123456789'
  const now = Math.floor(Date.now() / 1000)
  // Hand-made token with a 1-hour exp and no iat.
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const head = b64({ alg: 'HS256', typ: 'JWT' })
  const body = b64({ client_id: 'demo', exp: now + 3600 })
  const crypto = globalThis.crypto
  assert.ok(crypto)
  return import('crypto').then(({ createHmac }) => {
    const sig = createHmac('sha256', key).update(`${head}.${body}`).digest('base64url')
    assert.throws(() => verifyJwt(`${head}.${body}.${sig}`, key, { maxLifetimeSec: 300 }), /lifetime/)
    assert.doesNotThrow(() => verifyJwt(signJwt({ a: 1 }, key, { expiresInSec: 120 }), key, { maxLifetimeSec: 300 }))
    assert.throws(() => verifyJwt(signJwt({ a: 1 }, key), '', {}), /signing key/)
  })
})

test('rate limits survive a flood of new keys', () => {
  for (let i = 0; i < 3; i++) allow('flood-test', 'victim', 3, 60_000)
  assert.equal(allow('flood-test', 'victim', 3, 60_000), false)
  for (let i = 0; i < 60_000; i++) allow('flood-test', `junk-${i}`, 3, 60_000)
  assert.equal(allow('flood-test', 'victim', 3, 60_000), false, 'still limited after 60k other keys')
})
