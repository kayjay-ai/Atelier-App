import './helpers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askJson, markFallback, imagePart, measurementsLine } from '../lib/ai.mjs'
import { recommendSize } from '../lib/sizeHeuristic.mjs'
import { kindOf } from '../lib/payments.mjs'

// lib/ai.mjs through its interface, with a fake Gemini client.
const fakeClient = (reply) => ({
  models: { generateContent: async () => (typeof reply === 'function' ? reply() : { text: reply }) },
})

test('askJson: accepted answer', async () => {
  const out = await askJson({ label: 't', parts: [], accept: (d) => !!d.size, client: fakeClient('{"size":"M"}') })
  assert.deepEqual(out, { ok: true, data: { size: 'M' } })
})

test('askJson: no key, rejected answer, rate limit, error', async () => {
  assert.equal((await askJson({ label: 't', parts: [], accept: () => true, client: null })).reason, 'no_key')
  assert.equal((await askJson({ label: 't', parts: [], accept: (d) => !!d.size, client: fakeClient('{"other":1}') })).reason, 'failed')
  const limited = fakeClient(() => { const e = new Error('RESOURCE_EXHAUSTED'); e.status = 429; throw e })
  assert.equal((await askJson({ label: 't', parts: [], accept: () => true, client: limited })).reason, 'rate_limit')
  const broken = fakeClient(() => { throw new Error('boom') })
  assert.equal((await askJson({ label: 't', parts: [], accept: () => true, client: broken })).reason, 'failed')
})

test('markFallback keeps the canned fields and adds the flags', () => {
  assert.deepEqual(markFallback({ a: 1 }, 'rate_limit'), { a: 1, fallback: true, fallbackReason: 'rate_limit', retryable: true })
  assert.equal(markFallback({}, 'no_key').retryable, false)
})

test('imagePart reads data URIs and bare base64', () => {
  assert.deepEqual(imagePart('data:image/png;base64,QUJD'), { inlineData: { mimeType: 'image/png', data: 'QUJD' } })
  assert.deepEqual(imagePart('QUJD'), { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } })
})

test('payments: the order id picks the product kind', () => {
  assert.equal(kindOf('b2b_1793_abcd').name, 'storeBilling')
  assert.equal(kindOf('atelier_1793_xyz').name, 'creditPack')
  assert.equal(kindOf(undefined), null)
})

test('cleanSwatches: every hex comes out as #RRGGBB; unusable swatches are dropped', async () => {
  const { cleanSwatches } = await import('../lib/colorSwatch.mjs')
  assert.deepEqual(
    cleanSwatches([
      { name: 'Peach Blossom', hex: 'FFDAB9', why: 'warm' },
      { name: 'Teal', hex: '#008080' },
      { name: 'Short', hex: 'abc' },
      { name: 'No colour', hex: 'peach' },
      { hex: '#FFFFFF' },
      'Coral',
    ]),
    [
      { name: 'Peach Blossom', hex: '#FFDAB9', why: 'warm' },
      { name: 'Teal', hex: '#008080' },
      { name: 'Short', hex: '#AABBCC' },
    ],
  )
  assert.deepEqual(cleanSwatches(undefined), [])
})

// ── Measurements are optional (the shopper fills in what they know) ───────────

test('measurementsLine names only the measurements given, with the usual size', () => {
  assert.equal(measurementsLine(null), null)
  const line = measurementsLine({ heightCm: 170, waistIn: 30, usualSize: 'M', fitPreference: 'true-to-size' })
  assert.equal(line, 'Client measurements: height 170cm, waist 30in (the rest not given). Usual size: M. Fit preference: true-to-size.')
  assert.doesNotMatch(line, /undefined|NaN/)
  const full = measurementsLine({ heightCm: 170, weightKg: 65, chestIn: 36, waistIn: 30, hipIn: 38, fitPreference: 'snug' })
  assert.equal(full, 'Client measurements: height 170cm, weight 65kg, chest 36in, waist 30in, hip 38in. Fit preference: snug.')
  assert.match(measurementsLine({ usualSize: 'L' }), /no body measurements given\. Usual size: L\./)
})

test('recommendSize compares only the measurements given', () => {
  const chart = [{ size: 'S', chest: 34, waist: 28, hip: 36 }, { size: 'M', chest: 38, waist: 32, hip: 40 }, { size: 'L', chest: 42, waist: 36, hip: 44 }]
  assert.equal(recommendSize({ waistIn: 36, fitPreference: 'true-to-size' }, chart).size, 'L')
  const usual = recommendSize({ usualSize: 's', fitPreference: 'true-to-size' }, chart)
  assert.equal(usual.size, 'S')
  assert.equal(usual.confidence, 'low')
  assert.equal(recommendSize({ heightCm: 170 }, chart).size, 'M')
})
