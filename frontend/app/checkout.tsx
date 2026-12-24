import { useCallback, useEffect, useState } from 'react'
import { Platform, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Redirect, useGlobalSearchParams, useRouter } from 'expo-router'
import Head from 'expo-router/head'
import { fetchPaySession, type PaySession, type PaymentStatus } from '../lib/api'
import { appLink, kindOfOrder, type PayKind } from '../lib/payReturn'
import { startPaying, stopPaying } from '../lib/payToken'
import { PurchaseOptions, claimConfirmation, confirmPurchase } from '../lib/purchaseOptions'
import { Colors, Space, Typography, themed, useTheme } from '../lib/theme'
import { EmptyState, Icon, Loading, Notice, Page, PageHeader, PillButton, TextLink, Title } from '../lib/ui'
import { BrandLockup } from '../components/BrandLockup'
import { LegalFooter } from '../components/LegalFooter'
import { StoreCheckout } from '../components/store/StoreCheckout'

// /checkout: paying on the website from the Android app. The app opens this page
// with a payment token after # (lib/webCheckout.ts, backend/lib/payLink.mjs), so
// there is no sign-in: the page says which account it is for, shows the credit
// packs (or a store's plans and top-ups), and takes the payment with Cashfree
// exactly as the rest of the website does. Once the SERVER confirms the payment
// it opens the app again by itself; browsers may block that, so the confirmed
// screen also has a button.
// Cashfree can take the whole tab over and come back here with ?order_id= (or
// ?autopay= for a renewal mandate).

/** How a payment ended: what the page shows, and what the app is opened with. */
export type Outcome = { state: 'paid' | 'pending' | 'review'; kind: PayKind; orderId: string; text?: string }

const OPEN_APP_AFTER_MS = 1500

export default function CheckoutScreen() {
  useTheme()
  const router = useRouter()
  const params = useGlobalSearchParams<{ order_id?: string }>()
  const [session, setSession] = useState<PaySession | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'expired' | 'error'>('loading')
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)

  const load = useCallback(() => {
    setStatus('loading')
    fetchPaySession()
      .then((s) => { setSession(s); setStatus(s ? 'ready' : 'expired') })
      .catch(() => setStatus('error'))
  }, [])

  useEffect(() => {
    if (Platform.OS !== 'web') return
    if (startPaying()) load()
    else setStatus('expired')
    // The router keeps its own copy of what was after #, and would put the token back in the address.
    router.setParams({ '#': undefined })
    return stopPaying
  }, [load, router])

  const shopperOutcome = useCallback((st: PaymentStatus, orderId: string, credits?: number) => {
    setFailed(null)
    if (st.paid && !st.review && st.membership) {
      setOutcome({ state: 'paid', kind: 'shopper', orderId,
        text: `${credits ? `${credits} credit${credits === 1 ? '' : 's'} added. ` : ''}You now have ${st.membership.creditsBalance}.` })
    } else if (st.review || st.paid) setOutcome({ state: 'review', kind: 'shopper', orderId })
    else if (/^(EXPIRED|TERMINATED)$/i.test(st.orderStatus)) setFailed('The payment was not completed. No money was taken. Please try again.')
    else setFailed('We haven’t received your payment. If money was taken, your credits are added automatically once the payment is confirmed.')
  }, [])

  // Cashfree took over the tab and came back: check a shopper's order (StoreCheckout checks a store's).
  const returned = typeof params.order_id === 'string' ? params.order_id : null
  useEffect(() => {
    if (!returned || session?.kind !== 'shopper') return
    router.setParams({ order_id: undefined })
    if (kindOfOrder(returned) !== 'shopper' || !claimConfirmation(returned)) return
    setConfirming(true)
    confirmPurchase(returned)
      .then((st) => shopperOutcome(st, returned))
      .catch(() => setOutcome({ state: 'pending', kind: 'shopper', orderId: returned }))
      .finally(() => setConfirming(false))
  }, [returned, session, router, shopperOutcome])

  if (Platform.OS !== 'web') return <Redirect href="/" />

  let body
  if (outcome) body = <Finished outcome={outcome} />
  else if (status === 'loading' || confirming) body = <Loading label={confirming ? 'Confirming your payment…' : 'Opening secure checkout…'} />
  else if (status === 'expired') {
    // Back from a payment in another tab or browser: the app checks the order itself.
    const kind = kindOfOrder(returned)
    body = kind && returned
      ? <Finished outcome={{ state: 'pending', kind, orderId: returned }} />
      : (
        <EmptyState icon="lock" title="Open this page from the app"
          body="This payment link has expired or wasn’t opened from the Atelier app. Go back to the app and tap the buy button again." />
      )
  } else if (status === 'error' || !session) {
    body = <EmptyState icon="offline" title="Couldn’t open checkout" body="Check your internet connection, then try again." action={{ label: 'Try again', onPress: load }} />
  } else {
    body = (
      <>
        <PageHeader title={session.kind === 'store' ? 'Plans and top-ups' : 'Buy credits'}
          subtitle={session.email ? `For the Atelier account ${session.email}` : undefined} />
        {!!failed && <Notice tone="error" title="Payment not completed" text={failed} onClose={() => setFailed(null)} />}
        {session.kind === 'store'
          ? <StoreCheckout suspended={session.storeStatus === 'suspended'} onOutcome={setOutcome} />
          : <PurchaseOptions onOutcome={(st, order) => shopperOutcome(st, order.orderId, order.credits)} />}
        <TextLink label="Go back to the app without buying" onPress={() => openApp(appLink(session.kind))} />
      </>
    )
  }

  return (
    <SafeAreaView style={s.page}>
      <Head>
        <title>Checkout | Atelier</title>
        <meta name="robots" content="noindex" />
      </Head>
      <Page width={session?.kind === 'store' && !outcome ? 'wide' : 'app'} footer={<LegalFooter business={session?.kind === 'store'} />}>
        <BrandLockup size="bar" />
        {body}
      </Page>
    </SafeAreaView>
  )
}

function openApp(link: string) {
  if (typeof window !== 'undefined') window.location.href = link
}

/** The payment went through (or is still being confirmed): opens the app by itself, with a button in case the browser won't. */
function Finished({ outcome }: { outcome: Outcome }) {
  useTheme()
  const link = appLink(outcome.kind, { orderId: outcome.orderId })
  useEffect(() => {
    const t = setTimeout(() => openApp(link), OPEN_APP_AFTER_MS)
    return () => clearTimeout(t)
  }, [link])

  const paid = outcome.state === 'paid'
  return (
    <View style={s.done} accessibilityLiveRegion="polite">
      <View style={s.mark}><Icon name={paid ? 'check' : 'clock'} size={30} color={Colors.textOnDark} /></View>
      <Title size="h1" align="center">{paid ? 'Payment confirmed' : outcome.state === 'review' ? 'Payment received' : 'Confirming your payment'}</Title>
      <Text style={s.text}>
        {paid
          ? outcome.text ?? 'Your credits have been added.'
          : outcome.state === 'review'
            ? outcome.text ?? 'We’re checking this payment before adding your credits. If they don’t appear soon, contact Atelier support.'
            : outcome.text ?? 'This can take a minute. Your credits are added automatically once the payment is confirmed.'}
      </Text>
      <PillButton label="Open the Atelier app" onPress={() => openApp(link)} />
      <Text style={s.small}>The app should open by itself. If it doesn’t, tap the button, or open Atelier from your home screen. You can then close this page.</Text>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  page:  { flex: 1, backgroundColor: Colors.bg },
  done:  { alignItems: 'center', gap: Space.base, paddingVertical: Space.xxl, maxWidth: 460, alignSelf: 'center' },
  mark:  { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgDark },
  text:  { ...Typography.body, textAlign: 'center' },
  small: { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center' },
}))
