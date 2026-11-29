import { startApp, post, get } from './helpers.mjs'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'

const { noticesToItems, STORE_CATEGORIES } = await import('../lib/storeNotify.mjs')

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const row = (n, template, extra = {}) => ({
  id: id(n), template, trigger: 'auto', subject: `subject ${n}`, body: `body ${n}`,
  sent_at: new Date(Date.UTC(2026, 10, 30 - n)).toISOString(), opened_at: null, ...extra,
})

test('Atelier messages: the newest of each automatic reminder, every admin message', () => {
  // Newest first, as the query returns them.
  const items = noticesToItems([
    row(1, 'low_credits'), row(2, 'low_credits'), row(3, 'out_of_credits'),
    row(4, 'custom', { trigger: 'manual', subject: 'Diwali hours' }), row(5, 'custom', { trigger: 'manual' }),
    row(6, 'plan_ending'), row(7, 'plan_ending'), row(8, 'low_credits', { trigger: 'manual' }),
  ])
  // Their ids carry "n_", so the API knows to mark them read in public.notifications.
  assert.ok(items.every((i) => i.id.startsWith('n_')))
  assert.deepEqual(items.map((i) => i.id.slice(2)), [id(1), id(3), id(4), id(5), id(6), id(8)])
})

test('Atelier messages: categories, titles, links and read state', () => {
  const [low, admin, offer] = noticesToItems([
    row(1, 'low_credits', { opened_at: '2026-11-29T10:00:00Z' }),
    row(2, 'custom', { trigger: 'manual', subject: 'Diwali hours', body: 'Open till 10 pm.' }),
    row(3, 'upgrade_offer'),
  ])
  assert.equal(low.id, `n_${id(1)}`)
  assert.equal(low.category, 'credits')
  assert.equal(low.title, 'Credits running low')
  assert.deepEqual(low.link, { screen: 'plan' })
  assert.equal(low.read, true)
  assert.equal(admin.category, 'messages')
  assert.equal(admin.title, 'Diwali hours')
  assert.equal(admin.body, 'Open till 10 pm.')
  assert.equal(admin.link, null)
  assert.equal(admin.read, false)
  assert.equal(offer.category, 'messages')
  assert.deepEqual(offer.link, { screen: 'plan' })
  for (const i of [low, admin, offer]) assert.ok(STORE_CATEGORIES.includes(i.category))
})

test('Atelier messages: an empty message is left out', () => {
  assert.deepEqual(noticesToItems([row(1, 'custom', { trigger: 'manual', subject: null, body: null })]), [])
})

let app
before(async () => { app = await startApp() })
after(async () => { await app.close() })

test('store notification routes refuse anyone who is not signed in', async () => {
  assert.equal((await get(app.url, '/api/b2b/notifications')).status, 401)
  assert.equal((await get(app.url, '/api/b2b/notifications/unread-count')).status, 401)
  assert.equal((await post(app.url, '/api/b2b/notifications/read-all', {})).status, 401)
  const patch = await fetch(`${app.url}/api/b2b/notifications/${id(1)}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ read: true }),
  })
  assert.equal(patch.status, 401)
})
