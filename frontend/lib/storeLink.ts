// ─── Where a store notification goes when it is tapped ────────────────────────
// `link` on a notification is one of:
//   { url: 'https://…' }                        a web page, opened outside the app
//   { screen: 'tryon' | 'customers' | 'plan' | 'company' }   a tab of the store app
//   { screen: 'customer', folderId: '…' }       one customer's folder
// Links are typed by people in Atelier's admin, so anything else is ignored.

export interface StoreNotificationLink { screen?: string; folderId?: string; url?: string }

const TAB_ROUTES = {
  tryon: '/store',
  customers: '/store/customers',
  plan: '/store/plan',
  company: '/store/company',
} as const

export type StoreLinkTarget =
  | { kind: 'web'; url: string }
  | { kind: 'tab'; route: (typeof TAB_ROUTES)[keyof typeof TAB_ROUTES] }
  | { kind: 'customer'; folderId: string }

/** null = the link goes nowhere (none, or one this version doesn't know). */
export function storeLinkTarget(link: StoreNotificationLink | null | undefined): StoreLinkTarget | null {
  if (!link) return null
  const url = typeof link.url === 'string' ? link.url.trim() : ''
  // Web pages only: never javascript:, file:, intent: and the like.
  if (/^https?:\/\/[^\s/]/i.test(url)) return { kind: 'web', url }
  const screen = link.screen
  if (screen === 'customer') return link.folderId ? { kind: 'customer', folderId: link.folderId } : null
  if (screen && Object.hasOwn(TAB_ROUTES, screen)) return { kind: 'tab', route: TAB_ROUTES[screen as keyof typeof TAB_ROUTES] }
  return null
}
