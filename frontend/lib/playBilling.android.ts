// Google Play Billing on Android (expo-iap, Play Billing Library 9). Same names
// as lib/playBilling.ts; see there for what each does.
//
// Every purchase starts in Google Play's billing flow. With user choice billing
// on (the server's play.userChoice), Google shows users in India a choice
// screen: Google Play, or Cashfree. Choosing Cashfree fires
// userChoiceBillingListenerAndroid with a token instead of a purchase; the
// caller then pays with Cashfree and sends the token with the order, and the
// server reports the payment to Google. Users outside India only see Google Play.
import {
  ErrorCode, endConnection, fetchProducts, finishTransaction, getAvailablePurchases, initConnection,
  purchaseErrorListener, purchaseUpdatedListener, requestPurchase, userChoiceBillingListenerAndroid,
  deepLinkToSubscriptions,
  type Purchase, type UserChoiceBillingDetails,
} from 'expo-iap'
import type { PlayBuyRequest, PlayOutcome, PlayProduct, PlayPurchase } from './playBilling'

export type { PlayBuyRequest, PlayOutcome, PlayProduct, PlayPurchase } from './playBilling'

export const playSupported = true

let connected: { userChoice: boolean; ready: Promise<boolean> } | null = null
let listening = false

// The one purchase flow in progress: Google Play allows one at a time.
let waiter: { productId: string; done: (o: PlayOutcome) => void } | null = null

const asPurchase = (p: Purchase): PlayPurchase => ({
  productId: p.productId,
  purchaseToken: p.purchaseToken ?? '',
  pending: p.purchaseState === 'pending',
  raw: p,
})

function settle(o: PlayOutcome) {
  const w = waiter
  waiter = null
  w?.done(o)
}

function listen() {
  if (listening) return
  listening = true
  purchaseUpdatedListener((p: Purchase) => {
    if (!waiter || p.productId !== waiter.productId || !p.purchaseToken) return
    const purchase = asPurchase(p)
    settle(purchase.pending ? { kind: 'pending', purchase } : { kind: 'purchased', purchase })
  })
  purchaseErrorListener((e: { code?: string; message?: string }) => {
    if (!waiter) return
    settle(e.code === ErrorCode.UserCancelled ? { kind: 'cancelled' } : { kind: 'error', message: playErrorText(e) })
  })
  userChoiceBillingListenerAndroid((d: UserChoiceBillingDetails) => {
    if (!waiter || !d?.externalTransactionToken) return
    settle({ kind: 'alternative', token: d.externalTransactionToken, products: d.products ?? [] })
  })
}

function playErrorText(e: { code?: string; message?: string }): string {
  switch (e?.code) {
    case ErrorCode.AlreadyOwned: return 'Google Play says you already own this. Wait a moment, then reopen this screen.'
    case ErrorCode.ItemUnavailable: case ErrorCode.SkuNotFound: return 'This isn’t available on Google Play right now.'
    case ErrorCode.NetworkError: case ErrorCode.ServiceDisconnected: case ErrorCode.ServiceTimeout:
      return 'Couldn’t reach Google Play. Check your connection and try again.'
    case ErrorCode.BillingUnavailable: case ErrorCode.IapNotAvailable:
      return 'Google Play billing isn’t available on this device. Make sure the Play Store is installed and signed in.'
    default: return e?.message || 'Google Play couldn’t complete the purchase. Please try again.'
  }
}

export async function connectPlay(userChoice: boolean): Promise<boolean> {
  if (connected?.userChoice === userChoice) return connected.ready
  const previous = connected
  const ready = (async () => {
    if (previous) await previous.ready.then((ok) => (ok ? endConnection().catch(() => false) : false))
    listen()
    try {
      return await initConnection(userChoice ? { enableBillingProgramAndroid: 'user-choice-billing' } : undefined)
    } catch {
      // Not enrolled in user choice billing (or an older Play Store): Google Play only.
      if (!userChoice) return false
      try { return await initConnection() } catch { return false }
    }
  })()
  connected = { userChoice, ready }
  const ok = await ready
  if (!ok && connected?.ready === ready) connected = null // try again next time
  return ok
}

export async function playProducts(ids: string[], type: 'in-app' | 'subs'): Promise<Record<string, PlayProduct>> {
  const out: Record<string, PlayProduct> = {}
  const skus = ids.filter(Boolean)
  if (!skus.length || !connected || !(await connected.ready)) return out
  try {
    const list = (await fetchProducts({ skus, type })) ?? []
    for (const p of list as any[]) {
      if (!p?.id || (p.productStatusAndroid && p.productStatusAndroid !== 'ok')) continue
      if (type === 'subs') {
        // The base plan itself (no offer id), not a discount offer on it.
        const offers: any[] = p.subscriptionOffers ?? []
        const base = offers.find((o) => !o.id || o.id === o.basePlanIdAndroid) ?? offers[0]
        if (!base?.offerTokenAndroid) continue
        out[p.id] = { id: p.id, displayPrice: base.displayPrice || p.displayPrice, offerToken: base.offerTokenAndroid }
      } else {
        out[p.id] = { id: p.id, displayPrice: p.displayPrice }
      }
    }
  } catch {
    // No prices: the caller shows the product as unavailable.
  }
  return out
}

export async function buyOnPlay(req: PlayBuyRequest): Promise<PlayOutcome> {
  if (!connected || !(await connected.ready)) {
    return { kind: 'error', message: 'Couldn’t reach Google Play. Make sure the Play Store is installed and signed in.' }
  }
  if (waiter) return { kind: 'error', message: 'Another purchase is still open. Finish or close it first.' }
  return new Promise<PlayOutcome>((resolve) => {
    waiter = { productId: req.productId, done: resolve }
    const google: Record<string, unknown> = {
      skus: [req.productId],
      obfuscatedAccountId: req.accountId,
      ...(req.profileId ? { obfuscatedProfileId: req.profileId } : {}),
    }
    if (req.type === 'subs') {
      if (req.offerToken) google.subscriptionOffers = [{ sku: req.productId, offerToken: req.offerToken }]
      if (req.replace) {
        google.purchaseToken = req.replace.purchaseToken
        google.subscriptionProductReplacementParams = { oldProductId: req.replace.oldProductId, replacementMode: req.replace.mode }
      }
    }
    requestPurchase({ request: { google } as any, type: req.type })
      .then((result) => {
        // Some flows answer here rather than through the listener.
        const list = (Array.isArray(result) ? result : result ? [result] : []) as Purchase[]
        const p = list.find((x) => x.productId === req.productId && x.purchaseToken)
        if (p && waiter?.productId === req.productId) {
          const purchase = asPurchase(p)
          settle(purchase.pending ? { kind: 'pending', purchase } : { kind: 'purchased', purchase })
        }
      })
      .catch((e: any) => {
        if (waiter?.productId !== req.productId) return
        settle(e?.code === ErrorCode.UserCancelled ? { kind: 'cancelled' } : { kind: 'error', message: playErrorText(e) })
      })
  })
}

export async function finishPlayPurchase(purchase: PlayPurchase, consumable: boolean): Promise<void> {
  try {
    await finishTransaction({ purchase: purchase.raw as Purchase, isConsumable: consumable })
  } catch {
    // The server consumes / acknowledges too; already done is fine.
  }
}

export async function unfinishedPlayPurchases(): Promise<PlayPurchase[]> {
  if (!connected || !(await connected.ready)) return []
  try {
    const list = await getAvailablePurchases()
    return (list ?? []).filter((p) => !!p.purchaseToken).map(asPurchase)
  } catch {
    return []
  }
}

export async function openPlaySubscriptions(productId?: string | null, packageName?: string | null): Promise<void> {
  try {
    await deepLinkToSubscriptions({ skuAndroid: productId ?? undefined, packageNameAndroid: packageName ?? 'com.quasar.ateliermobile' })
  } catch {
    // Nothing to do: the Play Store's own menu still has it.
  }
}
