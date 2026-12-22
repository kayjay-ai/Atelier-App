import { test } from 'node:test'
import assert from 'node:assert/strict'
import { restrictedGarmentName } from '../lib/garmentSafety.mjs'

test('restricted garments: underwear, swimwear and see-through pieces are refused', () => {
  for (const name of ['Lace bra', 'Floral BIKINI set', 'men swim trunks', 'See-through top', 'seethrough mesh shirt', 'Padded bralette', 'g-string', 'Two piece swimsuit']) {
    assert.equal(restrictedGarmentName(name), true, name)
  }
})

test('restricted garments: whole words only, so ordinary clothing passes', () => {
  for (const name of ['Zebra print dress', 'Gold bracelet', 'Brand new denim jacket', 'Cobra embroidered kurta', 'Libra tee', 'Embroidered shirt', 'Swing dress', '']) {
    assert.equal(restrictedGarmentName(name), false, name)
  }
  assert.equal(restrictedGarmentName(undefined, null), false)
})

test('restricted garments: name and description are both checked', () => {
  assert.equal(restrictedGarmentName('Beach set', 'a bikini with a cover-up'), true)
})
