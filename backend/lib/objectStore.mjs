import crypto from 'node:crypto'
import {
  S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command, DeleteObjectsCommand,
} from '@aws-sdk/client-s3'

// =============================================================================
// Photo storage on S3: one private bucket for each former Supabase bucket, and
// the same paths inside it, so the paths saved in the database don't change:
//   user-photos      → S3_BUCKET_USER_PHOTOS      <user id>/reference.jpg
//   try-on-results   → S3_BUCKET_TRYON_RESULTS    <user id>/<file>.jpg
//   customer-photos  → S3_BUCKET_CUSTOMER_PHOTOS  <store id>/<folder id>/<file>.jpg
// Code keeps calling storage.from('user-photos'); a file's full name inside
// this module is "<old bucket>/<path>" (what a link carries), and locate()
// turns it into the S3 bucket and key.
//
// The same calls as before: storage.from(bucket).upload / list / remove /
// createSignedUrl(s) / download, each answering { data, error }.
//
// Links: S3's own signed links end when the server's temporary AWS
// credentials do (hours), and the WhatsApp link must last until the customer's
// folder expires (up to 15 days). So a link is the API's own:
// <API_PUBLIC_URL>/f/<payload>.<hmac>, checked and served by routes/files.mjs.
// It stops working when it expires or the file is deleted.
//
// Env: the three S3_BUCKET_* names, AWS_REGION, credentials the AWS SDK finds
// by itself (AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY on the server, an IAM
// role, or a local AWS profile in development), FILE_LINK_SECRET (blank =
// derived from OWNER_TOKEN_SECRET), API_PUBLIC_URL.
// =============================================================================

let s3 = null
let s3For = ''

const BUCKET_ENV = {
  'user-photos': 'S3_BUCKET_USER_PHOTOS',
  'try-on-results': 'S3_BUCKET_TRYON_RESULTS',
  'customer-photos': 'S3_BUCKET_CUSTOMER_PHOTOS',
}
export const STORAGE_ENV = Object.values(BUCKET_ENV)

/** The S3 bucket behind one of the old bucket names ('' when not set or unknown). */
export function bucketName(bucket) {
  const env = BUCKET_ENV[bucket]
  return env ? (process.env[env] || '').trim() : ''
}

function client() {
  const region = (process.env.AWS_REGION || 'ap-south-1').trim()
  if (!s3 || s3For !== region) {
    s3 = new S3Client({ region })
    s3For = region
  }
  return s3
}

/** One bucket set up, or with no name, all three. */
export function storageConfigured(bucket) {
  return bucket ? !!bucketName(bucket) : Object.keys(BUCKET_ENV).every((b) => !!bucketName(b))
}

const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/
function keyFor(bucket, path) {
  const p = String(path ?? '').replace(/^\/+/, '')
  if (!SAFE_PATH.test(bucket) || !SAFE_PATH.test(p) || p.split('/').includes('..')) {
    throw Object.assign(new Error(`Invalid storage path: ${bucket}/${p}`), { statusCode: 400 })
  }
  return `${bucket}/${p}`
}

/** "<old bucket>/<path>" → the S3 bucket and key. */
function locate(name) {
  const i = String(name).indexOf('/')
  const Bucket = i > 0 ? bucketName(name.slice(0, i)) : ''
  if (!Bucket) throw Object.assign(new Error(`No storage bucket for ${name}`), { statusCode: 503 })
  return { Bucket, Key: name.slice(i + 1) }
}

const notConfigured = (bucket) => ({ message: `Storage is not configured (${BUCKET_ENV[bucket] ?? `no bucket called ${bucket}`}).`, statusCode: 503 })
const asError = (err) => ({ message: err?.message ?? String(err), statusCode: err?.$metadata?.httpStatusCode ?? err?.statusCode ?? 500 })

// ── signed links ─────────────────────────────────────────────────────────────

function linkSecret() {
  const own = (process.env.FILE_LINK_SECRET || '').trim()
  if (own) return own
  const base = (process.env.OWNER_TOKEN_SECRET || process.env.ATELIER_EMBED_SECRET || '').trim()
  if (base) return crypto.createHash('sha256').update(`atelier-file-links:${base}`).digest('hex')
  if (process.env.NODE_ENV === 'production') throw new Error('FILE_LINK_SECRET is not set')
  return 'atelier-local-file-links'
}

function apiBase() {
  const set = (process.env.API_PUBLIC_URL || '').trim().replace(/\/$/, '')
  return set || `http://localhost:${process.env.PORT || 8787}`
}

const sign = (payload) => crypto.createHmac('sha256', linkSecret()).update(payload).digest('base64url')

/** A link to one stored file that works for ttlSec seconds. */
export function fileLink(key, ttlSec) {
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.floor(ttlSec))
  const payload = Buffer.from(JSON.stringify({ k: key, e: exp })).toString('base64url')
  return `${apiBase()}/f/${payload}.${sign(payload)}`
}

/** The S3 key a link points at, or null when it's forged, malformed or expired. */
export function keyFromLink(token) {
  const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(String(token ?? ''))
  if (!m) return null
  const expected = Buffer.from(sign(m[1]))
  const given = Buffer.from(m[2])
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null
  try {
    const { k, e } = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))
    if (typeof k !== 'string' || !Number.isFinite(e) || e * 1000 < Date.now()) return null
    return k
  } catch {
    return null
  }
}

/** Stream one file by its full name (routes/files.mjs). Throws on a missing file (statusCode 404). */
export async function getObject(name) {
  const out = await client().send(new GetObjectCommand(locate(name)))
  return { body: out.Body, contentType: out.ContentType || 'application/octet-stream', length: out.ContentLength ?? null }
}

// ── the bucket API ───────────────────────────────────────────────────────────

function bucketApi(bucket) {
  return {
    async upload(path, body, opts = {}) {
      if (!storageConfigured(bucket)) return { data: null, error: notConfigured(bucket) }
      try {
        await client().send(new PutObjectCommand({
          ...locate(keyFor(bucket, path)), Body: Buffer.isBuffer(body) ? body : Buffer.from(body),
          ContentType: opts.contentType || 'application/octet-stream',
        }))
        return { data: { path }, error: null }
      } catch (err) {
        return { data: null, error: asError(err) }
      }
    },

    /** Files directly inside a folder: [{ name }], like Supabase's list(). */
    async list(prefix = '', opts = {}) {
      if (!storageConfigured(bucket)) return { data: null, error: notConfigured(bucket) }
      try {
        const clean = String(prefix ?? '').replace(/^\/+|\/+$/g, '')
        if (clean) keyFor(bucket, clean) // checks the path
        const folder = clean ? `${clean}/` : ''
        const out = await client().send(new ListObjectsV2Command({
          Bucket: bucketName(bucket), Prefix: folder, Delimiter: '/', MaxKeys: Math.min(1000, opts.limit ?? 100),
        }))
        const data = (out.Contents ?? []).map((o) => ({ name: o.Key.slice(folder.length), id: `${bucket}/${o.Key}`, updated_at: o.LastModified?.toISOString() ?? null }))
        return { data, error: null }
      } catch (err) {
        return { data: null, error: asError(err) }
      }
    },

    async remove(paths) {
      if (!storageConfigured(bucket)) return { data: null, error: notConfigured(bucket) }
      try {
        const keys = (paths ?? []).filter(Boolean).map((p) => keyFor(bucket, p))
        const s3Keys = keys.map((k) => locate(k).Key)
        for (let i = 0; i < s3Keys.length; i += 1000) {
          const out = await client().send(new DeleteObjectsCommand({
            Bucket: bucketName(bucket), Delete: { Objects: s3Keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
          }))
          if (out.Errors?.length) throw new Error(`S3 delete failed for ${out.Errors.length} file(s): ${out.Errors[0].Message}`)
        }
        return { data: keys.map((k) => ({ name: k })), error: null }
      } catch (err) {
        return { data: null, error: asError(err) }
      }
    },

    async createSignedUrl(path, ttlSec) {
      try {
        return { data: { signedUrl: fileLink(keyFor(bucket, path), ttlSec), path }, error: null }
      } catch (err) {
        return { data: null, error: asError(err) }
      }
    },

    async createSignedUrls(paths, ttlSec) {
      try {
        return { data: (paths ?? []).map((path) => ({ path, signedUrl: fileLink(keyFor(bucket, path), ttlSec), error: null })), error: null }
      } catch (err) {
        return { data: null, error: asError(err) }
      }
    },

    /** The file's bytes: { data: { bytes, contentType } }. */
    async download(path) {
      if (!storageConfigured(bucket)) return { data: null, error: notConfigured(bucket) }
      try {
        const obj = await getObject(keyFor(bucket, path))
        const bytes = Buffer.from(await obj.body.transformToByteArray())
        return { data: { bytes, contentType: obj.contentType }, error: null }
      } catch (err) {
        return { data: null, error: asError(err) }
      }
    },
  }
}

export const storage = { from: (bucket) => bucketApi(bucket) }

/** "data:image/jpeg;base64,…" → { bytes, contentType }, or null when it isn't one. */
export function decodeDataUri(dataUri, { maxBytes = 15 * 1024 * 1024 } = {}) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUri ?? ''))
  if (!m) return null
  const bytes = Buffer.from(m[2], 'base64')
  if (!bytes.length || bytes.length > maxBytes) return null
  return { bytes, contentType: m[1].toLowerCase() }
}

export const toDataUri = ({ bytes, contentType }) => `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`
