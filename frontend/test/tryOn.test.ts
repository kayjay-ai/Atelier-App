import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isFallback, isRetryable, tryOnOutcome } from '../lib/aiOutcome.ts'
import { runTryOnAttempt, awaitHeldTryOn, type HeldReply } from '../lib/tryOnAttempt.ts'

// lib/aiOutcome.ts and lib/tryOnAttempt.ts through their interfaces.

test('marked stand-ins are fallbacks; real answers are not', () => {
  assert.equal(isFallback({ fallback: true }), true)
  assert.equal(isFallback({ fallback: false, caveat: 'AI analysis unavailable right now.' }), false)
  assert.equal(isFallback({ size: 'M', confidence: 'high' } as any), false)
  assert.equal(isFallback(null), false)
})

test('older API builds: stand-ins recognised by their canned text', () => {
  assert.equal(isFallback({ caveat: 'AI analysis unavailable right now.' }), true)
  assert.equal(isFallback({ whyItWorks: '—' }), true)
  assert.equal(isRetryable({ caveat: 'AI analysis unavailable right now.' }), true)
  assert.equal(isRetryable({ caveat: 'No AI key configured.' }), false)
})

test('retryable follows the flag', () => {
  assert.equal(isRetryable({ fallback: true, retryable: true }), true)
  assert.equal(isRetryable({ fallback: true, retryable: false }), false)
  assert.equal(isRetryable({ fallback: false, retryable: true }), false)
})

test('try-on outcome: image, paywall, failed', () => {
  assert.equal(tryOnOutcome({ image: 'data:x' }).kind, 'image')
  assert.equal(tryOnOutcome({ paywall: true, fallback: true }).kind, 'paywall')
  const failed = tryOnOutcome({ fallback: true, retryable: true, message: 'busy' })
  assert.deepEqual([failed.kind, (failed as any).retryable, (failed as any).message], ['failed', true, 'busy'])
  assert.equal(tryOnOutcome({}).kind, 'failed') // no image at all
})

function ports(result: any, { failCall = false } = {}) {
  const log: string[] = []
  return {
    log,
    ports: {
      call: async () => { if (failCall) throw new Error('offline'); return result },
      applyBalance: (r: any) => { log.push(`balance:${r.client?.creditsBalance ?? r.membership?.creditsBalance ?? '-'}`) },
      save: async (image: string) => { log.push(`save:${image}`); return 'row-1' },
    },
  }
}

test('attempt: a real image applies the balance and is saved', async () => {
  const { ports: p, log } = ports({ image: 'img', client: { creditsBalance: 7 } })
  const { outcome, saved } = await runTryOnAttempt(p)
  assert.equal(outcome.kind, 'image')
  assert.equal(await saved, 'row-1')
  assert.deepEqual(log, ['balance:7', 'save:img'])
})

test('attempt: stand-ins, demo and debug images are never saved', async () => {
  for (const r of [{ fallback: true, message: 'busy' }, { image: 'img', demo: true }, { image: 'img', debug: true }]) {
    const { ports: p, log } = ports(r)
    const { saved } = await runTryOnAttempt(p)
    assert.equal(saved, null)
    assert.ok(!log.some((l) => l.startsWith('save')), JSON.stringify(r))
  }
})

test('attempt: a paywall still applies the balance the server reports', async () => {
  const { ports: p, log } = ports({ paywall: true, fallback: true, client: { creditsBalance: 0 } })
  const { outcome } = await runTryOnAttempt(p)
  assert.equal(outcome.kind, 'paywall')
  assert.deepEqual(log, ['balance:0'])
})

test('attempt: a network error is a failed, non-retryable outcome', async () => {
  const { ports: p, log } = ports(null, { failCall: true })
  const { outcome, saved } = await runTryOnAttempt(p)
  assert.equal(outcome.kind, 'failed')
  assert.equal((outcome as any).message, 'offline')
  assert.equal(saved, null)
  assert.deepEqual(log, [])
})

test('attempt: a store whose plan has ended gets the paywall, with the server’s sentence', async () => {
  const message = 'Your plan has ended — renew it in Plan & Credits to keep using try-ons.'
  const p = { call: async () => { throw Object.assign(new Error(message), { status: 403, reason: 'plan_ended' }) } }
  const { outcome, saved } = await runTryOnAttempt(p)
  assert.deepEqual([outcome.kind, (outcome as any).message, saved], ['paywall', message, null])
})

// A dropped connection: the app asks the server for the held answer.
const noWait = { sleep: async () => {} }
const replies = (...rs: (HeldReply | Error)[]) => {
  let i = 0
  const poll = async () => { const r = rs[Math.min(i++, rs.length - 1)]; if (r instanceof Error) throw r; return r }
  return { poll, calls: () => i }
}

test('held try-on: waits while it runs and through lost polls, then returns the answer', async () => {
  const image = { status: 200, body: { image: 'data:x' } }
  const { poll, calls } = replies(new Error('offline'), { status: 202, body: { pending: true } }, { status: 502, body: null }, image)
  assert.deepEqual(await awaitHeldTryOn(poll, noWait), image)
  assert.equal(calls(), 4)
})

test('held try-on: a stand-in or paywall is the answer too', async () => {
  const paywall = { status: 402, body: { paywall: true, fallback: true } }
  assert.deepEqual(await awaitHeldTryOn(replies(paywall).poll, noWait), paywall)
})

test('held try-on: unknown to the server, or never back in time → null', async () => {
  assert.equal(await awaitHeldTryOn(replies({ status: 404, body: { fallback: true } }).poll, noWait), null)
  const { poll, calls } = replies({ status: 202, body: { pending: true } })
  assert.equal(await awaitHeldTryOn(poll, { ...noWait, attempts: 5 }), null)
  assert.equal(calls(), 5)
})
