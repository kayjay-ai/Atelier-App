import type { TryOnResult } from './types'
import { tryOnOutcome, type TryOnOutcome } from './aiOutcome.ts'

// ─── One try-on attempt ───────────────────────────────────────────────────────
// The steps the shopper app (app/(tabs)/index.tsx) and the store app
// (app/store/index.tsx) share: call the API, apply the balance the server
// reports, work out what the answer means, and save a real image. Each app
// plugs in its own pieces (ports): which balance to update and where results
// are saved (shopper history on the server, or the customer's folder). Screens
// keep their own UI state. Pure module (no React Native), so it is unit-tested.

export interface TryOnPorts {
  /** The API request (lib/api.ts fetchTryOn with the screen's arguments). */
  call: () => Promise<TryOnResult>
  /** Put the server's new balance into app state; called for every answer, paywalls included. */
  applyBalance?: (r: TryOnResult) => void
  /** Save a real generated image. Never called for stand-ins, demo or debug images. */
  save?: (image: string, r: TryOnResult) => Promise<unknown>
}

export interface TryOnAttempt {
  outcome: TryOnOutcome
  /** The save, when one started: await it to report a failed save. */
  saved: Promise<unknown> | null
}

export async function runTryOnAttempt(ports: TryOnPorts): Promise<TryOnAttempt> {
  let r: TryOnResult
  try {
    r = await ports.call()
  } catch (e: any) {
    // The server's refusal, or a try-on the server never answered: a dropped
    // connection was already recovered by fetchTryOn (awaitHeldTryOn below), and
    // a generation that fails is refunded.
    const message = e?.message ?? 'The try-on could not be generated. No credit was used.'
    // The store's plan or trial has ended, or it has no plan yet: buying one is the way on, like running out of credits.
    if (e?.reason === 'plan_ended' || e?.reason === 'not_activated') {
      return { outcome: { kind: 'paywall', message, result: { fallback: true, message } }, saved: null }
    }
    return { outcome: { kind: 'failed', message, retryable: false, result: { fallback: true, message } }, saved: null }
  }
  ports.applyBalance?.(r)
  const outcome = tryOnOutcome(r)
  const saved = outcome.kind === 'image' && ports.save && !r.demo && !r.debug
    ? ports.save(outcome.image, r)
    : null
  return { outcome, saved }
}

// ─── A dropped connection ─────────────────────────────────────────────────────
// The server holds each try-on's answer under the requestId the app sent
// (backend/lib/tryonResults.mjs). When the connection drops while it runs, the
// app asks for that answer again instead of losing a credit it already spent.

export interface HeldReply { status: number; body: any }

export interface AwaitHeldOptions {
  /** How many times to ask (each waits intervalMs first; the first waits firstDelayMs). */
  attempts?: number
  intervalMs?: number
  firstDelayMs?: number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Asks for a held try-on until it is answered. Returns the held reply, or null
 * when the server has no such try-on (it never started, so nothing was spent)
 * or it didn't come back in time. A poll that fails (still offline) is retried.
 * Timers pause while the app is in the background, so attempts count time the
 * app was open.
 */
export async function awaitHeldTryOn(
  poll: () => Promise<HeldReply>,
  { attempts = 40, intervalMs = 3000, firstDelayMs = 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }: AwaitHeldOptions = {},
): Promise<HeldReply | null> {
  for (let i = 0; i < attempts; i++) {
    await sleep(i === 0 ? firstDelayMs : intervalMs)
    let reply: HeldReply
    try {
      reply = await poll()
    } catch {
      continue // still no connection
    }
    if (reply.status === 202) continue // still generating
    if (!reply.body || typeof reply.body !== 'object') continue // not the API's answer (e.g. a proxy page while it restarts)
    if (reply.status === 404 || reply.status === 400) return null
    return reply
  }
  return null
}
