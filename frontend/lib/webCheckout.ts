import * as Linking from 'expo-linking'
import * as WebBrowser from 'expo-web-browser'
import { createPayLink } from './api'
import { appLink, orderInLink, type PayKind } from './payReturn'

const GRACE_MS = 1200

/**
 * Android app: open the website's checkout page (app/checkout.tsx) for this
 * account. The shopper or store picks a pack or plan and pays there; the page
 * then opens the app again on Premium or Plan & Credits with ?order_id=, which
 * confirms the order with the server and shows the new credits.
 *
 * Resolves when they are back in the app: the order they paid, or null when the
 * browser was closed by hand (a payment may still have gone through: reload).
 */
export async function openWebCheckout(kind: PayKind): Promise<string | null> {
  const { url } = await createPayLink()
  const back = appLink(kind)
  // Coming back makes the app active and delivers the link, in either order.
  let returned: string | null = null
  let arrived: () => void = () => {}
  const link = new Promise<void>((resolve) => { arrived = resolve })
  const sub = Linking.addEventListener('url', (e) => {
    if (e.url.startsWith(back)) { returned = e.url; arrived() }
  })
  try {
    const result = await WebBrowser.openAuthSessionAsync(url, back)
    if (result.type === 'success') return orderInLink(result.url)
    await Promise.race([link, new Promise((r) => setTimeout(r, GRACE_MS))])
    return orderInLink(returned)
  } finally {
    sub.remove()
  }
}
