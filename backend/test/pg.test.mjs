import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compileForTest, parseSelect } from '../lib/pg.mjs'

// lib/pg.mjs turns the supabase-js style calls the code makes into SQL.

test('filters, or() text, order and limit compile to parameterised SQL', async () => {
  const q = await compileForTest((db) => db.from('b2b_payments').select('order_id, status')
    .eq('status', 'created').not('autopay_subscription_id', 'is', null).in('store_id', ['A', 'B'])
    .or('created_at.lt."2026-01-01T00:00:00Z",and(created_at.eq."2026-01-01T00:00:00Z",id.lt.5)')
    .order('created_at', { ascending: false }).limit(3))
  assert.equal(q.text,
    'select t0."order_id", t0."status" from public."b2b_payments" t0 where t0."status" = $1 and not (t0."autopay_subscription_id" is null) ' +
    'and t0."store_id" = any($2) and (t0."created_at" < $3 or (t0."created_at" = $4 and t0."id" < $5)) order by t0."created_at" desc limit 3')
  assert.deepEqual(q.params, ['created', ['A', 'B'], '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '5'])
})

test('is / not.is and the or() forms the jobs use', async () => {
  const q = await compileForTest((db) => db.from('memberships').select('user_id').or('plan.is.null,plan.neq.premium'))
  assert.match(q.text, /\(t0\."plan" is null or t0\."plan" <> \$1\)/)
  const r = await compileForTest((db) => db.from('b2b_stores').select('store_id').or('renewal_at.not.is.null,trial_ends_at.not.is.null'))
  assert.match(r.text, /\(not \(t0\."renewal_at" is null\) or not \(t0\."trial_ends_at" is null\)\)/)
})

test('a head count is a count query', async () => {
  const q = await compileForTest((db) => db.from('b2b_devices').select('device_id', { count: 'exact', head: true }).eq('store_id', 'S'))
  assert.equal(q.text, 'select count(*)::int as count from public."b2b_devices" t0 where t0."store_id" = $1')
  assert.equal(q.countOnly, true)
})

test('names are checked, never pasted', async () => {
  await assert.rejects(compileForTest((db) => db.from('x; drop table y').select('*')))
  await assert.rejects(compileForTest((db) => db.from('t').select('a').eq('a" = 1 or "b', 1)))
  assert.throws(() => parseSelect('a, b; drop'))
})

test('select strings with embeds parse', () => {
  assert.deepEqual(parseSelect('id, b2b_owners(*, b2b_companies(a, b)), kids:customer_tryons(count)').map((i) => i.kind + ':' + (i.name ?? i.table)),
    ['col:id', 'embed:b2b_owners', 'embed:customer_tryons'])
})

test('single() and maybeSingle() stay callable after a filter', async () => {
  // A field named like the method once hid single() on every query.
  const q = await compileForTest((db) => db.from('b2b_stores').select('store_id').eq('store_id', 'S1').maybeSingle().single())
  assert.match(q.text, /where t0\."store_id" = \$1$/)
})
