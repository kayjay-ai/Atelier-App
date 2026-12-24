// The links between the Android app and the website's checkout page
// (app/checkout.tsx). Pure module (no React Native), so it is unit-tested.

/** Who is paying: a shopper buying a credit pack, or a store its plan or top-ups. */
export type PayKind = 'shopper' | 'store'

const ORDER = { shopper: /^atelier_[A-Za-z0-9_]{1,80}$/, store: /^b2b_[A-Za-z0-9_]{1,80}$/ }
const MANDATE = /^b2bsub_[A-Za-z0-9_]{1,120}$/

/** The link that opens the app where the credits show: Premium, or a store's Plan & Credits. */
export function appLink(kind: PayKind, back: { orderId?: string | null; autopay?: string | null } = {}): string {
  const base = kind === 'store' ? 'atelier://store/plan' : 'atelier://premium'
  if (back.orderId && ORDER[kind].test(back.orderId)) return `${base}?order_id=${back.orderId}`
  if (kind === 'store' && back.autopay && MANDATE.test(back.autopay)) return `${base}?autopay=${back.autopay}`
  return base
}

/** The order named in a link back to the app, or null. */
export function orderInLink(url: string | null | undefined): string | null {
  const id = /[?&]order_id=([A-Za-z0-9_]+)(?:[&#]|$)/.exec(url ?? '')?.[1]
  return id && (ORDER.shopper.test(id) || ORDER.store.test(id)) ? id : null
}

/** Whose order this is, from its id (Cashfree's return names only the order). */
export function kindOfOrder(orderId: string | null | undefined): PayKind | null {
  if (!orderId) return null
  return ORDER.shopper.test(orderId) ? 'shopper' : ORDER.store.test(orderId) ? 'store' : null
}

/** The payment token after # in the link the app opened, or null. */
export function payTokenInHash(hash: string): string | null {
  return /(?:^#|&)pay=(atelier-pay\.[A-Za-z0-9_-]{20,600})(?:&|$)/.exec(hash)?.[1] ?? null
}
