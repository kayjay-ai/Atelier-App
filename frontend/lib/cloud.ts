import { auth } from './auth'
import { apiCall } from './api'
import type { Measurements, ColorAnalysisResult, SizeResult, VerdictResult, StyleReport } from './types'

// ─── The shopper's saved data, through the Atelier API ───────────────────────
// Profile, reference photo and History (try-on images, size and verdict
// results). The API keeps them in the database and photo storage
// (backend/routes/appData.mjs, /api/me/*); each call reaches only the signed-in
// shopper's own data.

// RFC-4122 v4 UUID. React Native's Hermes engine has no `crypto.randomUUID`.
export function uuidv4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/** Current signed-in user id, or null. Uses the saved session (no network unless it needs renewing). */
export async function getCurrentUserId(): Promise<string | null> {
  try {
    const { data } = await auth.getSession()
    return data.session?.user?.id ?? null
  } catch {
    return null
  }
}

export interface CloudProfile {
  name?: string
  dateOfBirth?: string          // YYYY-MM-DD
  measurements?: Measurements
  colorAnalysis?: ColorAnalysisResult
  styleReport?: StyleReport
  photoPath?: string
  notifyEmail?: boolean
  notifyPush?: boolean
  /** False when the b2c-app.sql columns don't exist yet (skip onboarding checks). */
  hasAccountColumns: boolean
  /** When the shopper confirmed 18+ and agreed to photo and measurement processing (shopper-consent.sql). */
  consentAt?: string
  /** False until shopper-consent.sql runs (skip the consent step). */
  hasConsentColumns: boolean
}

// userId: the signed-in shopper (the API answers for the session's own account).
export async function fetchProfile(_userId: string): Promise<CloudProfile | null> {
  try {
    const { profile: row } = await apiCall<{ profile: any | null }>('GET', '/api/me/profile')
    if (!row) return null
    return {
      // Sign-up stores the email as the name until the user sets one.
      name: row.name && row.name !== row.email ? row.name : undefined,
      dateOfBirth: row.date_of_birth ?? undefined,
      measurements: row.measurements ?? undefined,
      colorAnalysis: row.color_analysis ?? undefined,
      styleReport: row.style_profile?.style && row.style_profile?.color ? row.style_profile : undefined,
      photoPath: row.photo_path ?? undefined,
      notifyEmail: row.notify_email ?? true,
      notifyPush: row.notify_push ?? true,
      hasAccountColumns: 'date_of_birth' in row,
      consentAt: row.consent_at ?? undefined,
      hasConsentColumns: 'consent_at' in row,
    }
  } catch {
    return null
  }
}

/** Only writes the fields you provide — other columns are untouched. */
export async function upsertProfile(
  _userId: string,
  _email: string,
  data: {
    name?: string
    dateOfBirth?: string | null
    measurements?: Measurements | null
    colorAnalysis?: ColorAnalysisResult | null
    styleReport?: StyleReport | null
    photoPath?: string | null
    notifyEmail?: boolean
    notifyPush?: boolean
  },
): Promise<void> {
  await apiCall('PATCH', '/api/me/profile', data)
}

export async function uploadUserPhoto(_userId: string, dataUri: string): Promise<string | null> {
  try {
    const { path } = await apiCall<{ path: string }>('POST', '/api/me/photo', { dataUri })
    return path
  } catch (err) {
    console.warn('[Atelier] Photo upload failed:', err)
    return null
  }
}

export interface CloudTryOn {
  id: string
  productId: string
  productName: string
  garmentColor?: string
  imageUrl: string
  demo: boolean
  retailerProductUrl?: string
  garmentSource?: string
  garmentUrl?: string           // link to the garment image
  garmentBrand?: string
  sizeResult?: SizeResult | null
  verdictResult?: VerdictResult | null
  createdAt: string
}

/**
 * Save a generated try-on to History. Every result — try-on image, size,
 * verdict — merges onto ONE row per garment check (productId = the local check
 * id), whatever order they arrive in. Throws on a real failure so the caller
 * can surface an error; returns null only for no-op cases (a demo image).
 */
export async function saveTryOnToCloud(
  _userId: string,
  payload: {
    productId: string
    productName: string
    garmentColor?: string
    imageDataUri: string
    garmentDataUri?: string     // the garment picture, shown next to the try-on in History
    garmentBrand?: string
    demo?: boolean
    retailerProductUrl?: string
    garmentSource?: string
    sizeResult?: SizeResult | null
    verdictResult?: VerdictResult | null
  },
): Promise<CloudTryOn | null> {
  // Only real (data-URI) images can be saved; demo images are server paths.
  if (!payload.imageDataUri.startsWith('data:')) return null
  const { item } = await apiCall<{ item: CloudTryOn | null }>('POST', '/api/me/history/tryon', {
    ...payload,
    garmentDataUri: payload.garmentDataUri?.startsWith('data:') ? payload.garmentDataUri : undefined,
  })
  if (!item) return null
  return {
    ...item,
    retailerProductUrl: item.retailerProductUrl ?? payload.retailerProductUrl,
    garmentSource: item.garmentSource ?? payload.garmentSource,
    garmentUrl: item.garmentUrl ?? payload.garmentDataUri,
    sizeResult: item.sizeResult ?? payload.sizeResult ?? null,
    verdictResult: item.verdictResult ?? payload.verdictResult ?? null,
  }
}

/**
 * Write the size and/or verdict result onto the ONE History row for a garment
 * check (productId = the local check id). Throws on failure so the caller can
 * surface an error + retry.
 */
export async function saveHistoryResults(
  _userId: string,
  productId: string,
  fields: {
    sizeResult?: SizeResult | null
    verdictResult?: VerdictResult | null
    garmentSource?: string
    garmentName?: string
  },
): Promise<void> {
  await apiCall('POST', '/api/me/history/results', { productId, ...fields })
}

export async function listTryOnsFromCloud(_userId: string): Promise<CloudTryOn[]> {
  try {
    const { items } = await apiCall<{ items: CloudTryOn[] }>('GET', '/api/me/history')
    return items ?? []
  } catch (err) {
    console.warn('[Atelier] Could not load History:', err)
    return []
  }
}

/** Delete a History item and its images. Throws on failure so History can keep the item and say so. */
export async function deleteTryOnFromCloud(_userId: string, id: string): Promise<void> {
  await apiCall('DELETE', `/api/me/history/${encodeURIComponent(id)}`)
}

/** The saved reference photo as a data URI, or null. */
export async function downloadUserPhoto(photoPath: string): Promise<string | null> {
  try {
    const { dataUri } = await apiCall<{ dataUri: string | null }>('GET', `/api/me/photo?path=${encodeURIComponent(photoPath)}`)
    return dataUri
  } catch {
    return null
  }
}
