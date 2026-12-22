import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runTryOnGeneration } from '../lib/tryon.mjs'

// A stand-in Gemini client: JSON answers for the plan, head-detection and QA
// passes (told apart by their instruction text), an image for generation.
function fakeAi({ plan = {}, verify = {} } = {}) {
  const calls = { generate: 0 }
  const ok = { sameCustomer: true, garmentModelFaceVisible: false, anatomyOk: true, backgroundPreserved: true, framingPreserved: true, garmentApplied: true, garmentComplete: true, leftoverClothing: false, missingClothing: false, revealing: false, issue: '' }
  const json = (data) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }] })
  const ai = {
    models: {
      generateContent: async ({ contents, config }) => {
        const text = contents[0].parts.filter((p) => p.text).map((p) => p.text).join(' ')
        if (config?.responseMimeType === 'application/json') {
          if (text.includes('You are preparing a virtual try-on')) return json({ garment: 'linen shirt', category: 'top', replace: 'their top', keep: 'their trousers', ...plan })
          if (text.includes('Detect the head')) return json([])
          if (text.includes('You are checking a virtual try-on')) return json({ ...ok, ...verify })
        }
        calls.generate++
        return { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: `R0VORVJBVEVE${calls.generate}` } }] } }] }
      },
    },
  }
  return { ai, calls }
}

const payload = { userPhotoBase64: 'data:image/jpeg;base64,VVNFUg==', resolvedGarmentBase64: 'data:image/jpeg;base64,R0FSTUVOVA==', garmentName: 'Shirt' }

test('try-on safety: an ordinary garment is generated and returned', async () => {
  const { ai, calls } = fakeAi()
  const out = await runTryOnGeneration(ai, 'image-model', payload)
  assert.match(out.image, /^data:image\/png;base64,/)
  assert.equal(calls.generate, 1)
})

test('try-on safety: the plan pass refuses a restricted garment or photo before any image is made', async () => {
  const { ai, calls } = fakeAi({ plan: { restricted: true } })
  await assert.rejects(runTryOnGeneration(ai, 'image-model', payload), (err) => err.name === 'SafetyBlocked')
  assert.equal(calls.generate, 0)
})

test('try-on safety: a result the QA pass finds revealing is never returned or retried', async () => {
  const { ai, calls } = fakeAi({ verify: { revealing: true } })
  await assert.rejects(runTryOnGeneration(ai, 'image-model', payload), (err) => err.name === 'SafetyBlocked')
  assert.equal(calls.generate, 1)
})
