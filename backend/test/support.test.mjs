import { startApp, post, get } from './helpers.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const { parseTicketInput, createTicket, replyToTicket, ticketRef, MESSAGE_MAX } = await import('../lib/support.mjs')

const EMAIL_KEYS = ['RESEND_API_KEY', 'NOTIFY_FROM_EMAIL', 'SMTP_USER', 'SMTP_PASS', 'NOTIFY_REPLY_TO', 'SUPPORT_TICKETS_EMAIL', 'NODE_ENV']

/** Run `fn` with exactly these email settings and Resend answering 200; returns the emails Resend got. */
async function withResend(env, fn) {
  const saved = Object.fromEntries(EMAIL_KEYS.map((k) => [k, process.env[k]]))
  const savedFetch = globalThis.fetch
  for (const k of EMAIL_KEYS) delete process.env[k]
  Object.assign(process.env, env)
  const sent = []
  globalThis.fetch = async (_url, init) => { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }) }
  try {
    await fn(sent)
  } finally {
    for (const k of EMAIL_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    globalThis.fetch = savedFetch
  }
}

/** A stand-in for serviceDb(): `answer(query)` gives each query's { data, error }; every query is kept in `calls`. */
function fakeDb(answer) {
  const calls = []
  return {
    calls,
    from(table) {
      const q = { table, action: 'select', values: null, filters: [] }
      const chain = {
        select() { return chain },
        insert(v) { q.action = 'insert'; q.values = v; return chain },
        update(v) { q.action = 'update'; q.values = v; return chain },
        eq(c, v) { q.filters.push([c, v]); return chain },
        order() { return chain }, range() { return chain }, single() { return chain }, maybeSingle() { return chain },
        then(resolve, reject) { calls.push(q); return Promise.resolve(answer(q)).then(resolve, reject) },
      }
      return chain
    },
  }
}

const TICKET_ID = '00000000-0000-4000-8000-000000000001'
const USER = { id: '00000000-0000-4000-8000-0000000000aa', email: 'asha@example.com' }

test('a ticket needs a topic, a subject and a message; the rest is tidied', () => {
  assert.equal(parseTicketInput({}).field, 'category')
  assert.equal(parseTicketInput({ category: 'nope', subject: 'Hi there', message: 'long enough text' }).field, 'category')
  assert.equal(parseTicketInput({ category: 'problem', subject: ' ', message: 'long enough text' }).field, 'subject')
  assert.equal(parseTicketInput({ category: 'problem', subject: 'Try-on', message: 'short' }).field, 'message')

  const { value } = parseTicketInput({
    category: 'payment', subject: '  Paid   but\nno credits ', message: `Line one\r\nLine two\u0007${'x'.repeat(MESSAGE_MAX)}`,
    platform: 'android 34', appVersion: '1.2.0',
  })
  assert.equal(value.subject, 'Paid but no credits')
  assert.ok(value.message.startsWith('Line one\nLine two'))
  assert.ok(!value.message.includes('\u0007'))
  assert.equal(value.message.length, MESSAGE_MAX)
  assert.equal(value.platform, 'android 34')
  assert.equal(value.appVersion, '1.2.0')
  assert.equal(parseTicketInput({ category: 'other', subject: 'Hello', message: 'long enough text', platform: '<script>' }).value.platform, null)
})

test('raising a ticket saves it, confirms to the person and tells the support inbox', async () => {
  await withResend({ RESEND_API_KEY: 're_x', NOTIFY_FROM_EMAIL: 'no-reply@brand.com', SUPPORT_TICKETS_EMAIL: 'help@brand.com' }, async (sent) => {
    const db = fakeDb((q) => q.action === 'insert'
      ? { data: { id: TICKET_ID, number: 1001, status: 'open', created_at: '2026-12-23T10:00:00Z' }, error: null }
      : { data: null, error: null })
    const input = parseTicketInput({ category: 'problem', subject: 'Try-on stuck', message: 'It keeps loading forever.' }).value
    const r = await createTicket(db, { user: USER, source: 'store', companyId: null, storeId: 'TEST01MUM', input })

    assert.equal(r.ticket.ref, 'ATL-1001')
    assert.equal(r.confirmationEmail, 'sent')
    const insert = db.calls.find((c) => c.action === 'insert')
    assert.equal(insert.values.source, 'store')
    assert.equal(insert.values.store_id, 'TEST01MUM')
    assert.equal(insert.values.email, USER.email)
    assert.deepEqual(db.calls.find((c) => c.action === 'update').values, { confirmation_email: 'sent' })

    const [confirmation, notice] = sent
    assert.deepEqual(confirmation.to, [USER.email])
    assert.equal(confirmation.reply_to, 'help@brand.com')
    assert.match(confirmation.subject, /ATL-1001/)
    assert.match(confirmation.text, /It keeps loading forever\./)
    assert.deepEqual(notice.to, ['help@brand.com'])
    assert.equal(notice.reply_to, USER.email, 'a reply from the inbox goes to the person')
    assert.equal(notice.subject, '[ATL-1001] Try-on stuck')
    assert.match(notice.text, /Store app \(store TEST01MUM\)/)
  })
})

test('a reply is emailed, then saved, and moves an open ticket to in progress', async () => {
  await withResend({ RESEND_API_KEY: 're_x', NOTIFY_FROM_EMAIL: 'no-reply@brand.com', SUPPORT_TICKETS_EMAIL: 'help@brand.com' }, async (sent) => {
    const ticket = { id: TICKET_ID, number: 1001, email: USER.email, subject: 'Try-on stuck', status: 'open' }
    const db = fakeDb((q) => {
      if (q.table === 'support_tickets' && q.action === 'select') return { data: ticket, error: null }
      if (q.table === 'support_ticket_messages' && q.action === 'select') return { data: [], error: null }
      if (q.action === 'insert') return { data: { id: 'm1', author: 'support', body: q.values.body }, error: null }
      return { data: { ...ticket, ...q.values }, error: null }
    })
    const r = await replyToTicket(db, TICKET_ID, { message: 'Please update the app and try again.', sentBy: 'vedant' })

    assert.equal(r.emailStatus, 'sent')
    assert.equal(r.saved, true)
    assert.equal(r.ticket.status, 'in_progress')
    assert.equal(r.ticket.ref, ticketRef(1001))
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0].to, [USER.email])
    assert.equal(sent[0].reply_to, 'help@brand.com')
    assert.equal(sent[0].subject, 'Re: Try-on stuck [ATL-1001]')
    const insert = db.calls.find((c) => c.action === 'insert')
    assert.equal(insert.values.sent_by, 'vedant')
    const update = db.calls.find((c) => c.action === 'update')
    assert.equal(update.values.status, 'in_progress')
    assert.ok(update.values.last_reply_at)
  })
})

test('a reply that could not be emailed is not saved', async () => {
  await withResend({ NODE_ENV: 'production' }, async (sent) => {
    const db = fakeDb((q) => q.action === 'select' && q.table === 'support_tickets'
      ? { data: { id: TICKET_ID, number: 1001, email: USER.email, subject: 'x', status: 'open' }, error: null }
      : { data: [], error: null })
    const r = await replyToTicket(db, TICKET_ID, { message: 'Hello' })
    assert.equal(r.emailStatus, 'skipped')
    assert.equal(sent.length, 0)
    assert.ok(!db.calls.some((c) => c.action === 'insert' || c.action === 'update'))
  })
})

let app
before(async () => { app = await startApp() })
after(async () => { await app.close() })

test('raising a ticket needs a sign-in; the admin ticket routes need the admin secret', async () => {
  assert.equal((await post(app.url, '/api/support/tickets', { category: 'problem', subject: 'Hi there', message: 'long enough text' })).status, 401)
  assert.equal((await get(app.url, '/api/admin/tickets')).status, 401)
  assert.equal((await get(app.url, `/api/admin/tickets/${TICKET_ID}`)).status, 401)
  assert.equal((await post(app.url, `/api/admin/tickets/${TICKET_ID}/reply`, { message: 'Hi' })).status, 401)
  const patch = await fetch(`${app.url}/api/admin/tickets/${TICKET_ID}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'resolved' }),
  })
  assert.equal(patch.status, 401)
})

test('with the admin secret but no database, the ticket routes answer 503', async () => {
  const saved = process.env.ADMIN_API_SECRET
  process.env.ADMIN_API_SECRET = 'test-admin-secret'
  try {
    const h = { 'x-admin-secret': 'test-admin-secret' }
    assert.equal((await get(app.url, '/api/admin/tickets', h)).status, 503)
    assert.equal((await post(app.url, `/api/admin/tickets/${TICKET_ID}/reply`, { message: 'Hi' }, h)).status, 503)
  } finally {
    if (saved === undefined) delete process.env.ADMIN_API_SECRET
    else process.env.ADMIN_API_SECRET = saved
  }
})

test('a ticket from the owner portal is shown as Company admin in the team notice', async () => {
  await withResend({ RESEND_API_KEY: 're_x', NOTIFY_FROM_EMAIL: 'no-reply@brand.com', SUPPORT_TICKETS_EMAIL: 'help@brand.com' }, async (sent) => {
    const db = fakeDb((q) => q.action === 'insert'
      ? { data: { id: TICKET_ID, number: 1002, status: 'open', created_at: '2026-12-23T10:00:00Z' }, error: null }
      : { data: null, error: null })
    const input = parseTicketInput({ category: 'account', subject: 'Change my email', message: 'Please move my login email.' }).value
    await createTicket(db, { user: USER, source: 'owner', companyId: '00000000-0000-4000-8000-0000000000cc', input })
    assert.match(sent[1].text, /Where: Company admin \(company 00000000-0000-4000-8000-0000000000cc\)/)
    assert.doesNotMatch(sent[1].text, /owner/i)
  })
})

test('after 10 wrong admin secrets from one IP, even the right one is refused for a while', async () => {
  const saved = process.env.ADMIN_API_SECRET
  process.env.ADMIN_API_SECRET = 'test-admin-secret'
  try {
    // The proxy's (right-most) X-Forwarded-For entry is the IP, so this test has one of its own.
    const ip = { 'x-forwarded-for': '203.0.113.77' }
    for (let i = 0; i < 10; i++) {
      assert.equal((await get(app.url, '/api/admin/tickets', { ...ip, 'x-admin-secret': `wrong-${i}` })).status, 401)
    }
    assert.equal((await get(app.url, '/api/admin/tickets', { ...ip, 'x-admin-secret': 'test-admin-secret' })).status, 429)
    assert.equal((await post(app.url, '/api/admin/notify', {}, { ...ip, 'x-admin-secret': 'test-admin-secret' })).status, 429)
    // Another IP with the right secret is not affected (503: no database in tests).
    assert.equal((await get(app.url, '/api/admin/tickets', { 'x-forwarded-for': '203.0.113.78', 'x-admin-secret': 'test-admin-secret' })).status, 503)
  } finally {
    if (saved === undefined) delete process.env.ADMIN_API_SECRET
    else process.env.ADMIN_API_SECRET = saved
  }
})
