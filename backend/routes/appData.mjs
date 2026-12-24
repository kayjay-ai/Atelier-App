import express from 'express'
import crypto from 'node:crypto'
import { serviceDb, isMissingSchema } from '../lib/db.mjs'
import { callerOf } from '../lib/identity.mjs'
import { decodeDataUri, toDataUri } from '../lib/objectStore.mjs'
import { LOGO_MAX_BYTES, logoLink, removeStoreLogo, setStoreLogo } from '../lib/companyLogo.mjs'

// =============================================================================
// What the app used to read and write in the database directly (through RLS),
// now through the API, with the same rules in code:
//   a shopper reaches only their own profile, history, photos and purchases;
//   a store login reaches only its own store's customers, results, invoices
//   and devices; customer folders past expires_at are gone (15-day lifetime).
//
// Shopper:  /api/me/profile, /api/me/photo, /api/me/history…, /api/me/purchases
// Store:    /api/account, /api/store/folders…, /api/store/results…,
//           /api/store/image, /api/store/logo, /api/store/invoices, /api/store/device/…
// =============================================================================

const router = express.Router()
export default router

/** Routes that take photos in the body (app.mjs gives them the larger body limit). */
export const APP_IMAGE_ROUTES = ['/api/me/photo', '/api/me/history/tryon', '/api/store/folder-photo', '/api/store/results', '/api/store/logo']

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const USER_PHOTOS = 'user-photos'
const TRYONS = 'try-on-results'
const CUSTOMER_PHOTOS = 'customer-photos'
const HISTORY_LINK_SEC = 60 * 60 * 24 * 7
const STORE_LINK_SEC = 60 * 60

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

function db() {
  const d = serviceDb()
  if (!d) throw new HttpError(503, 'Atelier is not available right now. Try again in a few minutes.')
  return d
}

const check = (error) => { if (error) throw error }

function route(label, fn) {
  return async (req, res) => {
    try {
      res.json(await fn(req, res))
    } catch (err) {
      if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.extra })
      console.error(`[Atelier] ${label} failed:`, err?.message ?? err)
      return res.status(500).json({ error: 'Something went wrong — please try again.' })
    }
  }
}

async function shopper(req) {
  const { user, store, storeError } = await callerOf(req)
  if (!user) throw new HttpError(401, 'Sign in again.')
  if (storeError) throw new HttpError(503, 'Atelier is not available right now. Try again in a few minutes.')
  if (store) throw new HttpError(403, 'This is a store login.')
  return user
}

async function storeCaller(req) {
  const { user, store, storeError, device } = await callerOf(req)
  if (!user) throw new HttpError(401, 'Sign in again.')
  if (storeError) throw new HttpError(503, 'Atelier is not available right now. Try again in a few minutes.')
  if (!store) throw new HttpError(403, 'Not a store login.')
  return { user, storeId: store.clientId, store, device }
}

function image(dataUri, what = 'photo') {
  const img = decodeDataUri(dataUri)
  if (!img || !/^image\//.test(img.contentType)) throw new HttpError(400, `That ${what} isn’t an image we can save.`)
  return img
}

async function put(bucket, path, img) {
  const { error } = await db().storage.from(bucket).upload(path, img.bytes, { contentType: img.contentType, upsert: true })
  if (error) throw new Error(`upload ${bucket}/${path}: ${error.message}`)
}

async function links(bucket, paths, ttl) {
  const unique = [...new Set(paths.filter(Boolean))]
  const out = new Map()
  if (!unique.length) return out
  const { data, error } = await db().storage.from(bucket).createSignedUrls(unique, ttl)
  if (error) throw new Error(error.message)
  for (const r of data ?? []) if (r.signedUrl) out.set(r.path, r.signedUrl)
  return out
}

async function removeFiles(bucket, paths) {
  const list = [...new Set(paths.filter(Boolean))]
  if (!list.length) return
  const { error } = await db().storage.from(bucket).remove(list)
  if (error) throw new Error(error.message)
}

async function listFolder(bucket, prefix) {
  const { data, error } = await db().storage.from(bucket).list(prefix, { limit: 1000 })
  if (error) throw new Error(error.message)
  return (data ?? []).map((f) => `${prefix}/${f.name}`)
}

// ═════════════════════════════ Shopper (B2C) ═════════════════════════════════

const PROFILE_FIELDS = {
  name: 'name', dateOfBirth: 'date_of_birth', measurements: 'measurements', colorAnalysis: 'color_analysis',
  styleReport: 'style_profile', photoPath: 'photo_path', notifyEmail: 'notify_email', notifyPush: 'notify_push',
}

router.get('/api/me/profile', route('profile read', async (req) => {
  const user = await shopper(req)
  const { data, error } = await db().from('profiles').select('*').eq('id', user.id).maybeSingle()
  check(error)
  return { profile: data ?? null }
}))

/** Only the fields sent change. The profile row is made at sign-up; older accounts get one here. */
router.patch('/api/me/profile', route('profile save', async (req) => {
  const user = await shopper(req)
  const body = req.body ?? {}
  const patch = { updated_at: new Date().toISOString() }
  for (const [field, column] of Object.entries(PROFILE_FIELDS)) {
    if (!(field in body)) continue
    const v = body[field]
    if (field === 'name' && v != null && (typeof v !== 'string' || v.length > 120)) throw new HttpError(400, 'That name is too long.')
    if (field === 'dateOfBirth' && v != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new HttpError(400, 'Enter a valid date of birth.')
    if (field === 'photoPath' && v != null && !String(v).startsWith(`${user.id}/`)) throw new HttpError(400, 'That photo isn’t yours.')
    if ((field === 'notifyEmail' || field === 'notifyPush') && typeof v !== 'boolean') continue
    if (v != null && typeof v === 'object' && JSON.stringify(v).length > 50_000) throw new HttpError(413, 'That is too much to save.')
    patch[column] = v ?? null
  }
  const d = db()
  const { data: updated, error } = await d.from('profiles').update(patch).eq('id', user.id).select('id')
  check(error)
  if (!updated?.length) {
    const email = user.email ?? ''
    check((await d.from('profiles').insert({ id: user.id, email, name: patch.name || email, ...patch })).error)
  }
  return { ok: true }
}))

router.post('/api/me/photo', route('profile photo upload', async (req) => {
  const user = await shopper(req)
  const path = `${user.id}/reference.jpg`
  await put(USER_PHOTOS, path, image(req.body?.dataUri))
  return { path }
}))

router.get('/api/me/photo', route('profile photo read', async (req) => {
  const user = await shopper(req)
  const path = String(req.query.path ?? `${user.id}/reference.jpg`)
  if (!path.startsWith(`${user.id}/`)) throw new HttpError(403, 'That photo isn’t yours.')
  const { data, error } = await db().storage.from(USER_PHOTOS).download(path)
  if (error) return { dataUri: null }
  return { dataUri: toDataUri(data) }
}))

const HISTORY_COLS = 'id, product_id, product_name, garment_color, storage_path, demo, created_at, retailer_product_url, garment_source, size_result, verdict_result, garment_path, garment_brand'

function toHistoryItem(row, urls) {
  return {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    garmentColor: row.garment_color ?? undefined,
    imageUrl: (row.storage_path && urls.get(row.storage_path)) || '',
    demo: row.demo ?? false,
    retailerProductUrl: row.retailer_product_url ?? undefined,
    garmentSource: row.garment_source ?? undefined,
    garmentUrl: (row.garment_path && urls.get(row.garment_path)) || undefined,
    garmentBrand: row.garment_brand ?? undefined,
    sizeResult: row.size_result ?? null,
    verdictResult: row.verdict_result ?? null,
    createdAt: row.created_at,
  }
}

/** One row per garment check (user_id, product_id): later writes merge onto it. */
async function upsertHistoryRow(userId, productId, patch) {
  const row = { user_id: userId, product_id: productId, updated_at: new Date().toISOString(), ...patch }
  check((await db().from('try_ons').upsert(row, { onConflict: 'user_id,product_id' })).error)
}

const productIdOf = (v) => {
  const id = String(v ?? '').trim()
  if (!id || id.length > 120) throw new HttpError(400, 'Missing product id.')
  return id
}

router.get('/api/me/history', route('history read', async (req) => {
  const user = await shopper(req)
  const { data, error } = await db().from('try_ons').select(HISTORY_COLS)
    .eq('user_id', user.id).order('created_at', { ascending: false }).limit(50)
  check(error)
  const rows = data ?? []
  const urls = await links(TRYONS, rows.flatMap((r) => [r.storage_path, r.garment_path]), HISTORY_LINK_SEC)
  return { items: rows.map((r) => toHistoryItem(r, urls)) }
}))

router.post('/api/me/history/tryon', route('history save (try-on)', async (req) => {
  const user = await shopper(req)
  const b = req.body ?? {}
  const productId = productIdOf(b.productId)
  const result = image(b.imageDataUri, 'try-on image')
  const fileId = crypto.randomUUID()
  const storagePath = `${user.id}/${fileId}.jpg`
  await put(TRYONS, storagePath, result)
  let garmentPath = null
  const garment = b.garmentDataUri ? decodeDataUri(b.garmentDataUri) : null
  if (garment) {
    garmentPath = `${user.id}/${fileId}-garment.jpg`
    await put(TRYONS, garmentPath, garment).catch((err) => { garmentPath = null; console.warn('[Atelier] garment image upload failed:', err.message) })
  }
  const str = (v, n = 300) => (typeof v === 'string' && v ? v.slice(0, n) : null)
  const productName = str(b.productName, 200) || 'Garment'
  const patch = {
    product_name: productName,
    garment_color: str(b.garmentColor, 60),
    storage_path: storagePath,
    demo: b.demo === true,
    garment_name: productName,
    garment_source: str(b.garmentSource, 500) ?? (str(b.retailerProductUrl, 1000) || 'upload'),
    retailer_product_url: str(b.retailerProductUrl, 1000),
    garment_brand: str(b.garmentBrand, 120),
  }
  if (garmentPath) patch.garment_path = garmentPath
  if (b.sizeResult != null) patch.size_result = b.sizeResult
  if (b.verdictResult != null) patch.verdict_result = b.verdictResult
  await upsertHistoryRow(user.id, productId, patch)
  const { data: saved, error } = await db().from('try_ons').select(HISTORY_COLS).eq('user_id', user.id).eq('product_id', productId).maybeSingle()
  check(error)
  const urls = await links(TRYONS, [saved?.storage_path, saved?.garment_path], HISTORY_LINK_SEC)
  return { item: saved ? toHistoryItem(saved, urls) : null }
}))

router.post('/api/me/history/results', route('history save (results)', async (req) => {
  const user = await shopper(req)
  const b = req.body ?? {}
  const productId = productIdOf(b.productId)
  const patch = {}
  if ('sizeResult' in b) patch.size_result = b.sizeResult ?? null
  if ('verdictResult' in b) patch.verdict_result = b.verdictResult ?? null
  if (typeof b.garmentSource === 'string') patch.garment_source = b.garmentSource.slice(0, 1000)
  if (typeof b.garmentName === 'string') patch.garment_name = b.garmentName.slice(0, 200)
  // product_name is required: a size / verdict row may come before any try-on.
  patch.product_name = (typeof b.garmentName === 'string' && b.garmentName.slice(0, 200)) || 'Garment'
  await upsertHistoryRow(user.id, productId, patch)
  return { ok: true }
}))

router.delete('/api/me/history/:id', route('history delete', async (req) => {
  const user = await shopper(req)
  if (!UUID.test(req.params.id)) throw new HttpError(400, 'Unknown item.')
  const { data: row, error } = await db().from('try_ons').select('storage_path, garment_path')
    .eq('id', req.params.id).eq('user_id', user.id).maybeSingle()
  check(error)
  if (!row) return { ok: true }
  await removeFiles(TRYONS, [row.storage_path, row.garment_path])
  check((await db().from('try_ons').delete().eq('id', req.params.id).eq('user_id', user.id)).error)
  return { ok: true }
}))

router.get('/api/me/purchases', route('purchases read', async (req) => {
  const user = await shopper(req)
  const { data, error } = await db().from('purchases')
    .select('id, type, amount_inr, credits_granted, paid_at, created_at')
    .eq('user_id', user.id).eq('status', 'paid')
    .order('created_at', { ascending: false }).limit(10)
  if (error && isMissingSchema(error)) return { purchases: [] }
  check(error)
  return { purchases: data ?? [] }
}))

// ═════════════════════════════ Account routing ═══════════════════════════════

// Never store_password_hash: the app has no use for it.
const STORE_SELECT_BASE =
  'store_id, store_name, store_address, city, state, pincode, subscription_plan, credits_balance, ' +
  'trial_ends_at, renewal_at, b2b_companies(company_name, brand_name, logo_url, gstin, primary_contact_name, manager_email, primary_contact)'
const STORE_SELECT = `${STORE_SELECT_BASE}, store_email, manager_name, manager_phone`
// Newest columns first; each falls back to the one before its migration.
const STORE_SELECTS = [`${STORE_SELECT}, logo_url`, STORE_SELECT, STORE_SELECT_BASE]

async function storeStateOf(d, row) {
  const view = (cols) => d.from('b2b_store_credits').select(cols).eq('store_id', row.store_id).maybeSingle()
  let { data, error } = await view('effective_status, usable_credits, paused, plan_cancelled_at, held_credits')
  if (error && isMissingSchema(error)) ({ data, error } = await view('effective_status, usable_credits'))
  if (!error && data) {
    return {
      status: data.effective_status, usableCredits: data.usable_credits,
      paused: data.paused === true, planCancelledAt: data.plan_cancelled_at ?? null, reservedCredits: data.held_credits ?? 0,
    }
  }
  if (error && !isMissingSchema(error)) throw error
  const { data: status, error: sErr } = await d.rpc('store_effective_status', { p_store_id: row.store_id })
  check(sErr)
  return { status, usableCredits: row.credits_balance ?? 0 }
}

/**
 * GET /api/account — which app this login opens, and for a store login what
 * the store app shows: { type: 'b2c_customer' } or { type: 'b2b_company',
 * store, state, plans, features, stores }. A login is a store iff the database
 * says so (store_for_user, through callerOf).
 */
router.get('/api/account', route('account read', async (req) => {
  const { user, store, storeError } = await callerOf(req)
  if (!user) throw new HttpError(401, 'Sign in again.')
  if (storeError) throw new HttpError(503, 'Atelier is not available right now. Try again in a few minutes.')
  if (!store) return { type: 'b2c_customer', user: { id: user.id, email: user.email } }
  const d = db()
  let row, error
  for (const cols of STORE_SELECTS) {
    ({ data: row, error } = await d.from('b2b_stores').select(cols).eq('store_id', store.clientId).maybeSingle())
    if (!error || !isMissingSchema(error)) break
  }
  check(error)
  if (!row) return { type: 'b2c_customer', user: { id: user.id, email: user.email } }
  // The company's logo as a link the app can show (an uploaded one is stored privately).
  if (row.b2b_companies) row.b2b_companies = { ...row.b2b_companies, logo_url: await logoLink(row.b2b_companies.logo_url) }
  // The store's own picture, the same way. Left out when store-picture.sql isn't applied: the app then doesn't offer it.
  if (row.logo_url !== undefined) row.logo_url = await logoLink(row.logo_url)
  const [state, plans, features, stores] = await Promise.all([
    storeStateOf(d, row),
    d.from('b2b_plans').select('*').order('price_inr'),
    d.from('b2b_store_features').select('feature, enabled').eq('store_id', store.clientId),
    d.asUser(user.id).rpc('my_company_stores'),
  ])
  for (const r of [plans, features, stores]) check(r.error)
  // Plans on sale (as billing lists them), plus the store's own plan even if retired:
  // the app finds the store's plan in this list.
  const planRows = (plans.data ?? []).filter((p) => p.active !== false || p.id === row.subscription_plan)
  return {
    type: 'b2b_company', user: { id: user.id, email: user.email },
    store: row, state, plans: planRows, features: features.data ?? [], stores: stores.data ?? [],
  }
}))

// ═════════════════════════════ Store (B2B) ═══════════════════════════════════

// ── The store's own picture (lib/companyLogo.mjs): this store only, not its company's others ──

const LOGO_REFUSALS = {
  too_big: [400, `Choose a picture under ${LOGO_MAX_BYTES / 1024 / 1024} MB.`],
  not_image: [400, 'Choose a PNG, JPEG or WebP image.'],
  not_set_up: [503, 'The store picture isn’t available yet. Try again later.'],
}

async function storeLogoAnswer(result) {
  if (result.error) throw new HttpError(...LOGO_REFUSALS[result.error])
  return { logoUrl: await logoLink(result.value) }
}

/** Body: { dataUri } (PNG, JPEG or WebP, up to 2 MB). Answers { logoUrl }. */
router.post('/api/store/logo', route('store picture save', async (req) => {
  const { storeId } = await storeCaller(req)
  return storeLogoAnswer(await setStoreLogo(db(), storeId, req.body?.dataUri))
}))

router.delete('/api/store/logo', route('store picture remove', async (req) => {
  const { storeId } = await storeCaller(req)
  return storeLogoAnswer(await removeStoreLogo(db(), storeId))
}))

const FOLDER_COLS = 'id, customer_name, phone, measurements, photo_path, created_at, expires_at, customer_tryons(count)'

function toFolder(row, urls) {
  return {
    id: row.id,
    customerName: row.customer_name,
    phone: row.phone ?? null,
    measurements: row.measurements ?? null,
    photoPath: row.photo_path ?? null,
    photoUrl: (row.photo_path && urls.get(row.photo_path)) || null,
    tryonCount: row.customer_tryons?.[0]?.count ?? 0,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  }
}

/** The store's live folder, or a 404 (another store's, expired or gone). */
async function folderOf(storeId, id, cols = FOLDER_COLS) {
  if (!UUID.test(String(id ?? ''))) throw new HttpError(404, 'This customer is no longer available.')
  const { data, error } = await db().from('customer_folders').select(cols)
    .eq('id', id).eq('store_id', storeId).gt('expires_at', new Date().toISOString()).maybeSingle()
  check(error)
  if (!data) throw new HttpError(404, 'This customer is no longer available.')
  return data
}

router.get('/api/store/folders', route('folders read', async (req) => {
  const { storeId } = await storeCaller(req)
  const { data, error } = await db().from('customer_folders').select(FOLDER_COLS)
    .eq('store_id', storeId).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false })
  check(error)
  const urls = await links(CUSTOMER_PHOTOS, (data ?? []).map((r) => r.photo_path), STORE_LINK_SEC)
  return { folders: (data ?? []).map((r) => toFolder(r, urls)) }
}))

router.get('/api/store/folders/:id', route('folder read', async (req) => {
  const { storeId } = await storeCaller(req)
  const row = await folderOf(storeId, req.params.id).catch((err) => { if (err.status === 404) return null; throw err })
  if (!row) return { folder: null }
  return { folder: toFolder(row, await links(CUSTOMER_PHOTOS, [row.photo_path], STORE_LINK_SEC)) }
}))

function measurementsOf(v) {
  if (v == null) return null
  if (typeof v !== 'object' || Array.isArray(v) || JSON.stringify(v).length > 5000) throw new HttpError(400, 'Those measurements can’t be saved.')
  return v
}

/** Create a folder. The database appends " (2)" etc. to a duplicate name. */
router.post('/api/store/folders', route('folder create', async (req) => {
  const { user, storeId, device } = await storeCaller(req)
  const name = String(req.body?.customerName ?? '').trim()
  if (!name || name.length > 120) throw new HttpError(400, 'Enter the customer’s name.')
  const phone = String(req.body?.phone ?? '').trim().slice(0, 30) || null
  const { data, error } = await db().from('customer_folders').insert({
    store_id: storeId, customer_name: name, phone, consent: true,
    measurements: measurementsOf(req.body?.measurements), created_by: user.id,
    ...(device?.id ? { device_id: device.id } : {}),
  }).select(FOLDER_COLS).single()
  check(error)
  return { folder: toFolder(data, new Map()) }
}))

router.patch('/api/store/folders/:id', route('folder save', async (req) => {
  const { storeId } = await storeCaller(req)
  await folderOf(storeId, req.params.id, 'id')
  check((await db().from('customer_folders').update({ measurements: measurementsOf(req.body?.measurements) })
    .eq('id', req.params.id).eq('store_id', storeId)).error)
  return { ok: true }
}))

router.post('/api/store/folder-photo', route('folder photo upload', async (req) => {
  const { storeId } = await storeCaller(req)
  const folder = await folderOf(storeId, req.body?.folderId, 'id')
  const path = `${storeId}/${folder.id}/photo-${crypto.randomUUID()}.jpg`
  await put(CUSTOMER_PHOTOS, path, image(req.body?.dataUri))
  check((await db().from('customer_folders').update({ photo_path: path }).eq('id', folder.id).eq('store_id', storeId)).error)
  return { path }
}))

/** Delete a customer: their photo and every result image, then the folder (results cascade). */
router.delete('/api/store/folders/:id', route('folder delete', async (req) => {
  const { storeId } = await storeCaller(req)
  if (!UUID.test(req.params.id)) throw new HttpError(404, 'This customer is no longer available.')
  const { data: row, error } = await db().from('customer_folders').select('id').eq('id', req.params.id).eq('store_id', storeId).maybeSingle()
  check(error)
  if (!row) return { ok: true }
  await removeFiles(CUSTOMER_PHOTOS, await listFolder(CUSTOMER_PHOTOS, `${storeId}/${row.id}`))
  check((await db().from('customer_folders').delete().eq('id', row.id).eq('store_id', storeId)).error)
  return { ok: true }
}))

/** "Delete my photos": the photo and every try-on (files and rows); the folder and measurements stay. */
router.post('/api/store/folders/:id/delete-photos', route('folder photos delete', async (req) => {
  const { storeId } = await storeCaller(req)
  const folder = await folderOf(storeId, req.params.id, 'id')
  const prefix = `${storeId}/${folder.id}`
  const { data: rows, error } = await db().from('customer_tryons').select('garment_path, result_path').eq('folder_id', folder.id).eq('store_id', storeId)
  check(error)
  const paths = new Set(await listFolder(CUSTOMER_PHOTOS, prefix))
  for (const r of rows ?? []) for (const p of [r.garment_path, r.result_path]) if (p?.startsWith(`${storeId}/`)) paths.add(p)
  await removeFiles(CUSTOMER_PHOTOS, [...paths])
  check((await db().from('customer_tryons').delete().eq('folder_id', folder.id).eq('store_id', storeId)).error)
  check((await db().from('customer_folders').update({ photo_path: null }).eq('id', folder.id).eq('store_id', storeId)).error)
  return { ok: true }
}))

router.get('/api/store/folders/:id/results', route('results read', async (req) => {
  const { storeId } = await storeCaller(req)
  const folder = await folderOf(storeId, req.params.id, 'id')
  const { data, error } = await db().from('customer_tryons')
    .select('id, folder_id, garment_name, garment_path, result_path, size_result, created_at')
    .eq('folder_id', folder.id).eq('store_id', storeId).order('created_at', { ascending: false })
  check(error)
  const rows = data ?? []
  const urls = await links(CUSTOMER_PHOTOS, rows.flatMap((r) => [r.garment_path, r.result_path]), STORE_LINK_SEC)
  return {
    results: rows.map((r) => ({
      id: r.id, folderId: r.folder_id, garmentName: r.garment_name ?? null,
      garmentUrl: (r.garment_path && urls.get(r.garment_path)) || null,
      resultUrl: (r.result_path && urls.get(r.result_path)) || null,
      sizeResult: r.size_result ?? null, createdAt: r.created_at,
    })),
  }
}))

/** Record a result: the garment image plus the try-on image and/or a size recommendation. */
router.post('/api/store/results', route('result save', async (req) => {
  const { user, storeId } = await storeCaller(req)
  const b = req.body ?? {}
  const folder = await folderOf(storeId, b.folderId, 'id')
  const id = crypto.randomUUID()
  const garmentPath = `${storeId}/${folder.id}/${id}-garment.jpg`
  await put(CUSTOMER_PHOTOS, garmentPath, image(b.garmentDataUri, 'garment image'))
  let resultPath = null
  if (b.resultDataUri) {
    resultPath = `${storeId}/${folder.id}/${id}-tryon.jpg`
    await put(CUSTOMER_PHOTOS, resultPath, image(b.resultDataUri, 'try-on image'))
  }
  check((await db().from('customer_tryons').insert({
    id, folder_id: folder.id, store_id: storeId,
    garment_name: typeof b.garmentName === 'string' ? b.garmentName.slice(0, 200) : null,
    garment_path: garmentPath, result_path: resultPath, size_result: b.sizeResult ?? null, created_by: user.id,
  })).error)
  return { id }
}))

router.patch('/api/store/results/:id', route('result size save', async (req) => {
  const { storeId } = await storeCaller(req)
  if (!UUID.test(req.params.id)) throw new HttpError(404, 'This result is no longer available.')
  const { data, error } = await db().from('customer_tryons').update({ size_result: req.body?.sizeResult ?? null })
    .eq('id', req.params.id).eq('store_id', storeId).select('id')
  check(error)
  if (!data?.length) throw new HttpError(404, 'This result is no longer available.')
  return { ok: true }
}))

router.delete('/api/store/folders/:folderId/results/:id', route('result delete', async (req) => {
  const { storeId } = await storeCaller(req)
  if (!UUID.test(req.params.id) || !UUID.test(req.params.folderId)) return { ok: true }
  const { data: row, error } = await db().from('customer_tryons').select('garment_path, result_path')
    .eq('id', req.params.id).eq('folder_id', req.params.folderId).eq('store_id', storeId).maybeSingle()
  check(error)
  if (!row) return { ok: true } // already gone (another device)
  await removeFiles(CUSTOMER_PHOTOS, [row.garment_path, row.result_path].filter((p) => p?.startsWith(`${storeId}/`)))
  check((await db().from('customer_tryons').delete().eq('id', req.params.id).eq('store_id', storeId)).error)
  return { ok: true }
}))

/** A link to one try-on image that works until the customer's folder expires (WhatsApp). */
router.get('/api/store/results/:id/link', route('result link', async (req) => {
  const { storeId } = await storeCaller(req)
  const folder = await folderOf(storeId, req.query.folderId, 'id, expires_at')
  if (!UUID.test(req.params.id)) throw new HttpError(404, 'This result is no longer available.')
  const { data: row, error } = await db().from('customer_tryons').select('result_path')
    .eq('id', req.params.id).eq('folder_id', folder.id).eq('store_id', storeId).maybeSingle()
  check(error)
  if (!row?.result_path) throw new HttpError(404, 'This result has no try-on image to send.')
  const ttl = Math.max(60 * 60, Math.floor((Date.parse(folder.expires_at) - Date.now()) / 1000))
  const url = (await links(CUSTOMER_PHOTOS, [row.result_path], ttl)).get(row.result_path)
  return { url, expiresAt: new Date(Date.now() + ttl * 1000).toISOString() }
}))

/** A stored customer photo as a data URI (the AI routes take base64 images). */
router.get('/api/store/image', route('stored image read', async (req) => {
  const { storeId } = await storeCaller(req)
  const path = String(req.query.path ?? '')
  if (!path.startsWith(`${storeId}/`)) throw new HttpError(403, 'That photo isn’t this store’s.')
  const { data, error } = await db().storage.from(CUSTOMER_PHOTOS).download(path)
  if (error) throw new HttpError(404, 'Could not open the stored photo.')
  return { dataUri: toDataUri(data) }
}))

router.get('/api/store/invoices', route('invoices read', async (req) => {
  const { storeId } = await storeCaller(req)
  const { data, error } = await db().from('b2b_subscriptions')
    .select('id, plan_id, started_at, renewal_at, amount_inr, payment_status, invoice_url')
    .eq('store_id', storeId).order('started_at', { ascending: false }).limit(24)
  if (error) return { invoices: [] } // table not created yet → empty state
  return { invoices: data ?? [] }
}))

// Devices: the SQL functions decide (they read auth.uid(), so they run as the login).

const text = (v, n) => (typeof v === 'string' ? v.slice(0, n) : null)

router.post('/api/store/device/register', route('device register', async (req) => {
  const { user } = await storeCaller(req)
  const b = req.body ?? {}
  const { data, error } = await db().asUser(user.id).rpc('register_store_device', {
    p_hardware_id: text(b.hardwareId, 200), p_id_source: text(b.idSource, 40), p_device_name: text(b.deviceName, 80),
    p_device_type: text(b.deviceType, 40), p_platform: text(b.platform, 40), p_app_version: text(b.appVersion, 40),
    p_legacy_code: text(b.legacyCode, 20), p_legacy_key: text(b.legacyKey, 100),
  })
  check(error)
  return { result: data }
}))

router.post('/api/store/device/heartbeat', route('device heartbeat', async (req) => {
  const { user } = await storeCaller(req)
  const b = req.body ?? {}
  const { data, error } = await db().asUser(user.id).rpc('device_heartbeat', {
    p_device_code: text(b.deviceCode, 20), p_device_key: text(b.deviceKey, 100),
    p_app_version: text(b.appVersion, 40), p_signed_out: b.signedOut === true,
  })
  check(error)
  return { result: data }
}))
