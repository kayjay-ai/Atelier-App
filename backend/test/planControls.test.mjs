import './helpers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BillingError, PLAN_CONTROL_ACTIONS, setPlanControl } from '../lib/b2bBilling.mjs'

// Cancel / pause / reserve (store-plan-controls.sql): the API checks its input
// before asking the database, which holds the rules.

const refusal = async (p) => {
  try { await p } catch (err) { return err }
  assert.fail('expected a refusal')
}

test('plan controls: the five actions', () => {
  assert.deepEqual(PLAN_CONTROL_ACTIONS, ['cancel', 'undo_cancel', 'pause', 'resume', 'reserve'])
})

test('plan controls: an unknown action is refused before the database', async () => {
  const err = await refusal(setPlanControl('TEST01MUM', 'delete_everything'))
  assert.ok(err instanceof BillingError)
  assert.equal(err.status, 400)
  assert.equal(err.code, 'bad_action')
})

test('plan controls: reserve needs a whole, non-negative number of credits', async () => {
  for (const credits of [-1, 1.5, 'lots', null, undefined, 1e9]) {
    const err = await refusal(setPlanControl('TEST01MUM', 'reserve', { credits }))
    assert.equal(err.code, 'bad_credits', String(credits))
  }
})

test('plan controls: without a database it says so instead of failing', async () => {
  const err = await refusal(setPlanControl('TEST01MUM', 'pause'))
  assert.equal(err.status, 503)
  assert.equal(err.code, 'no_database')
})

// Shoppers: cancel (buying off) and pause (member-plan-controls.sql).
import { MEMBER_CONTROL_ACTIONS, MemberControlError, nextMonthStartIst, setMemberControl } from '../lib/membership.mjs'

test('shopper controls: four actions; an unknown one is refused before the database', async () => {
  assert.deepEqual(MEMBER_CONTROL_ACTIONS, ['cancel', 'undo_cancel', 'pause', 'resume'])
  const err = await refusal(setMemberControl('00000000-0000-4000-8000-000000000001', 'reserve'))
  assert.ok(err instanceof MemberControlError)
  assert.equal(err.status, 400)
})

test('shopper pause: credits expire at the start of next month, India time', () => {
  // 31 Dec 2026, 20:00 IST → 1 Jan 2027 00:00 IST = 31 Dec 18:30 UTC
  assert.equal(nextMonthStartIst(Date.parse('2026-12-31T14:30:00Z')), '2026-12-31T18:30:00.000Z')
  // 31 Dec 2026, 23:59 UTC is already 1 Jan in India → 1 Feb 00:00 IST
  assert.equal(nextMonthStartIst(Date.parse('2026-12-31T23:59:00Z')), '2027-01-31T18:30:00.000Z')
})
