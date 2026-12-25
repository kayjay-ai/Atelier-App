import { startApp, post, get, routeList } from './helpers.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

// The API's public surface. Adding or removing a route should be a deliberate
// change to this list (the deployed apps call these paths).
const APP_DATA_ROUTES = [
  'GET /api/me/profile', 'PATCH /api/me/profile', 'POST /api/me/photo', 'GET /api/me/photo', 'GET /api/me/history',
  'POST /api/me/history/tryon', 'POST /api/me/history/results', 'DELETE /api/me/history/:id', 'GET /api/me/purchases',
  'GET /api/account', 'GET /api/store/folders', 'GET /api/store/folders/:id', 'POST /api/store/folders', 'PATCH /api/store/folders/:id',
  'POST /api/store/folder-photo', 'DELETE /api/store/folders/:id', 'POST /api/store/folders/:id/delete-photos',
  'GET /api/store/folders/:id/results', 'POST /api/store/results', 'PATCH /api/store/results/:id',
  'DELETE /api/store/folders/:folderId/results/:id', 'GET /api/store/results/:id/link', 'GET /api/store/image',
  'GET /api/store/invoices', 'POST /api/store/logo', 'DELETE /api/store/logo', 'POST /api/store/device/register', 'POST /api/store/device/heartbeat',
]

const ROUTES = [
  'POST /api/payments/webhook', 'GET /', 'GET /api/health', 'GET /health', 'GET /api/app/version',
  'GET /api/credits', 'GET /api/membership', 'POST /api/membership/controls', 'POST /api/events', 'POST /api/auth/account-type', 'POST /api/auth/password-reset', 'POST /api/account/photos/delete', 'POST /api/account/consent', 'POST /api/account/delete',
  'GET /api/payments/pricing', 'POST /api/payments/create', 'GET /api/payments/status/:orderId',
  'POST /api/embed/session', 'POST /api/embed/refresh', 'GET /api/embed/me', 'GET /api/embed/config',
  'GET /api/embed/history', 'POST /api/embed/history', 'GET /api/partner/users/:externalUserId/history',
  'POST /api/b2b/session', 'POST /api/b2b/notice/:id/dismiss', 'GET /api/b2b/notifications', 'GET /api/b2b/notifications/unread-count',
  'PATCH /api/b2b/notifications/:id', 'POST /api/b2b/notifications/read-all', 'GET /api/b2b/billing', 'POST /api/b2b/billing/controls', 'POST /api/b2b/payments', 'POST /api/b2b/autopay',
  'GET /api/b2b/payments/:orderId', 'GET /legal/b2b-terms', 'GET /pay/b2b/checkout', 'GET /pay/b2b/return',
  'POST /api/jobs/daily', 'POST /api/admin/notify', 'POST /api/admin/owner-notify',
  'GET /api/admin/tickets', 'GET /api/admin/tickets/:id', 'PATCH /api/admin/tickets/:id', 'POST /api/admin/tickets/:id/reply',
  // Prompt tests for the admin portal's prompt editor (lib/promptTest.mjs)
  'POST /api/admin/prompt-test', 'GET /api/admin/prompt-tests/:id',
  // Raise a ticket (routes/support.mjs)
  'POST /api/support/tickets',
  // The Android app sends people to the website to pay (lib/payLink.mjs)
  'POST /api/pay/link', 'GET /api/pay/session',
  // Google Play Billing in the Android app (lib/playBilling.mjs)
  'POST /api/payments/play/verify', 'POST /api/payments/google/rtdn', 'POST /api/b2b/play/prepare', 'POST /api/b2b/play/verify',
  // Owner portal + the store manager's invite link (routes/owner.mjs)
  'POST /api/owner/account/delete/code', 'POST /api/owner/account/delete', 'POST /api/owner/activate/verify', 'POST /api/owner/forgot', 'POST /api/owner/otp/resend', 'POST /api/owner/otp/confirm',
  'POST /api/owner/token/status', 'POST /api/owner/password', 'POST /api/owner/login', 'POST /api/owner/logout',
  'GET /api/owner/me', 'GET /api/owner/dashboard/summary', 'GET /api/owner/stores', 'GET /api/owner/stores/:id',
  'POST /api/owner/stores', 'POST /api/owner/stores/:id/invite/resend', 'GET /api/owner/stores/:id/invite/link',
  'PATCH /api/owner/stores/:id/invite', 'DELETE /api/owner/stores/:id/invite', 'DELETE /api/owner/stores/:id',
  'POST /api/owner/stores/:id/deactivate', 'POST /api/owner/stores/:id/plan', 'POST /api/owner/stores/pause-all', 'POST /api/owner/stores/:id/remove', 'GET /api/owner/profile', 'POST /api/owner/logo', 'DELETE /api/owner/logo', 'PATCH /api/owner/profile',
  'POST /api/owner/profile/code', 'POST /api/owner/profile/password/code', 'POST /api/owner/profile/password', 'POST /api/owner/terms/accept', 'GET /api/owner/sessions', 'DELETE /api/owner/sessions',
  'GET /api/owner/notifications', 'GET /api/owner/notifications/unread-count', 'POST /api/owner/notifications/read-all',
  'PATCH /api/owner/notifications/:id', 'DELETE /api/owner/notifications/:id',
  'GET /api/invites/:token', 'POST /api/invites/:token/code', 'POST /api/invites/:token/accept',
  'POST /api/style', 'POST /api/color', 'POST /api/size', 'POST /api/verdict', 'POST /api/palette', 'POST /api/safety/check',
  'POST /api/garment/from-url', 'POST /api/tryon', 'GET /api/tryon/result/:requestId', 'POST /api/ai/report',
  // Sign-in on Cognito (routes/auth.mjs) and signed photo links (routes/files.mjs)
  'POST /api/auth/sign-up', 'POST /api/auth/verify', 'POST /api/auth/resend', 'POST /api/auth/sign-in', 'POST /api/auth/refresh',
  'POST /api/auth/sign-out', 'POST /api/auth/recovery/check', 'POST /api/auth/recovery/complete', 'GET /f/:token',
  'GET /api/auth/options', 'GET /api/auth/google/start', 'GET /api/auth/google/callback', 'GET /api/auth/google/signed-out', 'POST /api/auth/google/finish',
  // What the app read and wrote in the database directly (routes/appData.mjs)
  ...APP_DATA_ROUTES,
]



test('serves exactly the expected routes', async () => {
  assert.deepEqual((await routeList()).sort(), [...ROUTES].sort())
})

let app
before(async () => { app = await startApp() })
after(async () => { await app.close() })

test('no route crashes on an empty, unauthenticated request', async () => {
  for (const r of ROUTES) {
    const [method, rawPath] = r.split(' ')
    if (rawPath === '/api/garment/from-url') continue // would fetch a URL
    const path = rawPath.replace(/:[A-Za-z]+/g, 'x')
    const res = method === 'GET' ? await get(app.url, path) : await post(app.url, path, {})
    assert.ok(res.status < 500, `${r} → ${res.status} ${JSON.stringify(res.body)}`)
  }
})

test('the app data routes refuse a request without a sign-in', async () => {
  for (const r of APP_DATA_ROUTES) {
    const [method, rawPath] = r.split(' ')
    const res = await fetch(app.url + rawPath.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000'), {
      method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}',
    })
    assert.equal(res.status, 401, `${r} → ${res.status}`)
  }
})

test('a forged or expired photo link is refused', async () => {
  const { fileLink } = await import('../lib/objectStore.mjs')
  const good = fileLink('user-photos/u/reference.jpg', 600).split('/f/')[1]
  const [payload, sig] = good.split('.')
  const forged = `${Buffer.from(JSON.stringify({ k: 'user-photos/other/reference.jpg', e: 9_999_999_999 })).toString('base64url')}.${sig}`
  assert.equal((await get(app.url, `/f/${forged}`)).status, 404)
  assert.equal((await get(app.url, `/f/${payload}.${sig.slice(0, -2)}xx`)).status, 404)
  const { keyFromLink } = await import('../lib/objectStore.mjs')
  assert.equal(keyFromLink(good), 'user-photos/u/reference.jpg')
})

test('health', async () => {
  const r = await get(app.url, '/api/health')
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
})

test('terms page is served', async () => {
  const res = await fetch(`${app.url}/legal/b2b-terms`)
  assert.equal(res.status, 200)
  assert.match(await res.text(), /<html/i)
})

test('malformed JSON gets a JSON 400', async () => {
  const res = await fetch(`${app.url}/api/style`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' })
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error, 'Malformed JSON body.')
})

test('webhook rejects an unsigned call', async () => {
  const res = await fetch(`${app.url}/api/payments/webhook`, { method: 'POST', body: '{}' })
  assert.equal(res.status, 401)
})

test('signed-in-only routes refuse anonymous callers', async () => {
  assert.equal((await get(app.url, '/api/b2b/billing')).status, 401)
  assert.equal((await post(app.url, '/api/b2b/session', {})).status, 401)
  assert.equal((await post(app.url, '/api/account/delete', {})).status, 401)
  assert.equal((await post(app.url, '/api/account/photos/delete', {})).status, 401, 'delete my photos needs a sign-in')
  assert.equal((await post(app.url, '/api/account/consent', { adult: true, accept: true })).status, 401, 'consent needs a sign-in')
  assert.equal((await post(app.url, '/api/ai/report', { feature: 'tryon', reason: 'offensive' })).status, 401, 'reporting an AI result needs a sign-in')
})

test('Google sign-in: off without COGNITO_DOMAIN, only back to the app or web app, needs its cookie and secret', async () => {
  assert.deepEqual((await get(app.url, '/api/auth/options')).body, { google: false })
  const start = (q) => fetch(`${app.url}/api/auth/google/start?${new URLSearchParams(q)}`, { redirect: 'manual' })
  const challenge = 'a'.repeat(43)
  assert.equal((await start({ to: 'https://evil.example/auth', challenge })).status, 400, 'no open redirect')
  assert.equal((await start({ to: 'atelier://elsewhere', challenge })).status, 400)
  const off = await start({ to: 'atelier://auth', challenge })
  assert.equal(off.status, 302)
  assert.match(off.headers.get('location'), /^atelier:\/\/auth#google_error=auth_unavailable&message=/)
  const noChallenge = await start({ to: 'atelier://auth' })
  assert.match(noChallenge.headers.get('location'), /#google_error=google_failed/)
  const cb = await fetch(`${app.url}/api/auth/google/callback?code=x&state=y`, { redirect: 'manual' })
  assert.equal(cb.status, 400, 'no flow cookie: no redirect anywhere')
  const fin = await post(app.url, '/api/auth/google/finish', { handoff: 'nope', verifier: 'x' })
  assert.equal(fin.status, 400)
  assert.equal(fin.body.code, 'google_failed')
})

test('Google sign-in: started on another API address, it moves to the public one before setting its cookie', async () => {
  const was = { API_PUBLIC_URL: process.env.API_PUBLIC_URL, COGNITO_DOMAIN: process.env.COGNITO_DOMAIN, COGNITO_USER_POOL_ID: process.env.COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID: process.env.COGNITO_CLIENT_ID }
  const q = { to: 'atelier://auth', challenge: 'a'.repeat(43) }
  const start = (extra = {}) => fetch(`${app.url}/api/auth/google/start?${new URLSearchParams({ ...q, ...extra })}`, { redirect: 'manual' })
  try {
    Object.assign(process.env, { COGNITO_DOMAIN: 'login.example.com', COGNITO_USER_POOL_ID: 'ap-south-1_test', COGNITO_CLIENT_ID: 'client' })
    process.env.API_PUBLIC_URL = 'https://api.example.com'
    const other = await start()
    assert.equal(other.status, 302)
    assert.equal(other.headers.get('set-cookie'), null, 'no cookie on an address Google does not come back to')
    const next = new URL(other.headers.get('location'))
    assert.equal(next.origin + next.pathname, 'https://api.example.com/api/auth/google/start')
    assert.equal(next.searchParams.get('to'), q.to)
    assert.equal(next.searchParams.get('challenge'), q.challenge)
    // Never more than one move, even if the Host header doesn't match afterwards.
    assert.match((await start({ moved: '1' })).headers.get('location'), /^https:\/\/login\.example\.com\//)
    process.env.API_PUBLIC_URL = app.url
    const same = await start()
    assert.match(same.headers.get('location'), /^https:\/\/login\.example\.com\//, 'already on the public address: straight to sign-in')
    assert.match(same.headers.get('set-cookie'), /^atelier_google=/)
  } finally {
    for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})

test('Google sign-in: a code Cognito refuses means a new Cognito session, then Google again, at most twice', async () => {
  const keys = ['API_PUBLIC_URL', 'COGNITO_DOMAIN', 'COGNITO_USER_POOL_ID', 'COGNITO_CLIENT_ID']
  const was = keys.map((k) => [k, process.env[k]])
  const realFetch = globalThis.fetch
  let exchanges = 0
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://login.example.com/oauth2/token')) return realFetch(url, init)
    exchanges++
    return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
  }
  const go = (path, cookie) => realFetch(`${app.url}/api/auth/google/${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} })
  const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0]
  try {
    Object.assign(process.env, { API_PUBLIC_URL: app.url, COGNITO_DOMAIN: 'login.example.com', COGNITO_USER_POOL_ID: 'ap-south-1_test', COGNITO_CLIENT_ID: 'client' })
    assert.equal((await go('signed-out')).status, 400, 'no flow cookie')
    let r = await go(`start?${new URLSearchParams({ to: 'atelier://auth', challenge: 'a'.repeat(43) })}`)
    for (let round = 1; round <= 2; round++) {
      const cookie = cookieOf(r)
      const state = new URL(round === 1 ? r.headers.get('location') : (await go('signed-out', cookie)).headers.get('location')).searchParams.get('state')
      r = await go(`callback?${new URLSearchParams({ code: 'stale', state })}`, cookie)
      const out = new URL(r.headers.get('location'))
      assert.equal(out.origin + out.pathname, 'https://login.example.com/logout')
      assert.equal(out.searchParams.get('logout_uri'), `${app.url}/api/auth/google/signed-out`)
      const next = new URL((await go('signed-out', cookieOf(r))).headers.get('location'))
      assert.equal(next.pathname, '/oauth2/authorize')
      assert.equal(next.searchParams.get('identity_provider'), 'Google')
      assert.notEqual(next.searchParams.get('state'), state, 'a new state each round')
    }
    const cookie = cookieOf(r)
    const last = new URL((await go('signed-out', cookie)).headers.get('location')).searchParams.get('state')
    const end = await go(`callback?${new URLSearchParams({ code: 'stale', state: last })}`, cookie)
    assert.match(end.headers.get('location'), /^atelier:\/\/auth#google_error=google_failed/, 'then it stops')
    assert.equal(exchanges, 3)
  } finally {
    globalThis.fetch = realFetch
    for (const [k, v] of was) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})

test('Google sign-in: the handoff works only with the app secret, once', async () => {
  const crypto = await import('node:crypto')
  const { seal } = await import('../lib/auth.mjs')
  const verifier = 'v'.repeat(43)
  const ac = crypto.createHash('sha256').update(verifier).digest('base64url')
  const handoff = seal({ rt: 'refresh', ac, exp: Date.now() + 60_000 })
  assert.equal((await post(app.url, '/api/auth/google/finish', { handoff, verifier: 'w'.repeat(43) })).status, 400, 'wrong secret')
  // Right secret: it gets as far as the refresh, which needs Cognito (not configured here).
  assert.equal((await post(app.url, '/api/auth/google/finish', { handoff, verifier })).status, 503)
  assert.equal((await post(app.url, '/api/auth/google/finish', { handoff, verifier })).status, 400, 'used once')
  const old = seal({ rt: 'refresh', ac, exp: Date.now() - 1 })
  assert.equal((await post(app.url, '/api/auth/google/finish', { handoff: old, verifier })).status, 400, 'expired')
})

test('password reset checks the email, then needs the database', async () => {
  assert.equal((await post(app.url, '/api/auth/password-reset', { email: 'not-an-email' })).status, 400)
  const r = await post(app.url, '/api/auth/password-reset', { email: 'someone@example.com' })
  assert.equal(r.status, 503)
})
