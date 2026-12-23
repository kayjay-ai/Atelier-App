// Google Play Billing in the Android app (lib/playBilling.android.ts). This file
// is what the web app and iOS get: Google Play isn't there, so nothing is sold
// through it. Both files export the same names.
//
// The server decides everything (backend/lib/playBilling.mjs): the app only
// starts Google Play's purchase flow and sends the purchase token to the server,
// which verifies it with Google before granting anything.

/** A Google Play product as the app shows it: the price comes from Google Play. */
export interface PlayProduct {
  id: string
  /** Localised price with currency, e.g. "₹350.00" ("₹8,000.00/month" style for a plan's base price). */
  displayPrice: string
  /** Subscriptions: the base plan's offer token, needed to buy it. */
  offerToken?: string | null
}

/** What the app passes to Google Play to buy something. */
export interface PlayBuyRequest {
  productId: string
  type: 'in-app' | 'subs'
  /** obfuscatedAccountId: the user's id (the server checks it). */
  accountId: string
  /** obfuscatedProfileId: the store's id, for store purchases. */
  profileId?: string | null
  /** Subscriptions: the base plan's offer token. */
  offerToken?: string | null
  /** A plan change: the subscription it replaces. */
  replace?: { oldProductId: string; purchaseToken: string; mode: 'charge-full-price' | 'deferred' } | null
}

/** A purchase Google Play completed (or is waiting to be paid for). */
export interface PlayPurchase {
  productId: string
  purchaseToken: string
  pending: boolean
  /** Only for finishPlayPurchase. */
  raw: unknown
}

export type PlayOutcome =
  | { kind: 'purchased'; purchase: PlayPurchase }
  /** Google Play takes the money later (e.g. a cash payment): the server adds it when it arrives. */
  | { kind: 'pending'; purchase: PlayPurchase | null }
  /** The user chose Cashfree on Google's choice screen (India): pay with Cashfree, sending this token. */
  | { kind: 'alternative'; token: string; products: string[] }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string }

/** True where Google Play Billing exists (the Android app). */
export const playSupported = false

/** Connect to Google Play (userChoice: Google's choice screen for users in India). */
export async function connectPlay(_userChoice: boolean): Promise<boolean> {
  return false
}

/** Prices and offer tokens from Google Play, by product id (missing = not set up in Play Console). */
export async function playProducts(_ids: string[], _type: 'in-app' | 'subs'): Promise<Record<string, PlayProduct>> {
  return {}
}

export async function buyOnPlay(_req: PlayBuyRequest): Promise<PlayOutcome> {
  return { kind: 'error', message: 'Google Play isn’t available here.' }
}

/** After the server granted it: consume (one-time products) or acknowledge (subscriptions). */
export async function finishPlayPurchase(_purchase: PlayPurchase, _consumable: boolean): Promise<void> {}

/** Purchases Google Play still holds unfinished (e.g. the app closed before the server saw them). */
export async function unfinishedPlayPurchases(): Promise<PlayPurchase[]> {
  return []
}

/** Open Google Play's subscription page (manage or cancel a plan billed by Google Play). */
export async function openPlaySubscriptions(_productId?: string | null, _packageName?: string | null): Promise<void> {}
