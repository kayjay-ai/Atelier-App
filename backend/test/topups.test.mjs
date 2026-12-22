import { test } from 'node:test'
import assert from 'node:assert/strict'
import { topupOptions, topupBlockMessage, TOPUPS_NOT_SET_UP } from '../lib/b2bBilling.mjs'

// The rules themselves are in the database (store_topup_status() in
// database/migrations/b2b-topup-rules.sql). These tests cover what the API
// makes of its answer: which packs a plan offers, and what the store reads.

const PACKS = [
  { id: 'topup_100', credits: 100, price_inr: 900 },
  { id: 'topup_500', credits: 500, price_inr: 4500 },
  { id: 'topup_1000', credits: 1000, price_inr: 9000 },
  { id: 'topup_1200', credits: 1200, price_inr: 10800 },
]
// The pack-per-plan table (b2b_plans.topup_packs).
const PLANS = [
  { id: 'Starter', name: 'Starter', topup_packs: ['topup_100', 'topup_500'] },
  { id: 'Pro', name: 'Pro', topup_packs: ['topup_100', 'topup_500', 'topup_1000'] },
  { id: 'Business', name: 'Business', topup_packs: ['topup_100', 'topup_500', 'topup_1000', 'topup_1200'] },
  { id: 'Scale', name: 'Scale', topup_packs: ['topup_100', 'topup_500', 'topup_1000', 'topup_1200'] },
]
const planPacks = (id) => PLANS.find((p) => p.id === id).topup_packs

// store_topup_status() for a Starter store with 180 of 1,000 plan credits left.
const status = (over = {}) => ({
  block: null, allowed_packs: planPacks('Starter'),
  plan_credits_left: 180, plan_credits_included: 1000, threshold_pct: 20, threshold_credits: 200,
  topup_credits_left: 0, bought_this_cycle: 0, max_per_cycle: 2,
  renewal_at: '2027-01-10T06:30:00Z', ...over,
})
const byId = (list) => Object.fromEntries(list.map((k) => [k.id, k]))

test('top-ups: each plan offers its own packs (the table)', () => {
  const want = {
    Starter: ['topup_100', 'topup_500'],
    Pro: ['topup_100', 'topup_500', 'topup_1000'],
    Business: ['topup_100', 'topup_500', 'topup_1000', 'topup_1200'],
    Scale: ['topup_100', 'topup_500', 'topup_1000', 'topup_1200'],
  }
  for (const [plan, packs] of Object.entries(want)) {
    const out = topupOptions({ packs: PACKS, plans: PLANS, status: status({ allowed_packs: planPacks(plan) }) })
    assert.deepEqual(out.filter((k) => k.allowed).map((k) => k.id), packs, plan)
  }
})

test('top-ups: a pack the plan doesn’t offer names the plans that do', () => {
  const k = byId(topupOptions({ packs: PACKS, plans: PLANS, status: status() }))
  assert.equal(k.topup_1000.onPlan, false)
  assert.equal(k.topup_1000.reason, 'Available on the Pro, Business and Scale plans.')
  assert.deepEqual(k.topup_1200.availableOn, ['Business', 'Scale'])
  assert.equal(k.topup_1200.reason, 'Available on the Business and Scale plans.')
  assert.equal(k.topup_100.onPlan, true)
  assert.equal(k.topup_100.reason, null)
})

test('top-ups: a closed store-level rule closes every pack its plan offers, with one reason', () => {
  const out = byId(topupOptions({ packs: PACKS, plans: PLANS, status: status({ block: 'plan_credits_left', plan_credits_left: 450 }) }))
  const msg = 'Top-ups open once your plan credits are down to 20% (200 of 1,000). You have 450 left.'
  assert.equal(out.topup_100.allowed, false)
  assert.equal(out.topup_100.reason, msg)
  assert.equal(out.topup_500.reason, msg)
  assert.match(out.topup_1000.reason, /^Available on/, 'off-plan packs still say which plans offer them')
})

test('top-ups: every block reason reads clearly', () => {
  assert.equal(topupBlockMessage(status()), null)
  assert.match(topupBlockMessage(status({ block: 'no_active_plan' })), /while you have a monthly plan/)
  assert.match(topupBlockMessage(status({ block: 'plan_cancelled' })), /cancelled, so top-ups are off until you subscribe again/)
  assert.equal(topupBlockMessage(status({ block: 'topup_left', topup_credits_left: 50 })),
    'Use up your current top-up credits first (50 left).')
  assert.equal(topupBlockMessage(status({ block: 'limit_reached', bought_this_cycle: 2 })),
    'You’ve bought 2 top-ups this billing month, the most allowed. You can buy more once your plan renews on 10 Jan 2027.')
  assert.match(topupBlockMessage(status({ block: 'inactive' })), /on hold/)
  assert.match(topupBlockMessage(status({ block: 'something_new' })), /aren’t available/)
})

test('top-ups: an account-level refusal wins; no database rules → nothing can be bought', () => {
  const blocked = 'Your account is paused — contact Atelier support.'
  for (const k of topupOptions({ packs: PACKS, plans: PLANS, status: status(), blocked })) {
    assert.equal(k.allowed, false)
    assert.equal(k.reason, blocked)
  }
  for (const k of topupOptions({ packs: PACKS, plans: PLANS, status: null })) {
    assert.equal(k.allowed, false)
    assert.equal(k.reason, TOPUPS_NOT_SET_UP)
  }
})
