import crypto from 'node:crypto'
import { serviceDb, isMissingSchema } from './db.mjs'
import { decodeDataUri } from './objectStore.mjs'

// =============================================================================
// One logo per company (b2b_companies.logo_url), set by its owner in the owner
// portal and shown for the owner and every store of the company. The file is in
// the customer-photos bucket under company-logos/<company id>/ (outside every
// store's <store id>/ folder, so the folder clean-ups never touch it), and
// logo_url holds "storage:customer-photos/company-logos/…". Each read turns that
// into a signed link (logoLink); a plain https URL (set by the admin) is shown as
// it is.
//
// A store can also have its own picture (b2b_stores.logo_url, store-picture.sql),
// set by its staff on Company Profile and shown only in that store, instead of the
// company's logo. Its files are under store-logos/<store id>/.
// =============================================================================

export const LOGO_BUCKET = 'customer-photos'
const STORED = 'storage:'
const LOGO_LINK_SEC = 60 * 60 * 24 * 7
export const LOGO_MAX_BYTES = 2 * 1024 * 1024
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }

/** The link the apps show for a logo_url value (null when there is none or it can't be made). */
export async function logoLink(value) {
  const v = String(value ?? '').trim()
  if (!v) return null
  if (!v.startsWith(STORED)) return v
  const name = v.slice(STORED.length)
  const i = name.indexOf('/')
  const db = serviceDb()
  if (i <= 0 || !db) return null
  const { data, error } = await db.storage.from(name.slice(0, i)).createSignedUrl(name.slice(i + 1), LOGO_LINK_SEC)
  if (error) {
    console.warn('[Atelier] company logo link failed:', error.message)
    return null
  }
  return data?.signedUrl ?? null
}

/** The stored path of a logo_url value of ours, or null (an admin's URL, or none). */
export function storedLogoPath(value, companyId) {
  const v = String(value ?? '')
  const prefix = `${STORED}${LOGO_BUCKET}/company-logos/${companyId}/`
  return v.startsWith(prefix) ? v.slice(`${STORED}${LOGO_BUCKET}/`.length) : null
}

/**
 * A logo upload checked and named: { bytes, contentType, path, value } or a
 * reason it can't be used ('not_image' | 'too_big').
 */
export function prepareLogo(id, dataUri, folder = 'company-logos') {
  const img = decodeDataUri(dataUri, { maxBytes: LOGO_MAX_BYTES })
  if (!img) {
    const tooBig = /^data:image\/[a-z0-9.+-]+;base64,/i.test(String(dataUri ?? '')) && String(dataUri).length > LOGO_MAX_BYTES
    return { error: tooBig ? 'too_big' : 'not_image' }
  }
  const ext = EXT[img.contentType]
  if (!ext) return { error: 'not_image' }
  const path = `${folder}/${id}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`
  return { ...img, path, value: `${STORED}${LOGO_BUCKET}/${path}` }
}

// ── A store's own picture ────────────────────────────────────────────────────

const STORE_FOLDER = 'store-logos'
const NOT_SET_UP = { error: 'not_set_up' }

// By folder, not store id: a store's id can change, and its picture's path keeps the old one.
function storedStorePath(value) {
  const v = String(value ?? '')
  return v.startsWith(`${STORED}${LOGO_BUCKET}/${STORE_FOLDER}/`) ? v.slice(`${STORED}${LOGO_BUCKET}/`.length) : null
}

const removeFile = (db, path) => db.storage.from(LOGO_BUCKET).remove([path])
  .then(({ error } = {}) => { if (error) throw error })
  .catch((err) => console.warn('[Atelier] old store picture not removed:', err?.message))

/** Point the store at `value` (null = none), then delete the file it had. Returns null, or why it couldn't. */
async function replaceStoreLogo(db, storeId, value) {
  const { data: row, error: readErr } = await db.from('b2b_stores').select('logo_url').eq('store_id', storeId).maybeSingle()
  if (isMissingSchema(readErr)) return NOT_SET_UP
  if (readErr) throw readErr
  const { error } = await db.from('b2b_stores').update({ logo_url: value }).eq('store_id', storeId)
  if (error) throw error
  const old = storedStorePath(row?.logo_url)
  if (old) await removeFile(db, old)
  return null
}

/** Set a store's picture from a data URI (PNG, JPEG or WebP): { value }, or { error: 'not_image' | 'too_big' | 'not_set_up' }. */
export async function setStoreLogo(db, storeId, dataUri) {
  const logo = prepareLogo(storeId, dataUri, STORE_FOLDER)
  if (logo.error) return { error: logo.error }
  const { error: upErr } = await db.storage.from(LOGO_BUCKET).upload(logo.path, logo.bytes, { contentType: logo.contentType, upsert: true })
  if (upErr) throw new Error(`store picture upload: ${upErr.message}`)
  try {
    const refused = await replaceStoreLogo(db, storeId, logo.value)
    if (refused) await removeFile(db, logo.path)
    return refused ?? { value: logo.value }
  } catch (err) {
    await removeFile(db, logo.path)
    throw err
  }
}

/** Remove a store's picture and its file: { value: null }, or { error: 'not_set_up' }. */
export async function removeStoreLogo(db, storeId) {
  return (await replaceStoreLogo(db, storeId, null)) ?? { value: null }
}
