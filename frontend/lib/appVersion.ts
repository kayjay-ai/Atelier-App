// Which installed app versions may still run. The API says the oldest one
// allowed (GET /api/app/version, MIN_APP_VERSION on the server); an older
// iPad or phone build shows a blocking "Please update" screen
// (lib/updateGate.tsx). The web always runs the newest version, so it never asks.
// Pure module (no React Native), so it is unit-tested.

export type VersionPolicy = {
  minVersion: string | null
  storeUrl: { android: string | null; ios: string | null }
}

const parts = (v: string) => v.trim().split('.').map((p) => {
  const n = Number.parseInt(p, 10)
  return Number.isFinite(n) ? n : 0
})

/** True when `current` (e.g. "1.0.3") is older than `min` (e.g. "1.1"). Unknown versions are never blocked. */
export function isOlder(current: string | null | undefined, min: string | null | undefined): boolean {
  if (!current || !min || !/^\d+(\.\d+)*$/.test(current.trim()) || !/^\d+(\.\d+)*$/.test(min.trim())) return false
  const a = parts(current)
  const b = parts(min)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    if (x !== y) return x < y
  }
  return false
}

/** The server's policy, or null when it can't be read (then nothing is blocked). */
export async function fetchVersionPolicy(apiBase: string): Promise<VersionPolicy | null> {
  try {
    const res = await fetch(`${apiBase.replace(/\/$/, '')}/api/app/version`)
    if (!res.ok) return null
    const body = await res.json() as Partial<VersionPolicy>
    return {
      minVersion: typeof body.minVersion === 'string' ? body.minVersion : null,
      storeUrl: { android: body.storeUrl?.android ?? null, ios: body.storeUrl?.ios ?? null },
    }
  } catch {
    return null
  }
}
