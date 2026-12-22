import { test } from 'node:test'
import assert from 'node:assert/strict'
import { autopayStatusOf, autopaySummary, cancelOrphanMandates, chargeDateFor, istDate, mandateCovers, methodsFor, PIN_FREE_LIMIT_INR } from '../lib/autopay.mjs'
import { settingNumber } from '../lib/b2bBilling.mjs'
import { textApiKey } from '../lib/ai.mjs'

// Automatic renewal of B2B plans (lib/autopay.mjs) and the policy rules around
// it. Cashfree itself is not called: these cover the decisions the API makes.

const DAY = 86_400_000
const NOW = Date.parse('2026-12-18T06:00:00Z') // 11:30 India time

test('autopay: Cashfree subscription statuses map onto ours', () => {
  assert.equal(autopayStatusOf('ACTIVE'), 'active')
  assert.equal(autopayStatusOf('INITIALIZED'), 'pending')
  assert.equal(autopayStatusOf('BANK_APPROVAL_PENDING'), 'pending')
  for (const s of ['ON_HOLD', 'PAUSED', 'CUSTOMER_PAUSED']) assert.equal(autopayStatusOf(s), 'on_hold')
  for (const s of ['CANCELLED', 'CUSTOMER_CANCELLED', 'EXPIRED', 'LINK_EXPIRED', 'CARD_EXPIRED', 'COMPLETED', '', null]) {
    assert.equal(autopayStatusOf(s), 'ended')
  }
})

test('autopay: above ₹15,000 only a bank mandate debits without a PIN', () => {
  assert.equal(PIN_FREE_LIMIT_INR, 15000)
  assert.deepEqual(methodsFor(9440), ['upi', 'card', 'enach'])   // Starter + GST
  assert.deepEqual(methodsFor(15000), ['upi', 'card', 'enach'])
  assert.deepEqual(methodsFor(16520), ['enach'])                 // Pro + GST
  assert.deepEqual(methodsFor(29500), ['enach'])                 // Scale + GST
})

test('autopay: the renewal is charged on the day the cycle ends, never sooner than tomorrow', () => {
  assert.equal(istDate(Date.parse('2026-12-20T20:00:00Z')), '2026-12-21') // 01:30 IST next day
  assert.equal(chargeDateFor(Date.parse('2026-12-21T06:00:00Z'), NOW), '2026-12-21')
  // The cycle ends today or tomorrow: Cashfree needs a day's notice.
  assert.equal(chargeDateFor(Date.parse('2026-12-18T12:00:00Z'), NOW), '2026-12-19')
  assert.equal(chargeDateFor(Date.parse('2026-12-19T12:00:00Z'), NOW), '2026-12-19')
})

const store = (over = {}) => ({
  subscription_plan: 'Starter', renewal_at: new Date(NOW + 10 * DAY).toISOString(), plan_cancelled_at: null,
  status: 'active', b2b_companies: { status: 'active' }, ...over,
})
const row = (over = {}) => ({
  status: 'active', max_amount_inr: 9440, payment_method: 'upi', last_error: null,
  created_at: new Date(NOW - DAY).toISOString(), ...over,
})

test('autopay: Plan & Credits summary', () => {
  // Cashfree isn't configured in tests, so it reports itself as not available.
  const off = autopaySummary({ row: null, store: store(), planTotal: 9440, now: NOW })
  assert.equal(off.available, false)
  assert.equal(off.state, 'off')
  assert.equal(off.canTurnOn, false)
  assert.match(off.reason, /isn’t switched on yet/)

  // Before b2b-autopay.sql (row undefined) it is never offered.
  assert.equal(autopaySummary({ row: undefined, store: store(), planTotal: 9440, now: NOW }).available, false)

  const on = autopaySummary({ row: row(), store: store(), planTotal: 9440, now: NOW })
  assert.equal(on.state, 'on')
  assert.equal(on.coversPlan, true)
  assert.equal(on.nextAmountInr, 9440)

  // An upgrade to a plan above the mandate's cap needs a new mandate.
  const short = autopaySummary({ row: row(), store: store({ subscription_plan: 'Pro' }), planTotal: 16520, now: NOW })
  assert.equal(short.coversPlan, false)
  assert.equal(short.nextRenewalAt, null)

  // A cancelled plan never renews.
  const cancelled = autopaySummary({ row: row(), store: store({ plan_cancelled_at: new Date(NOW).toISOString() }), planTotal: 9440, now: NOW })
  assert.equal(cancelled.nextRenewalAt, null)

  assert.equal(autopaySummary({ row: row({ status: 'pending' }), store: store(), planTotal: 9440, now: NOW }).state, 'pending')
  assert.equal(autopaySummary({ row: row({ status: 'ended' }), store: store(), planTotal: 9440, now: NOW }).state, 'off')
  assert.match(autopaySummary({ row: row({ last_error: 'above_mandate' }), store: store(), planTotal: 9440, now: NOW }).lastError, /costs more/)
})

test('no grace period: a 0 setting is kept, not replaced by a default', () => {
  assert.equal(settingNumber(0, 7), 0)
  assert.equal(settingNumber('0', 7), 0)
  assert.equal(settingNumber(undefined, 0), 0)
  assert.equal(settingNumber('', 3), 3)
  assert.equal(settingNumber('x', 3), 3)
  assert.equal(settingNumber(5, 0), 5)
})

test('gemini: production never uses the free key', () => {
  assert.equal(textApiKey({ NODE_ENV: 'production', GEMINI_TEXT_API_KEY: 'free' }), null)
  assert.equal(textApiKey({ NODE_ENV: 'production', GEMINI_API_KEY: 'billed', GEMINI_TEXT_API_KEY: 'free' }), 'billed')
  assert.equal(textApiKey({ GEMINI_TEXT_API_KEY: 'free' }), 'free') // local development
  assert.equal(textApiKey({}), null)
})

test('autopay: a plan payment needs an authorised mandate that covers it', () => {
  const row = (status, cf_status, max) => ({ status, cf_status, max_amount_inr: max })
  // Active, or authorised and waiting for the bank (eNACH): covered up to its cap.
  assert.equal(mandateCovers(row('active', 'ACTIVE', 16520), 16520), true)
  assert.equal(mandateCovers(row('pending', 'BANK_APPROVAL_PENDING', 21240), 21240), true)
  assert.equal(mandateCovers(row('active', 'ACTIVE', 9440), 16520), false) // an upgrade needs a new mandate
  assert.equal(mandateCovers(row('active', 'ACTIVE', 16520), 9440), true)  // a cheaper plan is covered
  // Opened but never authorised, paused at the bank, ended, or none: not covered.
  assert.equal(mandateCovers(row('pending', 'INITIALIZED', 9440), 9440), false)
  assert.equal(mandateCovers(row('on_hold', 'ON_HOLD', 9440), 9440), false)
  assert.equal(mandateCovers(row('ended', 'CANCELLED', 9440), 9440), false)
  assert.equal(mandateCovers(null, 9440), false)
})

test('autopay: deleted stores’ mandates are left alone without a database or Cashfree', async () => {
  assert.deepEqual(await cancelOrphanMandates(), { checked: 0, cancelled: 0, failed: 0, skipped: true })
})
