import { Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import Constants from 'expo-constants'
import * as Application from 'expo-application'
import * as SecureStore from 'expo-secure-store'
import { supabase } from './supabaseClient'

// ─── This tablet's identity (B2B device tracking) ─────────────────────────────
// Every store sign-in (and app start) looks the tablet up in b2b_devices by its
// own identifier, so the same tablet keeps the same 6-digit device code across
// sign-ins, app resets and reinstalls (supabase/migrations/device-identity.sql):
//   Android  the Android ID (same until a factory reset)
//   iOS/iPad the IDFV, kept in the Keychain: iOS resets the IDFV once every
//            app of ours is uninstalled, the Keychain entry survives that
//   web      a random id kept in the browser
// register_store_device() returns this store's row for the tablet: the
// existing one, or a new one (new UUID, new code, new key). The app keeps that
// registration in SecureStore and sends the code + key with the heartbeat
// (lib/heartbeat.ts); the key also goes in X-Atelier-Device so the API server
// finds the same row.

export type IdSource = 'android_id' | 'ios_idfv' | 'install_random'
export interface RegisteredDevice { id: string | null; code: string; key: string; storeId: string }

const HARDWARE = 'atelier.hardwareId' // "<source>:<id>"
const REGISTRATION = 'atelier.device' // JSON RegisteredDevice
// Saved by app versions before device-identity: adopted once, then removed.
const LEGACY = ['atelier.deviceKey', 'atelier.deviceCode', 'atelier.deviceStore'] as const

const native = Platform.OS === 'ios' || Platform.OS === 'android'
const secureOpts: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK }

// SecureStore on the tablet (Keychain / Keystore); the browser has no secure
// store, so web uses AsyncStorage (localStorage). Never throws.
async function readItem(key: string): Promise<string | null> {
  try {
    return native ? await SecureStore.getItemAsync(key, secureOpts) : await AsyncStorage.getItem(key)
  } catch {
    return null
  }
}
async function writeItem(key: string, value: string): Promise<void> {
  try {
    if (native) await SecureStore.setItemAsync(key, value, secureOpts)
    else await AsyncStorage.setItem(key, value)
  } catch {}
}
async function removeItem(key: string): Promise<void> {
  try {
    if (native) await SecureStore.deleteItemAsync(key, secureOpts)
    else await AsyncStorage.removeItem(key)
  } catch {}
}

// Crypto-strength randomness where the platform has it.
function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n)
  const c = (globalThis as any).crypto
  if (c?.getRandomValues) c.getRandomValues(out)
  else for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256)
  return out
}
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const randomId = (len: number) => Array.from(randomBytes(len), (b) => ALPHABET[b & 63]).join('')
const ID_RE = /^[A-Za-z0-9._:-]{8,128}$/
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ─── The tablet's identifier ─────────────────────────────────────────────────

let hardware: Promise<{ id: string; source: IdSource }> | null = null

async function nativeId(): Promise<{ id: string; source: IdSource } | null> {
  try {
    if (Platform.OS === 'android') {
      const id = Application.getAndroidId()
      return id && ID_RE.test(id) ? { id, source: 'android_id' } : null
    }
    if (Platform.OS === 'ios') {
      // May be null right after a restart, before the first unlock: ask again.
      for (let attempt = 0; attempt < 3; attempt++) {
        const id = await Application.getIosIdForVendorAsync()
        if (id && ID_RE.test(id)) return { id, source: 'ios_idfv' }
        await wait(500)
      }
    }
  } catch {}
  return null
}

async function loadHardwareId(): Promise<{ id: string; source: IdSource }> {
  const saved = await readItem(HARDWARE)
  const m = saved ? /^(android_id|ios_idfv|install_random):(.+)$/.exec(saved) : null
  if (m && ID_RE.test(m[2])) return { source: m[1] as IdSource, id: m[2] }
  const found = (await nativeId()) ?? { id: randomId(32), source: 'install_random' as const }
  await writeItem(HARDWARE, `${found.source}:${found.id}`)
  return found
}

/** This tablet's identifier (Android ID / IDFV / random on web), loaded once. */
export function getHardwareId(): Promise<{ id: string; source: IdSource }> {
  if (!hardware) hardware = loadHardwareId()
  return hardware
}

// ─── The registration (b2b_devices row) ──────────────────────────────────────

let cached: RegisteredDevice | null = null

function parseRegistration(raw: string | null): RegisteredDevice | null {
  try {
    const r = raw ? JSON.parse(raw) : null
    return r && /^\d{6}$/.test(r.code) && /^[A-Za-z0-9_-]{8,64}$/.test(r.key) && typeof r.storeId === 'string'
      ? { id: typeof r.id === 'string' ? r.id : null, code: r.code, key: r.key, storeId: r.storeId }
      : null
  } catch {
    return null
  }
}

async function save(device: RegisteredDevice): Promise<RegisteredDevice> {
  cached = device
  await writeItem(REGISTRATION, JSON.stringify(device))
  return device
}

/** The registration an older app version saved, if any. */
async function legacyRegistration(): Promise<RegisteredDevice | null> {
  try {
    const [key, code, storeId] = await Promise.all(LEGACY.map((k) => AsyncStorage.getItem(k)))
    return key && code && storeId && /^\d{6}$/.test(code) ? { id: null, code, key, storeId } : null
  } catch {
    return null
  }
}

/** This tablet's saved registration, or null if it has none yet. */
export async function getRegisteredDevice(): Promise<RegisteredDevice | null> {
  if (cached) return cached
  const saved = parseRegistration(await readItem(REGISTRATION)) ?? (await legacyRegistration())
  if (saved) cached = saved
  return saved
}

/** The device key if it's already loaded — for request headers without awaiting storage. */
export function deviceKeySync(): string | null {
  return cached?.key ?? null
}

/** The device key of the saved registration, or null before the first registration. */
export async function getDeviceKey(): Promise<string | null> {
  return (await getRegisteredDevice())?.key ?? null
}

const missingFunction = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message ?? ''))

/**
 * Ask the database for this tablet's row in this store: found by its
 * identifier (or its pre-update registration), else created. Returns
 * undefined when the function isn't installed yet, null on other failures.
 */
async function registerByIdentifier(storeId: string): Promise<RegisteredDevice | null | undefined> {
  const { id, source } = await getHardwareId()
  const legacy = await legacyRegistration()
  const { data, error } = await supabase.rpc('register_store_device', {
    p_hardware_id: id,
    p_id_source: source,
    p_device_name: deviceName(),
    p_device_type: deviceKind(),
    p_platform: devicePlatform(),
    p_app_version: appVersion(),
    p_legacy_code: legacy?.storeId === storeId ? legacy.code : null,
    p_legacy_key: legacy?.storeId === storeId ? legacy.key : null,
  })
  if (missingFunction(error)) return undefined
  if (error || !data?.ok) {
    console.warn('[Atelier] device registration failed:', error?.message ?? data?.error)
    return null
  }
  const device = await save({ id: data.device_id, code: data.device_code, key: data.device_key, storeId: data.store_id ?? storeId })
  if (legacy) {
    try { await AsyncStorage.multiRemove([...LEGACY]) } catch {}
  }
  return device
}

/**
 * Before supabase/migrations/device-identity.sql is applied: insert a row
 * directly with a code + key made here (the old registration). A code that is
 * already taken is drawn again.
 */
async function registerDirectly(storeId: string): Promise<RegisteredDevice | null> {
  const key = randomId(48)
  for (let attempt = 0; attempt < 5; attempt++) {
    const b = randomBytes(4)
    const code = String((((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0) % 1_000_000).padStart(6, '0')
    const { error } = await supabase.from('b2b_devices').insert({
      device_code: code,
      device_key: key,
      store_id: storeId,
      device_name: deviceName(),
      device_type: deviceKind(),
      platform: devicePlatform(),
      app_version: appVersion(),
      first_seen_at: new Date().toISOString(),
    })
    if (!error) return save({ id: null, code, key, storeId })
    // 23505 = unique violation; only a clashing code is worth another draw.
    if (error.code === '23505' && /device_code/.test(`${error.message} ${error.details ?? ''}`)) continue
    console.warn('[Atelier] device registration failed:', error.message)
    return null
  }
  console.warn('[Atelier] device registration failed: no free device code after 5 tries')
  return null
}

// One check with the database per store per app run; sign-in and the first
// heartbeat share it.
const confirmed = new Map<string, Promise<RegisteredDevice | null>>()

async function register(storeId: string): Promise<RegisteredDevice | null> {
  try {
    const found = await registerByIdentifier(storeId)
    if (found !== undefined) return found
    const saved = await getRegisteredDevice()
    return saved?.storeId === storeId ? saved : await registerDirectly(storeId)
  } catch {
    return null
  }
}

/**
 * This tablet's registration for the store that signed in. Checked against
 * b2b_devices once per app run; offline, the saved registration for this
 * store is used.
 */
export async function ensureDeviceRegistered(storeId: string): Promise<RegisteredDevice | null> {
  let pending = confirmed.get(storeId)
  if (!pending) {
    pending = register(storeId)
    confirmed.set(storeId, pending)
  }
  const device = await pending
  if (device) return device
  confirmed.delete(storeId) // failed: ask again next time
  const saved = await getRegisteredDevice()
  return saved?.storeId === storeId ? saved : null
}

/** Register again (the server said unknown_device: the row was removed or no longer matches). */
export async function reRegisterDevice(storeId: string): Promise<RegisteredDevice | null> {
  cached = null
  await removeItem(REGISTRATION)
  try { await AsyncStorage.multiRemove([...LEGACY]) } catch {}
  confirmed.delete(storeId)
  return ensureDeviceRegistered(storeId)
}

function webKind(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)
  return ipad ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : 'Browser'
}

/** iPad / iPhone / Android / Browser — b2b_devices.device_type. */
export function deviceKind(): string {
  if (Platform.OS === 'web') return webKind()
  return Platform.OS === 'ios' ? ((Platform as any).isPad ? 'iPad' : 'iPhone') : 'Android'
}

/** A readable default name, e.g. "iPad (Safari)"; the admin can rename it. */
export function deviceName(): string {
  if (Platform.OS === 'web') {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
    const browser = /CriOS|Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : /Firefox/.test(ua) ? 'Firefox' : 'web'
    return `${webKind()} (${browser})`
  }
  return Constants.deviceName || (Platform.OS === 'ios' ? 'iPad' : 'Android tablet')
}

export const devicePlatform = (): string => (Platform.OS === 'web' ? 'web' : `${Platform.OS} ${Platform.Version}`)
export const appVersion = (): string => Constants.expoConfig?.version ?? 'unknown'
