import crypto from 'node:crypto'
import { serviceDb } from './db.mjs'
import { decodeDataUri } from './objectStore.mjs'

// =============================================================================
// One logo per company (b2b_companies.logo_url), set by its owner in the owner
// portal and shown for the owner and every store of the company. The file is in
// the customer-photos bucket under company-logos/<company id>/ (outside every
// store's <store id>/ folder, so the folder clean-ups never touch it), and
// logo_url holds "storage:customer-photos/company-logos/…". Each read turns that
// into a signed link (logoLink); a plain https URL (set by the admin) is shown as
// it is.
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
export function prepareLogo(companyId, dataUri) {
  const img = decodeDataUri(dataUri, { maxBytes: LOGO_MAX_BYTES })
  if (!img) {
    const tooBig = /^data:image\/[a-z0-9.+-]+;base64,/i.test(String(dataUri ?? '')) && String(dataUri).length > LOGO_MAX_BYTES
    return { error: tooBig ? 'too_big' : 'not_image' }
  }
  const ext = EXT[img.contentType]
  if (!ext) return { error: 'not_image' }
  const path = `company-logos/${companyId}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`
  return { ...img, path, value: `${STORED}${LOGO_BUCKET}/${path}` }
}
