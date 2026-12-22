// Cashfree hosted checkout (web). Loads the official v3 JS SDK on demand and opens
// the payment modal for a server-created payment session. The App ID / Secret are
// NEVER here — only the payment_session_id (created server-side) and the public
// `mode` are used. Web-only: the phone / tablet app opens the server's checkoutUrl
// in an in-app browser instead (purchaseOptions.tsx, b2bCheckout.ts).
//
// SDK: https://sdk.cashfree.com/js/v3/cashfree.js → global `Cashfree({ mode }).checkout(...)`

let sdkPromise: Promise<any> | null = null

/** Checkout never opened (the SDK did not load), so nothing can have been paid. */
export class CheckoutNotOpened extends Error {}

function loadSdk(): Promise<any> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return Promise.reject(new CheckoutNotOpened('The payment page could not start. Please try again.'))
  }
  const w = window as any
  if (w.Cashfree) return Promise.resolve(w.Cashfree)
  if (!sdkPromise) {
    sdkPromise = new Promise((resolve, reject) => {
      const sc = document.createElement('script')
      sc.src = 'https://sdk.cashfree.com/js/v3/cashfree.js'
      sc.async = true
      sc.onload = () => (w.Cashfree ? resolve(w.Cashfree) : reject(new CheckoutNotOpened('The payment page could not start. Please try again.')))
      sc.onerror = () => { sdkPromise = null; reject(new CheckoutNotOpened('Could not load the payment page. Check your connection and try again.')) }
      document.head.appendChild(sc)
    })
  }
  return sdkPromise
}

/**
 * Open Cashfree checkout for a payment session. Resolves when the modal closes.
 * The RESULT IS NOT TRUSTED for granting anything — the caller must still ask the
 * server to verify (getPaymentStatus). Throws CheckoutNotOpened when checkout
 * never opened; any other throw (closed popup, failed attempt) may still hide a
 * completed payment (e.g. a UPI app paid, then the popup was closed), so callers
 * always ask the server after it.
 */
export async function openCashfreeCheckout(
  paymentSessionId: string,
  mode: 'sandbox' | 'production',
): Promise<void> {
  const Cashfree = await loadSdk()
  const cashfree = Cashfree({ mode })
  const result = await cashfree.checkout({ paymentSessionId, redirectTarget: '_modal' })
  if (result?.error) {
    throw new Error(result.error.message || 'Payment was not completed.')
  }
  // result.paymentDetails may be present on success — ignored on purpose; the
  // server is the only authority on whether the payment actually succeeded.
}

/**
 * Open Cashfree's authorisation for a subscription (a store's automatic
 * renewal mandate). Like openCashfreeCheckout, the result is not trusted: the
 * server asks Cashfree for the mandate's status.
 */
export async function openCashfreeSubscription(
  subsSessionId: string,
  mode: 'sandbox' | 'production',
): Promise<void> {
  const Cashfree = await loadSdk()
  const cashfree = Cashfree({ mode })
  if (typeof cashfree.subscriptionsCheckout !== 'function') {
    throw new CheckoutNotOpened('The payment page could not start. Please try again.')
  }
  const result = await cashfree.subscriptionsCheckout({ subsSessionId, redirectTarget: '_self' })
  if (result?.error) {
    throw new Error(result.error.message || 'Automatic renewal was not set up.')
  }
}
