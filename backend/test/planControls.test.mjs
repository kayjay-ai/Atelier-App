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
