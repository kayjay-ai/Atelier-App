import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isOlder } from '../lib/appVersion.ts'

test('isOlder: compares versions part by part', () => {
  assert.equal(isOlder('1.0.0', '1.1.0'), true)
  assert.equal(isOlder('1.9', '1.10'), true)
  assert.equal(isOlder('1.1.0', '1.1'), false)
  assert.equal(isOlder('2.0.0', '1.9.9'), false)
  assert.equal(isOlder('1.1.0', '1.1.0'), false)
})

test('isOlder: an unknown or missing version never blocks', () => {
  assert.equal(isOlder(null, '1.1.0'), false)
  assert.equal(isOlder('1.0.0', null), false)
  assert.equal(isOlder('dev', '1.1.0'), false)
  assert.equal(isOlder('1.0.0', 'soon'), false)
})
