import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ageOn, isUnderAge, MIN_AGE } from '../lib/consent.mjs'

// Ages are counted on India's calendar date (lib/consent.mjs).
const at = (iso) => new Date(iso)

test('age: a birthday counts from the day itself, in India', () => {
  // 18th birthday on 18 Dec 2026: 17 the day before, 18 on the day.
  assert.equal(ageOn('2008-12-18', at('2026-12-17T12:00:00Z')), 17)
  assert.equal(ageOn('2008-12-18', at('2026-12-18T00:00:00+05:30')), 18)
  // 19:00 UTC on 17 Dec is already 18 Dec in India.
  assert.equal(ageOn('2008-12-18', at('2026-12-17T19:00:00Z')), 18)
})

test('age: under 18 is refused, 18 and over and unknown are not', () => {
  const now = at('2026-12-18T06:00:00Z')
  assert.equal(MIN_AGE, 18)
  assert.equal(isUnderAge('2010-05-01', now), true)
  assert.equal(isUnderAge('2008-12-19', now), true)
  assert.equal(isUnderAge('2008-12-18', now), false)
  assert.equal(isUnderAge('1990-01-01', now), false)
  // No date of birth: the app asks for one; the age rule itself can't apply.
  assert.equal(isUnderAge(null, now), false)
  assert.equal(isUnderAge('not a date', now), false)
})

test('age: leap-day birthdays', () => {
  assert.equal(ageOn('2008-02-29', at('2026-02-28T12:00:00+05:30')), 17)
  assert.equal(ageOn('2008-02-29', at('2026-03-01T12:00:00+05:30')), 18)
})
