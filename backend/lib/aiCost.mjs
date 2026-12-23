import { AsyncLocalStorage } from 'node:async_hooks'

// =============================================================================
// An ESTIMATE of what Gemini calls cost, in US dollars, from the token counts
// each response reports (usageMetadata). Used for the admin portal's prompt
// tests (lib/promptTest.mjs) and for the time and cost on every AI call's
// usage_events row (app.mjs). Nothing is billed from it.
//
// Prices are Google's paid-tier list prices per million tokens (Gemini API
// pricing page, read 2026-12-23). Thinking tokens count as text output. An
// image model's image output is priced per image token (a 1K image is about
// 1,120–1,290 tokens). Change a price here when Google changes it.
// =============================================================================

export const PRICES_PER_MILLION = {
  'gemini-2.5-flash':            { input: 0.30, text: 2.50, image: 0 },
  'gemini-2.5-flash-image':      { input: 0.30, text: 2.50, image: 30.00 },
  'gemini-3.1-flash-lite-image': { input: 0.25, text: 1.50, image: 30.00 },
  'gemini-3-pro-image-preview':  { input: 2.00, text: 12.00, image: 120.00 },
}
// A model not listed above is priced like the dearest one, so a test is never under-counted.
const UNKNOWN = { input: 2.00, text: 12.00, image: 120.00 }

/** The cost of one response's usageMetadata, in USD. */
export function usageCostUsd(model, usage) {
  if (!usage) return 0
  const p = PRICES_PER_MILLION[model] ?? UNKNOWN
  const input = Number(usage.promptTokenCount) || 0
  const thoughts = Number(usage.thoughtsTokenCount) || 0
  const out = Number(usage.candidatesTokenCount) || 0
  const details = Array.isArray(usage.candidatesTokensDetails) ? usage.candidatesTokensDetails : []
  const imageOut = details.filter((d) => d?.modality === 'IMAGE').reduce((n, d) => n + (Number(d.tokenCount) || 0), 0)
  const textOut = Math.max(0, out - imageOut) + thoughts
  return (input * p.input + textOut * p.text + imageOut * p.image) / 1e6
}

const meters = new AsyncLocalStorage()

/** An empty meter: { usd, calls, tokens: { input, output }, notes }. */
export const newMeter = () => ({ usd: 0, calls: 0, tokens: { input: 0, output: 0 }, notes: {} })

/** Run `fn` (and everything async it starts) with `meter` as the running meter. */
export const withMeter = (meter, fn) => meters.run(meter, fn)

/** The meter's totals, the cost rounded to a millionth of a dollar. */
export const meterTotals = (m) => ({ ...m, usd: Math.round(m.usd * 1e6) / 1e6 })

/**
 * Run `fn` with a meter: every Gemini response inside it (askJson, the try-on
 * stages) is added to it. Returns { result, error, cost } where cost is
 * { usd, calls, tokens: { input, output }, notes }; `fn` throwing is returned as error.
 */
export async function metered(fn) {
  const meter = newMeter()
  try {
    const result = await withMeter(meter, fn)
    return { result, error: null, cost: meterTotals(meter) }
  } catch (error) {
    return { result: null, error, cost: meterTotals(meter) }
  }
}

/** Note something about the running call on its meter (e.g. the try-on's stage times). */
export function noteOnMeter(key, value) {
  const meter = meters.getStore()
  if (meter) meter.notes[key] = value
}

/** Add one Gemini response to the running meter, if there is one. Never throws. */
export function meterResponse(model, response) {
  const meter = meters.getStore()
  if (!meter || !response) return
  const usage = response.usageMetadata
  meter.calls += 1
  meter.usd += usageCostUsd(model, usage)
  meter.tokens.input += Number(usage?.promptTokenCount) || 0
  meter.tokens.output += (Number(usage?.candidatesTokenCount) || 0) + (Number(usage?.thoughtsTokenCount) || 0)
}
