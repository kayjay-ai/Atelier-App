import { payTokenInHash } from './payReturn'

// Web only: the payment token the Android app put in the link to /checkout
// (backend/lib/payLink.mjs). While that page is open, API calls carry it instead
// of a sign-in (lib/api.ts), so whoever is signed in to this browser is left
// alone. Kept for this tab only: Cashfree's own pages can take the tab over and
// come back.

const KEY = 'atelier.pay.token'
let active: string | null = null

/** The token API calls should use now, or null (every page but /checkout). */
export const payToken = () => active

/** /checkout opened: take the token out of the address, or the one this tab already had. */
export function startPaying(): string | null {
  if (typeof window === 'undefined') return null
  const fresh = payTokenInHash(window.location.hash)
  try {
    if (fresh) window.sessionStorage.setItem(KEY, fresh)
    active = fresh ?? window.sessionStorage.getItem(KEY)
  } catch {
    active = fresh // storage blocked: works until the page is left
  }
  if (fresh) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
  return active
}

/** /checkout closed. The tab keeps the token, for coming back. */
export function stopPaying(): void {
  active = null
}
