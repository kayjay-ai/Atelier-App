import { serviceDb, isMissingSchema } from './db.mjs'

// =============================================================================
// Shopper consent and age (the Atelier app, D2C; database/migrations/shopper-consent.sql).
// The privacy policy: "Atelier asks you to confirm that you are 18 or older"
// and "we ask for your consent before processing your photos and measurements.
// You can withdraw it at any time by deleting your photos or contacting us."
//   grant    POST /api/account/consent (routes/account.mjs)
//   withdraw Privacy > Delete my photos (routes/account.mjs)
//   enforced before every AI feature for shoppers (routes/ai.mjs)
// Stores, owners and embed users are not shoppers: their business is the Data
// Fiduciary and handles consent itself (Customer Data Protection Terms).
// =============================================================================

/** The privacy policy version a shopper agrees to (frontend/lib/legal.ts PRIVACY_POLICY.effective). */
export const CONSENT_VERSION = '2026-12-22'

/** Atelier is for people aged 18 and over. */
export const MIN_AGE = 18

/** Today's date in India as YYYY-MM-DD. */
function todayIst(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** Whole years from a YYYY-MM-DD date of birth to today in India, or null when it can't be read. */
export function ageOn(dob, now = new Date()) {
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dob ?? ''))
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayIst(now))
  if (!b || !t) return null
  const [by, bm, bd] = b.slice(1).map(Number)
  const [ty, tm, td] = t.slice(1).map(Number)
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0)
}

/** True when the date of birth is known and under MIN_AGE. */
export const isUnderAge = (dob, now) => {
  const age = ageOn(dob, now)
  return age !== null && age < MIN_AGE
}

/**
 * The shopper's consent state:
 * { tracked, consentAt, version, dateOfBirth }. tracked is false until
 * shopper-consent.sql runs; nothing is asked or enforced then.
 */
export async function getConsent(userId) {
  const db = serviceDb()
  if (!db) return { tracked: false, consentAt: null, version: null, dateOfBirth: null }
  let { data, error } = await db.from('profiles').select('date_of_birth, consent_at, consent_version').eq('id', userId).maybeSingle()
  if (error && isMissingSchema(error)) {
    ;({ data, error } = await db.from('profiles').select('date_of_birth').eq('id', userId).maybeSingle())
    if (error && isMissingSchema(error)) return { tracked: false, consentAt: null, version: null, dateOfBirth: null }
    if (error) throw error
    return { tracked: false, consentAt: null, version: null, dateOfBirth: data?.date_of_birth ?? null }
  }
  if (error) throw error
  return { tracked: true, consentAt: data?.consent_at ?? null, version: data?.consent_version ?? null, dateOfBirth: data?.date_of_birth ?? null }
}

/** A refusal the route sends as it is. */
export class ConsentError extends Error {
  constructor(status, message, code) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Record the shopper's consent (they confirmed 18+ and agreed). Returns { consentAt, version }. */
export async function grantConsent(userId) {
  const db = serviceDb()
  if (!db) throw new ConsentError(503, 'This isn’t available right now. Try again in a few minutes.', 'no_database')
  const current = await getConsent(userId)
  if (!current.tracked) throw new ConsentError(503, 'This isn’t available right now. Try again in a few minutes.', 'not_set_up')
  if (!current.dateOfBirth) throw new ConsentError(400, 'Add your date of birth first.', 'needs_dob')
  if (isUnderAge(current.dateOfBirth)) throw new ConsentError(403, 'Atelier is for people aged 18 and over.', 'under_age')
  const consentAt = new Date().toISOString()
  const { error } = await db.from('profiles')
    .update({ consent_at: consentAt, consent_version: CONSENT_VERSION, updated_at: consentAt }).eq('id', userId)
  if (error) throw error
  await logEvent(db, userId, 'grant')
  return { consentAt, version: CONSENT_VERSION }
}

/** Withdraw the shopper's consent (Delete my photos). No-op before the migration. */
export async function withdrawConsent(userId) {
  const db = serviceDb()
  if (!db) return
  const { data, error } = await db.from('profiles')
    .update({ consent_at: null, consent_version: null }).eq('id', userId).not('consent_at', 'is', null).select('id')
  if (error) {
    if (isMissingSchema(error)) return
    throw error
  }
  if (data?.length) await logEvent(db, userId, 'withdraw')
}

async function logEvent(db, userId, action) {
  const { error } = await db.from('consent_events').insert({ user_id: userId, action, version: action === 'grant' ? CONSENT_VERSION : null })
  if (error && !isMissingSchema(error)) console.warn(`[Atelier] consent ${action} not logged:`, error.message)
}

/**
 * Why a shopper may not use the AI features yet, or null. Fails open (null)
 * when the profile can't be read: the app shows the same steps itself.
 * { reason: 'under_age' | 'consent_required', message }
 */
export async function shopperBlock(userId) {
  let c
  try {
    c = await getConsent(userId)
  } catch (err) {
    console.warn('[Atelier] consent check failed — allowing this call:', err?.message)
    return null
  }
  if (isUnderAge(c.dateOfBirth)) return { reason: 'under_age', message: 'Atelier is for people aged 18 and over.' }
  if (c.tracked && !c.consentAt) {
    return { reason: 'consent_required', message: 'Please agree to how Atelier uses your photos and measurements first — reopen the app to see it.' }
  }
  return null
}
