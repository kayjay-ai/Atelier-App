import { test } from 'node:test'
import assert from 'node:assert/strict'
import { storeLinkTarget } from '../lib/storeLink.ts'

test('a web link opens as a web page', () => {
  assert.deepEqual(storeLinkTarget({ url: 'https://example.com/a?b=1' }), { kind: 'web', url: 'https://example.com/a?b=1' })
  assert.deepEqual(storeLinkTarget({ url: ' http://example.com ' }), { kind: 'web', url: 'http://example.com' })
})

test('a screen link opens that tab, or the customer’s folder', () => {
  assert.deepEqual(storeLinkTarget({ screen: 'tryon' }), { kind: 'tab', route: '/store' })
  assert.deepEqual(storeLinkTarget({ screen: 'customers' }), { kind: 'tab', route: '/store/customers' })
  assert.deepEqual(storeLinkTarget({ screen: 'plan' }), { kind: 'tab', route: '/store/plan' })
  assert.deepEqual(storeLinkTarget({ screen: 'company' }), { kind: 'tab', route: '/store/company' })
  assert.deepEqual(storeLinkTarget({ screen: 'customer', folderId: 'f1' }), { kind: 'customer', folderId: 'f1' })
})

test('anything else goes nowhere', () => {
  for (const link of [null, undefined, {}, { url: '' }, { url: 'example.com' }, { url: 'https://' }, { url: 'javascript:alert(1)' },
    { url: 'file:///etc/hosts' }, { screen: 'customer' }, { screen: 'nope' }, { screen: 'toString' }]) {
    assert.equal(storeLinkTarget(link), null, JSON.stringify(link))
  }
})
