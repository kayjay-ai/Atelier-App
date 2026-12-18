import { test } from 'node:test'
import assert from 'node:assert/strict'
import { purgeOldLogs, LOG_TABLES, LOG_RETENTION_DAYS } from '../lib/retention.mjs'

// A stand-in for the Supabase client: records each delete and answers from `results`.
function fakeDb(results = {}) {
  const calls = []
  return {
    calls,
    from(table) {
      return {
        delete(opts) {
          return {
            lt(column, value) {
              calls.push({ table, column, value, opts })
              return Promise.resolve(results[table] ?? { count: 2, error: null })
            },
          }
        },
      }
    },
  }
}

const NOW = Date.parse('2026-12-18T00:00:00Z')

test('logs: rows older than 180 days are deleted from every log table', async () => {
  const db = fakeDb()
  const report = await purgeOldLogs(db, { now: NOW })
  assert.equal(LOG_RETENTION_DAYS, 180)
  assert.deepEqual(db.calls.map((c) => c.table), LOG_TABLES.map((t) => t.table))
  for (const c of db.calls) {
    assert.equal(c.value, '2026-06-21T00:00:00.000Z', `${c.table}: 180 days before now`)
    assert.deepEqual(c.opts, { count: 'exact' })
  }
  assert.equal(db.calls.find((c) => c.table === 'notifications').column, 'sent_at')
  assert.deepEqual(report, Object.fromEntries(LOG_TABLES.map((t) => [t.table, 2])))
})

test('logs: billing, consent and terms records are never on the list', () => {
  const tables = LOG_TABLES.map((t) => t.table)
  for (const kept of ['b2b_credit_ledger', 'b2b_payments', 'purchases', 'payment_events', 'b2b_subscriptions',
    'b2b_subscription_log', 'member_plan_events', 'b2b_store_plan_events', 'consent_events',
    'b2b_data_terms_acceptances', 'b2b_terms_acceptances', 'try_ons', 'customer_folders']) {
    assert.ok(!tables.includes(kept), `${kept} must be kept`)
  }
})

test('logs: a missing table is skipped; a failing one still lets the others run, then fails the step', async () => {
  const missing = { count: null, error: { code: '42P01', message: 'relation "public.b2b_owner_audit" does not exist' } }
  const report = await purgeOldLogs(fakeDb({ b2b_owner_audit: missing }), { now: NOW })
  assert.equal(report.b2b_owner_audit, 'not set up')
  assert.equal(report.app_events, 2)

  const db = fakeDb({ app_events: { count: null, error: { code: '57014', message: 'statement timeout' } } })
  await assert.rejects(purgeOldLogs(db, { now: NOW }), /app_events: statement timeout/)
  assert.equal(db.calls.length, LOG_TABLES.length, 'every table was still tried')
})
