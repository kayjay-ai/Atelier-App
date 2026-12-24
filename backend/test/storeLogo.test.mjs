import './helpers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { removeStoreLogo, setStoreLogo } from '../lib/companyLogo.mjs'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const OLD = 'storage:customer-photos/store-logos/S0/old.png'

// One store row and one bucket, in memory.
function fakeDb({ logo = null, missing = false, updateError = null } = {}) {
  const state = { logo, files: new Set(logo ? [logo.replace('storage:customer-photos/', '')] : []), stores: [] }
  const gone = { code: '42703', message: 'column "logo_url" does not exist' }
  return {
    state,
    from: () => ({
      select: () => ({ eq: (_c, id) => ({ maybeSingle: async () => { state.stores.push(id); return missing ? { data: null, error: gone } : { data: { logo_url: state.logo }, error: null } } }) }),
      update: (v) => ({ eq: async (_c, id) => { state.stores.push(id); if (updateError) return { error: updateError }; state.logo = v.logo_url; return { error: null } } }),
    }),
    storage: { from: () => ({
      upload: async (p) => { state.files.add(p); return { error: null } },
      remove: async (ps) => { ps.forEach((p) => state.files.delete(p)); return { error: null } },
    }) },
  }
}

test('store picture: saved for that store only, and the old file goes', async () => {
  const db = fakeDb({ logo: OLD })
  const { value } = await setStoreLogo(db, 'S1', PNG)
  assert.match(value, /^storage:customer-photos\/store-logos\/S1\/.+\.png$/)
  assert.equal(db.state.logo, value)
  assert.deepEqual([...db.state.files], [value.replace('storage:customer-photos/', '')])
  assert.deepEqual([...new Set(db.state.stores)], ['S1'])
})

test('store picture: removing it clears the row and the file', async () => {
  const db = fakeDb({ logo: OLD })
  assert.deepEqual(await removeStoreLogo(db, 'S0'), { value: null })
  assert.equal(db.state.logo, null)
  assert.equal(db.state.files.size, 0)
})

test('store picture: only images up to 2 MB', async () => {
  const db = fakeDb()
  assert.deepEqual(await setStoreLogo(db, 'S1', 'data:text/html;base64,PGI+'), { error: 'not_image' })
  assert.deepEqual(await setStoreLogo(db, 'S1', 'data:image/svg+xml;base64,PHN2Zz4='), { error: 'not_image' })
  assert.deepEqual(await setStoreLogo(db, 'S1', undefined), { error: 'not_image' })
  assert.deepEqual(await setStoreLogo(db, 'S1', `data:image/png;base64,${'A'.repeat(3 * 1024 * 1024)}`), { error: 'too_big' })
  assert.equal(db.state.files.size, 0)
})

test('store picture: before the migration, and on a failed save, no file is left behind', async () => {
  const before = fakeDb({ missing: true })
  assert.deepEqual(await setStoreLogo(before, 'S1', PNG), { error: 'not_set_up' })
  assert.deepEqual(await removeStoreLogo(before, 'S1'), { error: 'not_set_up' })
  assert.equal(before.state.files.size, 0)

  const failing = fakeDb({ updateError: new Error('down') })
  await assert.rejects(setStoreLogo(failing, 'S1', PNG), /down/)
  assert.equal(failing.state.files.size, 0)
})
