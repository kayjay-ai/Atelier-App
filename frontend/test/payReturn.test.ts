import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appLink, kindOfOrder, orderInLink, payTokenInHash } from '../lib/payReturn.ts'

test('appLink: back to the right screen, naming only a well-formed order', () => {
  assert.equal(appLink('shopper', { orderId: 'atelier_17_ab' }), 'atelier://premium?order_id=atelier_17_ab')
  assert.equal(appLink('store', { orderId: 'b2b_17_ab' }), 'atelier://store/plan?order_id=b2b_17_ab')
  assert.equal(appLink('store', { autopay: 'b2bsub_x_1' }), 'atelier://store/plan?autopay=b2bsub_x_1')
  assert.equal(appLink('shopper'), 'atelier://premium')
  assert.equal(appLink('shopper', { orderId: 'b2b_17_ab' }), 'atelier://premium')
  assert.equal(appLink('store', { orderId: 'b2b_1&x=javascript:1' }), 'atelier://store/plan')
})

test('orderInLink: reads what appLink wrote', () => {
  assert.equal(orderInLink(appLink('shopper', { orderId: 'atelier_17_ab' })), 'atelier_17_ab')
  assert.equal(orderInLink(appLink('store', { orderId: 'b2b_17_ab' })), 'b2b_17_ab')
  assert.equal(orderInLink('atelier://premium'), null)
  assert.equal(orderInLink('atelier://premium?order_id=other_1'), null)
  assert.equal(orderInLink(null), null)
})

test('kindOfOrder: from the order id', () => {
  assert.equal(kindOfOrder('atelier_1_a'), 'shopper')
  assert.equal(kindOfOrder('b2b_1_a'), 'store')
  assert.equal(kindOfOrder('b2bsub_1_a'), null)
  assert.equal(kindOfOrder(null), null)
})

test('payTokenInHash: only a payment token', () => {
  const token = `atelier-pay.${'Ab-_9'.repeat(20)}`
  assert.equal(payTokenInHash(`#pay=${token}`), token)
  assert.equal(payTokenInHash('#pay=eyJhbGciOi.x.y'), null)
  assert.equal(payTokenInHash(''), null)
})
