import { useEffect, useState } from 'react'
import { View, Text, StyleSheet, Platform, useWindowDimensions } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as WebBrowser from 'expo-web-browser'
import { createPayment, getPaymentStatus, fetchPricing, type PaymentStatus } from './api'
import { showAlert } from './notify'
import { CheckoutNotOpened, openCashfreeCheckout } from './cashfreeCheckout'
import { PRICING_OPTIONS, inr } from './pricing'
import { useMembershipStore } from './store'
import type { Membership, PricingOption, PurchaseType } from './types'
import { Colors, Typography, Space, Radius, Shadow, Weight, themed, useTheme } from './theme'
import { Field, PillButton, Tag } from './ui'

/**
 * Plans from the server (admin-editable names / prices), with the built-in
 * fallback, and whether this device may open checkout: always on the web; in
 * the phone / tablet app only when the server allows it (B2C_APP_CHECKOUT).
 */
export function usePricing(): { options: PricingOption[]; canPay: boolean } {
  const [options, setOptions] = useState<PricingOption[]>(PRICING_OPTIONS)
  const [appCheckout, setAppCheckout] = useState(false)
  useEffect(() => {
    fetchPricing().then((p) => {
      if (p?.options?.length) setOptions(p.options)
      setAppCheckout(p?.appCheckout === true)
    })
  }, [])
  return { options, canPay: Platform.OS === 'web' || appCheckout }
}

export function usePricingOptions(): PricingOption[] {
  return usePricing().options
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// Orders this device is already confirming: in the app, the in-app browser's
// return link (atelier://premium?order_id=…) can also land on the Premium tab.
const confirming = new Set<string>()

/** True the first time an order is claimed for confirming on this device. */
export function claimConfirmation(orderId: string): boolean {
  if (confirming.has(orderId)) return false
  confirming.add(orderId)
  return true
}

/**
 * Ask the server whether the order is paid (it verifies with Cashfree and adds
 * the credits). Retries briefly: Cashfree can take a few seconds to mark an
 * order PAID after checkout closes.
 */
export async function confirmPurchase(orderId: string, attempts = 6): Promise<PaymentStatus> {
  let last = await getPaymentStatus(orderId)
  for (let i = 1; i < attempts; i++) {
    if (last.paid || last.review || /^(EXPIRED|TERMINATED)$/i.test(last.orderStatus)) return last
    await sleep(2000)
    last = await getPaymentStatus(orderId)
  }
  return last
}

/** Tell the shopper how a checkout ended and show the server's new balance. */
export function reportPurchase(status: PaymentStatus, credits?: number) {
  if (status.paid && status.membership) {
    useMembershipStore.getState().setMembership(status.membership)
    const added = credits ? `+${credits} credit${credits > 1 ? 's' : ''} added — ` : 'Credits added — '
    showAlert('Credits added', `${added}you now have ${status.membership.creditsBalance}.`, 'success')
  } else if (status.review || status.paid) {
    showAlert('Payment received', 'We’re checking this payment before adding your credits. If they don’t appear soon, contact Atelier support.')
  } else if (/^(EXPIRED|TERMINATED)$/i.test(status.orderStatus)) {
    showAlert('Payment not completed', 'No money was taken. Please try again.', 'error')
  } else {
    showAlert('Payment not completed', 'We haven’t received your payment. If money was taken, your credits are added automatically once the payment is confirmed.')
  }
}

// The three Premium plans side by side (stacked on narrow phones), recommended
// one highlighted. Reused on the Premium tab and in the out-of-credits paywall.
// Buying = server-created Cashfree order → hosted checkout → SERVER verifies →
// server grants credits → we sync the balance from the server response. Credits
// are never granted client-side.
const PHONE_KEY = 'atelier.checkoutPhone'

/** A 10-digit Indian mobile number from what was typed (+91 / 0 prefixes allowed), or null. */
export function tenDigitMobile(input: string): string | null {
  const digits = input.replace(/\D/g, '').replace(/^(?:91|0)(?=\d{10}$)/, '')
  return /^[6-9]\d{9}$/.test(digits) ? digits : null
}

export function PurchaseOptions({ onPurchased }: { onPurchased?: (m: Membership | null) => void }) {
  useTheme()
  const { options, canPay } = usePricing()
  const { width } = useWindowDimensions()
  // One row on iPad / desktop, stacked on phones — decided from the space the
  // cards actually get (the iPad side rail takes some), not the window.
  const [gridWidth, setGridWidth] = useState(0)
  const stack = (gridWidth || width) < 460
  const [busy, setBusy] = useState<PurchaseType | null>(null)
  // Cashfree needs the payer's mobile number; remembered on this device.
  const [phone, setPhone] = useState('')
  const [phoneError, setPhoneError] = useState<string | null>(null)
  useEffect(() => {
    AsyncStorage.getItem(PHONE_KEY).then((v) => { if (v) setPhone(v) }).catch(() => {})
  }, [])
  const recommended = options.find((o) => o.recommended)?.type ?? options[Math.min(1, options.length - 1)]?.type

  async function buy(opt: PricingOption) {
    if (busy) return
    if (!canPay) {
      // The server's switch (B2C_APP_CHECKOUT) is off, or the pricing hasn't loaded.
      showAlert('Buying isn’t available right now', 'Please try again in a little while.')
      return
    }
    const mobile = tenDigitMobile(phone)
    if (!mobile) { setPhoneError('Enter your 10-digit mobile number to pay.'); return }
    setPhoneError(null)
    AsyncStorage.setItem(PHONE_KEY, mobile).catch(() => {})
    setBusy(opt.type)
    const native = Platform.OS !== 'web'
    try {
      // The amount is computed server-side; the client only names the pack.
      const order = await createPayment(opt.type, mobile, native ? 'native' : 'web')
      claimConfirmation(order.orderId)
      try {
        if (native) {
          // Secure in-app browser on the web app's /pay/checkout; Cashfree's return
          // page opens atelier://premium, which closes it.
          if (!order.checkoutUrl) throw new CheckoutNotOpened('Please update the Atelier app to buy credits.')
          await WebBrowser.openAuthSessionAsync(order.checkoutUrl, 'atelier://premium')
        } else {
          await openCashfreeCheckout(order.paymentSessionId, order.mode)
        }
      } catch (e) {
        if (e instanceof CheckoutNotOpened) throw e
        // Closed or failed checkout: a payment may still have gone through
        // (e.g. paid in a UPI app, then closed the popup). The server decides.
      }
      let status: PaymentStatus
      try {
        status = await confirmPurchase(order.orderId) // server verifies + grants
      } catch {
        showAlert('Couldn’t check your payment', 'If money was taken, your credits are added automatically once the payment is confirmed. Check back in a few minutes.')
        return
      }
      reportPurchase(status, order.credits)
      if (status.paid && status.membership) onPurchased?.(status.membership)
    } catch (e: any) {
      showAlert('Payment not completed', e?.message || 'Something went wrong. Please try again.', 'error')
    } finally {
      setBusy(null)
    }
  }

  return (
    <View style={{ gap: Space.base }}>
      {canPay && (
        <Field
          label="Mobile number"
          hint="The payment provider needs it. It’s remembered on this device."
          value={phone}
          onChangeText={(t) => { setPhone(t); setPhoneError(null) }}
          placeholder="10-digit mobile number"
          keyboardType="phone-pad"
          autoComplete="tel"
          maxLength={16}
          error={phoneError}
          tone="card"
          containerStyle={{ marginTop: 0, maxWidth: 360 }}
        />
      )}
      <View style={[s.grid, stack && s.gridStacked]} onLayout={(e) => setGridWidth(e.nativeEvent.layout.width)}>
        {options.map((opt) => {
          const featured = opt.type === recommended
          return (
            <View key={opt.type} style={[s.card, stack ? s.cardStack : s.cardRow, featured && s.cardFeatured]}>
              <View style={s.cardHead}>
                <Text style={[s.name, featured && s.onDark]}>{opt.label}</Text>
                {featured && <Tag label="Recommended" tone="dark" />}
              </View>
              <Text style={[s.price, featured && s.onDark]} numberOfLines={1}>{inr(opt.amountInr)}</Text>
              <Text style={[s.credits, featured && s.onDark]}>{opt.credits} try-on credit{opt.credits === 1 ? '' : 's'}</Text>
              <View style={s.spacer} />
              <PillButton
                label="Choose"
                accessibilityLabel={`Choose ${opt.label}`}
                variant={featured ? 'gold' : 'outline'}
                size="md"
                loading={busy === opt.type}
                disabled={!!busy && busy !== opt.type}
                onPress={() => buy(opt)}
                style={{ marginTop: Space.base }}
              />
            </View>
          )
        })}
      </View>
      <Text style={s.note}>1 credit = 1 try-on. Credits stack and expire 90 days after you buy them. Size advice and style tips are free.</Text>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  grid: { flexDirection: 'row', gap: Space.md },
  gridStacked: { flexDirection: 'column' },
  // Row: equal thirds. Stacked: natural height (basis 0 in a column collapses the cards).
  cardRow:   { flexBasis: 0, flexGrow: 1 },
  cardStack: { alignSelf: 'stretch' },
  card: {
    minWidth: 0, backgroundColor: Colors.bgCard, borderRadius: Radius.xl,
    borderWidth: 1, borderColor: Colors.border, padding: Space.lg, gap: Space.xs,
  },
  cardFeatured: { backgroundColor: Colors.bgDark, borderColor: Colors.bgDark, ...Shadow.card },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.sm, minHeight: 26 },
  name:    { ...Typography.h3 },
  price:   { ...Typography.numeral, fontSize: 36, lineHeight: 44, marginTop: Space.sm },
  credits: { ...Typography.body, ...Weight.medium },
  onDark:  { color: Colors.textOnDark },
  note:    { ...Typography.caption, textAlign: 'center' },
  spacer:  { flexGrow: 1 }, // pins the button to the bottom so the row's buttons line up
}))
