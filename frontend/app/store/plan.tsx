import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { View, Text, ScrollView, StyleSheet, Linking, useWindowDimensions, Platform } from 'react-native'
import { useFocusEffect, useGlobalSearchParams, useRouter } from 'expo-router'
import { useAccountStore, usableCredits } from '../../lib/account'
import { SUPPORT_EMAIL } from '../../lib/b2b'
import { inr } from '../../lib/pricing'
import {
  apiCall, fetchB2BBilling, createB2BOrder, setB2BPlanControl, startB2BAutopay, prepareB2BPlayPurchase, verifyB2BPlayPurchase,
  type B2BAutopay, type B2BBilling, type B2BPlanAction, type B2BPlanControls, type B2BPlanOption, type B2BTopupPack, type B2BPaymentStatus,
} from '../../lib/api'
import { openB2BCheckout, openB2BAutopay, confirmB2BPayment } from '../../lib/b2bCheckout'
import {
  buyOnPlay, connectPlay, finishPlayPurchase, openPlaySubscriptions, playProducts, playSupported, unfinishedPlayPurchases, type PlayProduct,
} from '../../lib/playBilling'
import { composeEmail } from '../../lib/emailChooser'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import {
  Card, Checkbox, Icon, Notice, Page, PageHeader, PillButton, SectionHeader, Sheet, Tag, TextLink, Title, confirmDialog, promptDialog,
} from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'

// Spec §2.9 — the store pays for its plan and credit top-ups here (Cashfree).
// Prices, credits and what may be bought come from the server (GET
// /api/b2b/billing); the app never decides an amount. Billing rules:
//   • plans renew automatically: buying one is two steps, authorise the
//     Cashfree mandate, then pay the first month (ConfirmPurchase; the server
//     refuses a plan order without a mandate, lib/autopay.mjs). AutoRenew below
//     turns it on again for a plan that has none. No grace period: plan
//     credits expire at the end of each cycle;
//   • any plan payment (incl. upgrades, full price) starts a new cycle today;
//   • top-up credits never expire and are spent after plan credits;
//   • top-ups: only packs the plan offers, on a running plan that isn't
//     cancelled, once plan credits are at 20% or less and the last top-up is
//     used up, at most 2 a cycle (b2b-topup-rules.sql; the server decides);
//   • every payment needs the Terms ticked;
//   • prices are shown excl. GST; the store is charged price + 18% GST.
// Android app: every purchase goes through Google Play (lib/playBilling): plans
// are Google Play subscriptions (Google renews them; no Cashfree mandate),
// top-ups one-time products. The server checks the rules first
// (/api/b2b/play/prepare) and verifies each purchase with Google before
// applying it. In India, Google's choice screen may offer Cashfree instead:
// then the Cashfree steps below run as on the web, with Google's token.
// The store can also cancel its plan, pause its plan credits (top-ups stay
// usable) and reserve plan credits for the end of the cycle (ManagePlan below;
// rules in store-plan-controls.sql and store-pause-plan-credits.sql).

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'

function requestChange(subject: string, company: string) {
  if (!SUPPORT_EMAIL) return
  composeEmail({ to: SUPPORT_EMAIL, subject, body: `Company: ${company}\n\n` })
}

interface Invoice {
  id: string
  plan_id: string
  started_at: string
  renewal_at: string
  amount_inr: number
  payment_status: 'paid' | 'due' | 'overdue' | 'waived'
  invoice_url: string | null
}

// Billing periods (b2b_subscriptions, the signed-in store's own). Paid in-app plans add one too.
async function loadInvoices(_clientId: string): Promise<Invoice[]> {
  try {
    return (await apiCall<{ invoices: Invoice[] }>('GET', '/api/store/invoices')).invoices ?? []
  } catch {
    return []
  }
}

const STATUS_LABEL: Record<Invoice['payment_status'], string> = { paid: 'Paid', due: 'Due', overdue: 'Overdue', waived: 'Waived' }

// Bigger than the current plan → "Upgrade"; smaller (or no current plan) →
// "Choose". The current plan has no button while it's live; once it has lapsed
// it shows "Renew" (automatic renewal, when on, renews it before that).
// What each button may do still comes from the server (action / allowed).
function planButtonLabel(p: { priceInr: number; current: boolean }, currentPrice: number | null): string {
  if (p.current) return 'Renew'
  return currentPrice != null && p.priceInr > currentPrice ? 'Upgrade' : 'Choose'
}

type Purchase = { kind: 'plan'; plan: B2BPlanOption } | { kind: 'topup'; pack: B2BTopupPack }
type Notice = { tone: 'ok' | 'info' | 'error'; text: string }

function noticeFor(st: B2BPaymentStatus): Notice {
  if (st.status === 'paid') {
    const r = st.result ?? {}
    if (!r.kind) return { tone: 'ok', text: 'Payment received.' }
    return r.kind === 'topup'
      ? { tone: 'ok', text: `Payment received — ${Number(r.credits_added ?? 0).toLocaleString('en-IN')} top-up credits added.` }
      : { tone: 'ok', text: `Payment received — your plan is active until ${fmtDate((r.renewal_at as string) ?? null)}.` }
  }
  if (st.status === 'failed') return { tone: 'error', text: 'The payment was not completed. No money was taken for this order.' }
  if (st.status === 'review') return { tone: 'error', text: 'We received your payment but need to check it before applying it. Atelier support will contact you, and will either add your credits or refund the payment.' }
  return { tone: 'info', text: 'We’re still confirming your payment with the bank. This can take a minute — refresh this page shortly.' }
}

function autopayNotice(a: B2BAutopay | null): Notice {
  if (a?.state === 'on') return { tone: 'ok', text: 'Automatic renewal is on. Your plan now renews by itself at the end of each billing month.' }
  if (a?.state === 'pending') {
    return { tone: 'info', text: 'Your bank is still approving the mandate. This takes a few minutes, or a few days for a bank mandate (eNACH). It shows here once it’s on.' }
  }
  return { tone: 'error', text: 'Automatic renewal wasn’t set up. You can try again, or renew by hand before your plan ends.' }
}

const METHOD_LABEL: Record<string, string> = { upi: 'UPI AutoPay', card: 'your card', enach: 'a bank mandate (eNACH)', pnach: 'a bank mandate' }
const methodLabel = (m: string | null) => (m ? METHOD_LABEL[m.toLowerCase()] ?? null : null)

// The three/four plans sit in one row on tablets / desktop; only narrow phones stack them.
const STACK_BELOW = 560

export default function PlanScreen() {
  useTheme()
  const { width } = useWindowDimensions()
  const router = useRouter()
  // Global: this screen is also shown by the store layout while it is paused.
  const params = useGlobalSearchParams<{ order_id?: string; autopay?: string; buy?: string }>()
  const [plansWidth, setPlansWidth] = useState(0)
  const stackPlans = (plansWidth || width) < STACK_BELOW
  const account = useAccountStore((st) => st.account)
  const session = useAccountStore((st) => st.session)
  const refresh = useAccountStore((st) => st.refresh)
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [billing, setBilling] = useState<B2BBilling | null>(null)
  const [billingError, setBillingError] = useState<string | null>(null)
  const [purchase, setPurchase] = useState<Purchase | null>(null)
  // Back from authorising the mandate for a plan: its payment step, Terms already accepted.
  const [resumed, setResumed] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [controlBusy, setControlBusy] = useState(false)
  const clientId = account?.type === 'b2b_company' ? account.client.id : null
  // Android: sold through Google Play; prices and offer tokens come from Google Play.
  const viaPlay = playSupported
  const [playPrices, setPlayPrices] = useState<Record<string, PlayProduct> | null>(null)

  // Cancel / pause / reserve: the server answers with the refreshed billing.
  const control = useCallback(async (action: B2BPlanAction, done: string, credits?: number) => {
    setControlBusy(true)
    try {
      setBilling(await setB2BPlanControl(action, credits))
      setNotice({ tone: 'ok', text: done })
      refresh(true)
    } catch (e: any) {
      setNotice({ tone: 'error', text: e?.message ?? 'That change didn’t go through. Please try again.' })
    } finally {
      setControlBusy(false)
    }
  }, [refresh])

  const loadBilling = useCallback(async () => {
    if (!clientId) return
    try {
      setBilling(await fetchB2BBilling())
      setBillingError(null)
    } catch (e: any) {
      setBillingError(e?.message ?? 'Could not load billing.')
    }
  }, [clientId])

  const reloadAll = useCallback(() => {
    refresh(true)
    loadBilling()
    if (clientId) loadInvoices(clientId).then(setInvoices)
  }, [refresh, loadBilling, clientId])

  useFocusEffect(useCallback(() => { reloadAll() }, [reloadAll]))

  const playOn = !!billing?.play?.enabled
  const userChoice = !!billing?.play?.userChoice
  const playIds = viaPlay && billing
    ? [billing.plans.map((p) => p.playProductId).filter(Boolean).join(','), billing.packs.map((k) => k.playProductId).filter(Boolean).join(',')]
    : null
  const planIds = playIds?.[0] ?? ''
  const packIds = playIds?.[1] ?? ''
  useEffect(() => {
    if (!viaPlay || !playOn) return
    let live = true
    connectPlay(userChoice).then(async (ok) => {
      if (!ok) { if (live) setPlayPrices({}); return }
      const [subs, inapp] = await Promise.all([
        playProducts(planIds ? planIds.split(',') : [], 'subs'),
        playProducts(packIds ? packIds.split(',') : [], 'in-app'),
      ])
      if (live) setPlayPrices({ ...subs, ...inapp })
      // Purchases the app never handed to the server (closed mid-way): finish them now.
      let applied = false
      for (const p of await unfinishedPlayPurchases()) {
        if (p.pending || !(p.productId.startsWith('store_topup_') || p.productId.startsWith('store_plan_'))) continue
        const st = await verifyB2BPlayPurchase(p.productId, p.purchaseToken).catch(() => null)
        if (st && (st.status === 'paid' || st.status === 'review')) {
          await finishPlayPurchase(p, p.productId.startsWith('store_topup_'))
          applied = applied || st.status === 'paid'
        }
      }
      if (applied && live) reloadAll()
    })
    return () => { live = false }
  }, [viaPlay, playOn, userChoice, planIds, packIds, reloadAll])

  // Web checkout returns here with ?order_id= — confirm it once.
  const confirmedReturn = useRef<string | null>(null)
  useEffect(() => {
    const orderId = typeof params.order_id === 'string' ? params.order_id : null
    if (!orderId || confirmedReturn.current === orderId || !clientId) return
    confirmedReturn.current = orderId
    confirmB2BPayment(orderId)
      .then((st) => setNotice(noticeFor(st)))
      .catch((e) => setNotice({ tone: 'error', text: e?.message ?? 'Could not check the payment.' }))
      .finally(() => { reloadAll(); router.setParams({ order_id: undefined }) })
  }, [params.order_id, clientId, reloadAll, router])

  // Back from authorising automatic renewal: the server asks Cashfree for the
  // mandate when billing loads.
  const afterAutopay = useCallback(async (buyPlanId?: string | null) => {
    try {
      const b = await fetchB2BBilling()
      setBilling(b)
      const plan = buyPlanId ? b.plans.find((p) => p.id === buyPlanId && p.allowed) : null
      if (plan && b.autopay?.authorised && (b.autopay.maxAmountInr ?? 0) >= plan.totalInr) {
        // Step 2 of buying the plan: pay for the first month.
        setNotice({ tone: 'ok', text: 'Automatic renewal is set up. Now pay for your first month.' })
        setResumed(true)
        setPurchase({ kind: 'plan', plan })
      } else {
        setNotice(autopayNotice(b.autopay ?? null))
      }
    } catch { /* reloadAll shows the error */ }
    reloadAll()
  }, [reloadAll])

  // Web: Cashfree returns here with ?autopay= (and ?buy= when it was step 1 of buying a plan).
  const autopayReturn = useRef<string | null>(null)
  useEffect(() => {
    const id = typeof params.autopay === 'string' ? params.autopay : null
    if (!id || autopayReturn.current === id || !clientId) return
    autopayReturn.current = id
    const buy = typeof params.buy === 'string' ? params.buy : null
    afterAutopay(buy).finally(() => router.setParams({ autopay: undefined, buy: undefined }))
  }, [params.autopay, params.buy, clientId, afterAutopay, router])

  if (account?.type !== 'b2b_company') return null
  const { client, plan } = account
  const payEnabled = !!billing?.enabled

  // Balances: the server splits plan vs. top-up credits; before it answers,
  // show what the store can spend as plan credits.
  const planCredits = billing?.store.planCredits ?? usableCredits(client)
  const topupCredits = billing?.store.topupCredits ?? 0
  const total = planCredits + topupCredits
  const included = billing?.store.planCreditsIncluded ?? plan?.creditsIncluded ?? 0
  const lowPct = session?.settings.lowCreditPct ?? 20
  const renewalAt = billing?.store.renewalAt ?? client.renewalAt
  const trialEndsAt = billing?.store.trialEndsAt ?? client.trialEndsAt
  // "x of 1,000 left" is measured against the plan's monthly allowance, also
  // during a trial. A trial starts with fewer credits than that, so "running
  // low" only applies once a paid cycle has started.
  const onTrial = client.status === 'trial' && !renewalAt
  const pct = included > 0 ? Math.min(1, planCredits / included) : 0
  // The cycle's plan credits used so far (the bar fills as they're spent).
  const usedPlan = included > 0 ? Math.max(0, included - planCredits) : 0
  const low = !onTrial && included > 0 && (planCredits / included) * 100 <= lowPct && topupCredits === 0
  // When plan credits stop: the end of the cycle, or of the trial.
  const planCreditsEnd = renewalAt ?? (onTrial ? trialEndsAt : null)
  const endPassed = !!planCreditsEnd && Date.parse(planCreditsEnd) < Date.now()
  const controls = billing?.controls ?? null
  const cancelled = !!(controls?.cancelledAt ?? client.planCancelledAt)
  const paused = controls?.paused ?? client.paused ?? false
  const reserved = controls?.reservedCredits ?? client.reservedCredits ?? 0
  const periodLine = !planCreditsEnd ? null
    : onTrial ? `Free trial ${endPassed ? 'ended' : 'ends'} ${fmtDate(planCreditsEnd)}`
      : `${endPassed ? 'Plan ended' : cancelled ? 'Cancelled · ends' : 'Renews'} ${fmtDate(planCreditsEnd)}`
  const planName = billing?.store.planName ?? plan?.name ?? null

  // Until the server answers, show the plans without GST totals or buttons —
  // GST and what may be bought come only from the server. Only plans on sale,
  // the same list billing answers with, so retired plans don't flash up first.
  const plans: (Omit<B2BPlanOption, 'gstInr' | 'totalInr'> & { gstInr: number | null; totalInr: number | null })[] =
    billing?.plans ?? account.plans.filter((p) => p.active).map((p) => ({
      id: p.id, name: p.name, priceInr: p.priceInr, gstInr: null, totalInr: null, cycle: p.cycle, credits: p.creditsIncluded,
      current: p.id === plan?.id, action: null, allowed: false, reason: null,
    }))
  const packs = billing?.packs ?? []
  const topups = billing?.topups ?? null
  // Why the store can't buy top-ups now (the same for every pack its plan offers).
  const topupReason = topups ? topups.reason : (packs.find((k) => k.onPlan !== false && !k.allowed)?.reason ?? null)
  const currentPrice = plans.find((p) => p.current)?.priceInr ?? null
  const nowMs = Date.now()
  const trialEnded = !!client.trialEndsAt && !renewalAt && Date.parse(client.trialEndsAt) < nowMs
  const planLapsed = client.status === 'suspended' || trialEnded || (!!renewalAt && Date.parse(renewalAt) < nowMs)

  // Why payment can't start yet (shown in the confirm step), or null when it can.
  const setupProblem = !billing
      ? `${billingError ?? 'Billing is not available right now.'} Please try again later or contact Atelier support.`
      : viaPlay && !billing.play?.enabled
        ? 'Buying in the app isn’t available right now. Please try again later or contact Atelier support.'
      : viaPlay
        ? (billing.setup?.terms === false ? 'Buying isn’t switched on yet (the Terms & Conditions are not published). Contact Atelier support.' : null)
      : billing.setup?.database === false
        ? 'Online payment isn’t switched on yet (the billing database update hasn’t been applied). Contact Atelier support.'
      : !billing.setup?.cashfree
        ? 'Online payment isn’t switched on yet (Cashfree is not configured). Contact Atelier support.'
        : !billing.setup?.terms
          ? 'Online payment isn’t switched on yet (the Terms & Conditions are not published). Contact Atelier support.'
          : null

  const statusTone = (st: string) => (st === 'paid' ? 'success' : st === 'review' ? 'warning' : 'error') as 'success' | 'warning' | 'error'

  return (
    <Page width="wide" footer={<LegalFooter business />}>
      <PageHeader title="Plan & Credits" subtitle="Credits are shared by every device in this store." />

      {notice && (
        <Notice tone={notice.tone === 'ok' ? 'success' : notice.tone === 'error' ? 'error' : 'info'} text={notice.text} onClose={() => setNotice(null)} />
      )}

      {/* What the store has, in reading order: plan → credits to spend → where they come from. */}
      <View style={s.hero}>
        <View style={s.heroTop}>
          <View style={{ gap: Space.xs, flexShrink: 1 }}>
            <Text style={s.heroLabel}>YOUR PLAN</Text>
            <View style={s.planRow}>
              <Title size="h2" tone="light">{planName ?? 'No plan yet'}</Title>
              {onTrial && <Tag label="Free trial" tone="warning" />}
              {cancelled && !endPassed && <Tag label="Cancelled" tone="warning" />}
              {paused && <Tag label="Paused" tone="warning" />}
            </View>
          </View>
          {!!periodLine && (
            <View style={s.period}>
              <Icon name="clock" size={16} color={Colors.textOnDarkMuted} />
              <Text style={s.heroMuted}>{periodLine}</Text>
            </View>
          )}
        </View>

        <View style={s.heroBody}>
        <View style={s.balance}>
          <View accessible accessibilityLabel={`${total.toLocaleString('en-IN')} credits available`}>
            <Text style={s.big}>{total.toLocaleString('en-IN')}</Text>
            <Text style={s.heroLine}>credits available to use</Text>
            {paused
              ? <Text style={s.heroMuted}>Plan credits paused · top-up credits can still be used</Text>
              : reserved > 0 && (
                <Text style={s.heroMuted}>
                  {reserved.toLocaleString('en-IN')} plan credits reserved until {fmtDate(controls?.reserveReleasesAt ?? null)}
                </Text>
              )}
          </View>
          {included > 0 && (
            <View style={s.allowance}>
              <View style={s.bar} accessibilityLabel={`${Math.round((1 - pct) * 100)}% of plan credits used`}>
                <View style={[s.barFill, { width: `${Math.round((1 - pct) * 100)}%` }]} />
              </View>
              <View style={s.barLegend}>
                <Text style={s.heroMuted}>
                  <Text style={[s.heroStrong, (low || total <= 0) && s.heroWarn]}>{usedPlan.toLocaleString('en-IN')}</Text>
                  {` of ${included.toLocaleString('en-IN')} plan credits used`}
                </Text>
                <Text style={s.heroMuted}>{Math.round((1 - pct) * 100)}%</Text>
              </View>
            </View>
          )}
        </View>

        <View style={[s.split, width < 760 && s.splitNarrow]}>
          <View style={[s.splitCell, width < 760 && s.splitCellNarrow]}>
            <Text style={s.heroLabel}>PLAN CREDITS</Text>
            <Text style={s.splitNum}>{planCredits.toLocaleString('en-IN')}</Text>
            <Text style={s.heroMuted}>
              Used first{planCreditsEnd ? ` · ${endPassed ? 'expired' : 'expire'} ${fmtDate(planCreditsEnd)}` : ''}
            </Text>
          </View>
          <View style={[s.splitCell, width < 760 && s.splitCellNarrow]}>
            <Text style={s.heroLabel}>TOP-UP CREDITS</Text>
            <Text style={s.splitNum}>{topupCredits.toLocaleString('en-IN')}</Text>
            <Text style={s.heroMuted}>Used after plan credits · never expire</Text>
          </View>
        </View>
        </View>
      </View>

      {total <= 0 && !renewalAt && !trialEndsAt
        ? <Notice tone="info" title="Choose a plan to start" text="Pick a plan below. Its credits are added as soon as the payment goes through." />
        : total <= 0
        ? <Notice tone="error" title="Credits used up" text="New try-ons are stopped until you renew, upgrade or add top-up credits." />
        : low && <Notice tone="warning" text={`Running low — ${lowPct}% or less of your plan credits are left.`} />}
      {!!billingError && <Notice tone="error" text={billingError} actionLabel="Try again" onAction={reloadAll} />}

      <View style={s.block}>
        <SectionHeader title="Plans" detail="Monthly. Prices exclude 18% GST." />
        <View style={[s.plans, stackPlans && s.plansStacked]} onLayout={(e) => setPlansWidth(e.nativeEvent.layout.width)}>
          {plans.map((p) => {
            const showButton = !!p.action && !(p.current && !planLapsed)
            const upgrade = planButtonLabel(p, currentPrice) === 'Upgrade'
            return (
              <View key={p.id} style={[s.planCard, stackPlans ? s.planCardStack : s.planCardRow, p.current && s.planCurrent]}>
                <View style={s.cardHead}>
                  <Text style={s.planName}>{p.name}</Text>
                  {p.current && <Tag label="Current plan" tone="dark" />}
                </View>
                <Text style={s.planPrice} numberOfLines={1}>{inr(p.priceInr)}</Text>
                <Text style={s.muted}>per {p.cycle === 'annual' ? 'year' : 'month'} + 18% GST</Text>
                <Text style={s.planCredits}>{p.credits.toLocaleString('en-IN')} credits a month</Text>
                <View style={{ flexGrow: 1 }} />
                {showButton && (
                  <PillButton
                    label={planButtonLabel(p, currentPrice)} size="md"
                    variant={upgrade ? 'secondary' : 'outline'}
                    disabled={!p.allowed}
                    disabledReason={p.reason || (!billing ? 'Plans can be bought once billing has loaded.' : 'This plan can’t be bought right now.')}
                    onPress={() => { if (p.totalInr != null) setPurchase({ kind: 'plan', plan: p as B2BPlanOption }) }}
                    style={{ marginTop: Space.base }}
                  />
                )}
                {showButton && !p.allowed && !!p.reason && <Text style={s.reason}>{p.reason}</Text>}
              </View>
            )
          })}
        </View>
      </View>

      <View style={s.block}>
        <SectionHeader title="Top-up credits" detail="Used after your plan credits. Unused top-up credits carry over and never expire." />
        {!!topups && (
          <Text style={s.muted}>
            {`Available while your monthly plan is active, once your plan credits are at ${topups.thresholdPct}% or less (${topups.thresholdCredits.toLocaleString('en-IN')} credits) and your last top-up is used up. Up to ${topups.maxPerCycle} a billing month: you’ve bought ${topups.boughtThisCycle}.`}
          </Text>
        )}
        {packs.length > 0 ? (
          <>
            <View style={[s.plans, stackPlans && s.plansStacked]}>
              {packs.map((k) => (
                <View key={k.id} style={[s.planCard, s.packCard, stackPlans ? s.planCardStack : s.planCardRow, k.onPlan === false && s.packOff]}>
                  <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
                    <Text style={s.planName}>{k.credits.toLocaleString('en-IN')} credits</Text>
                    <Text style={s.muted}>{inr(k.priceInr)} + 18% GST</Text>
                    {/* A pack the plan doesn't offer says which plans do. */}
                    {k.onPlan === false && !!k.reason && <Text style={s.reason}>{k.reason}</Text>}
                  </View>
                  <PillButton label="Buy" size="sm" variant="outline" disabled={!k.allowed}
                    disabledReason={k.reason || topupReason || 'Top-up credits can’t be bought right now.'}
                    onPress={() => setPurchase({ kind: 'topup', pack: k })} style={{ minWidth: 96 }} />
                </View>
              ))}
            </View>
            {!!topupReason && <Text style={s.reason}>{topupReason}</Text>}
          </>
        ) : (
          <Card variant="sunken">
            <Text style={s.body}>Top-up packs appear here once billing loads.</Text>
            {!payEnabled && !!SUPPORT_EMAIL && (
              <PillButton label="Request more credits" icon="mail" size="md" onPress={() => requestChange('Add credits', client.companyName)} style={{ alignSelf: 'flex-start' }} />
            )}
          </Card>
        )}
      </View>

      {!!billing?.playPlan && (
        <View style={s.block}>
          <SectionHeader title="Billed by Google Play" />
          <Card>
            <View style={s.controlRow}>
              <Text style={[s.body, { flex: 1, minWidth: 220 }]}>
                {billing.playPlan.autoRenewing
                  ? `Your plan renews through Google Play${billing.playPlan.expiresAt ? ` on ${fmtDate(billing.playPlan.expiresAt)}` : ''}. Cancel it under Manage your plan, or in Google Play.`
                  : `Cancelled in Google Play: your plan ends ${fmtDate(billing.playPlan.expiresAt)}. Resubscribe in Google Play to keep it.`}
              </Text>
              {viaPlay && (
                <PillButton label="Manage in Google Play" size="sm" variant="outline"
                  onPress={() => openPlaySubscriptions(billing.playPlan!.productId, billing.play?.packageName)} />
              )}
            </View>
          </Card>
        </View>
      )}

      {/* Cashfree automatic renewal: not on Android, where Google Play bills plans. */}
      {!!billing?.autopay && !viaPlay && !billing.playPlan && (
        <AutoRenew autopay={billing.autopay} terms={billing.terms} planName={planName} onReturned={() => afterAutopay()} />
      )}

      {!!controls && (
        <ManagePlan controls={controls} renewalAt={renewalAt} busy={controlBusy} onAction={control} />
      )}

      {billing && billing.payments.length > 0 && (
        <View style={s.block}>
          <SectionHeader title="Payments" detail="Amounts include GST." />
          <Card padded={false}>
            {billing.payments.map((x, i) => (
              <View key={x.orderId} style={[s.listRow, i > 0 && s.listBorder]}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={s.bodyStrong}>{x.itemName}</Text>
                  <Text style={s.muted} numberOfLines={1}>
                    {x.status === 'paid' ? `Paid ${fmtDate(x.paidAt)}` : x.status === 'review' ? 'Received — being checked by Atelier support' : 'Not completed'} · {x.orderId}
                  </Text>
                </View>
                <View style={s.listRight}>
                  <Text style={s.amount}>{inr(x.amountInr)}</Text>
                  <Tag label={x.status === 'paid' ? 'Paid' : x.status === 'review' ? 'In review' : 'Failed'} tone={statusTone(x.status)} />
                </View>
              </View>
            ))}
          </Card>
        </View>
      )}

      <View style={s.block}>
        <SectionHeader title="Invoices" detail="Plan price, excluding GST." />
        <Card padded={false}>
          {invoices.length === 0 ? (
            <Text style={[s.muted, { padding: Space.lg }]}>No invoices yet. They appear here after your first plan payment.</Text>
          ) : invoices.map((inv, i) => {
            const planName = plans.find((p) => p.id === inv.plan_id)?.name ?? inv.plan_id
            const tone = inv.payment_status === 'paid' ? 'success' : inv.payment_status === 'overdue' ? 'error' : inv.payment_status === 'due' ? 'warning' : 'neutral'
            return (
              <View key={inv.id} style={[s.listRow, i > 0 && s.listBorder]}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={s.bodyStrong}>{planName}</Text>
                  <Text style={s.muted}>{fmtDate(inv.started_at)} – {fmtDate(inv.renewal_at)}</Text>
                </View>
                <View style={s.listRight}>
                  <Text style={s.amount}>{inr(inv.amount_inr)}</Text>
                  <Tag label={STATUS_LABEL[inv.payment_status]} tone={tone as any} />
                  {!!inv.invoice_url && <TextLink label="Invoice" icon="download" onPress={() => Linking.openURL(inv.invoice_url!)} />}
                </View>
              </View>
            )
          })}
        </Card>
      </View>

      {purchase && (
        <ConfirmPurchase
          purchase={purchase}
          billing={billing}
          setupProblem={setupProblem}
          credits={{ planCredits, topupCredits }}
          resumed={resumed}
          viaPlay={viaPlay}
          playPrices={playPrices}
          onBilling={setBilling}
          onClose={() => { setPurchase(null); setResumed(false) }}
          onDone={(n) => { setPurchase(null); setResumed(false); setNotice(n); reloadAll() }}
        />
      )}
    </Page>
  )
}

// ─── Automatic renewal ───────────────────────────────────────────────────────
// The policy: plans renew automatically each month until cancelled. The store
// authorises a Cashfree mandate once (capped at the plan's price + GST); the
// daily job charges it on the day each cycle ends (backend/lib/autopay.mjs).
// What may be done comes from the server (canTurnOn / reason).

function AutoRenew({ autopay: a, terms, planName, onReturned }: {
  autopay: B2BAutopay
  terms: B2BBilling['terms']
  planName: string | null
  onReturned: () => void
}) {
  useTheme()
  const [open, setOpen] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const amount = a.nextAmountInr ?? a.maxAmountInr ?? 0
  const via = methodLabel(a.method)
  const bankOnly = amount > 15_000

  const title = a.state === 'on' ? 'Automatic renewal is on'
    : a.state === 'pending' ? 'Waiting for your bank'
    : a.state === 'on_hold' ? 'Automatic renewal is on hold'
    : 'Automatic renewal is off'
  const text = a.state === 'on'
    ? (a.nextRenewalAt
        ? `Your ${planName ?? ''} plan renews by itself on ${fmtDate(a.nextRenewalAt)}: ${inr(amount)} incl. GST${via ? `, through ${via}` : ''}. To stop it, cancel your plan below.`
        : `Your plan renews by itself at the end of each billing month${via ? `, through ${via}` : ''}. To stop it, cancel your plan below.`)
    : a.state === 'pending'
      ? 'You’ve authorised automatic renewal; your bank is approving the mandate. This takes a few minutes, or a few days for a bank mandate (eNACH).'
      : a.state === 'on_hold'
        ? 'Your bank or payment app has paused the mandate, so your plan won’t renew by itself. Turn it on again, or renew by hand before your plan ends.'
        : `Plans renew automatically each month. Turn it on to authorise a mandate${amount > 0 ? ` of up to ${inr(amount)} (incl. GST)` : ''} once; you’re charged on the day each billing month ends, and never more than your plan costs. Until then, renew by hand before your plan ends — there is no grace period.`

  async function turnOn() {
    if (!terms) return
    setError(null)
    setBusy(true)
    try {
      const start = await startB2BAutopay({ acceptTerms: agreed, termsVersion: terms.version, platform: Platform.OS === 'web' ? 'web' : 'native' })
      try {
        await openB2BAutopay(start) // web: the page leaves for Cashfree and comes back with ?autopay=
      } catch (e: any) {
        if (Platform.OS === 'web') throw e
      }
      if (Platform.OS !== 'web') { setOpen(false); setBusy(false); onReturned() }
    } catch (e: any) {
      setError(e?.message ?? 'Automatic renewal could not start. Please try again.')
      setBusy(false)
    }
  }

  return (
    <View style={s.block}>
      <SectionHeader title="Automatic renewal" detail="Charged on the day each billing month ends." />
      <Card padded={false}>
        <ControlRow title={title} text={text}>
          {a.canTurnOn && (
            <PillButton
              label={a.state === 'off' ? 'Turn on' : 'Turn on again'} size="sm"
              variant={a.state === 'off' ? 'secondary' : 'outline'}
              onPress={() => { setAgreed(false); setError(null); setOpen(true) }}
            />
          )}
        </ControlRow>
        {(!!a.lastError || (!a.canTurnOn && !!a.reason && a.state !== 'on')) && (
          <View style={[s.listBorder, { paddingHorizontal: Space.lg, paddingVertical: Space.base }]}>
            <Text style={a.lastError ? s.reasonStrong : s.muted}>{a.lastError ?? a.reason}</Text>
          </View>
        )}
      </Card>

      {open && (
        <Sheet visible title="Turn on automatic renewal" onClose={() => setOpen(false)} closeDisabled={busy}>
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: Space.base }}>
            <View style={s.effects}>
              {[
                `Your ${planName ?? ''} plan renews by itself at the end of each billing month until you cancel it.`,
                `You authorise a mandate of up to ${inr(amount)} a month (your plan’s price incl. GST). Nothing is charged now except a refundable ₹1 check some banks make.`,
                bankOnly
                  ? 'Plans above ₹15,000 renew through a bank mandate (eNACH): you approve it once with your net banking or debit card.'
                  : 'Pay with UPI AutoPay, a card or a bank mandate (eNACH).',
                'We tell you a few days before each charge. Cancelling your plan turns automatic renewal off.',
                'If you upgrade later, turn it on again for the new amount.',
              ].map((e) => (
                <View key={e} style={s.effectRow}>
                  <View style={s.effectDot} />
                  <Text style={[s.bodySmall, { flex: 1 }]}>{e}</Text>
                </View>
              ))}
            </View>
            <Checkbox checked={agreed} onChange={setAgreed} disabled={busy}>
              <Text style={s.bodySmall}>
                I have read and agree to the{' '}
                {terms
                  ? <Text style={s.link} onPress={() => Linking.openURL(terms.url)}>Terms & Conditions</Text>
                  : 'Terms & Conditions'}
                {' '}on behalf of my company, including automatic renewal.
              </Text>
            </Checkbox>
            {!terms && <Notice tone="error" text="The Terms & Conditions aren’t published yet. Contact Atelier support." />}
            {!!error && <Notice tone="error" text={error} />}
            <PillButton
              icon={busy ? undefined : 'lock'}
              label={busy ? 'Opening Cashfree…' : 'Set up automatic renewal'}
              loading={busy}
              disabled={!agreed || !terms || busy}
              onPress={turnOn}
            />
            <Text style={s.secure}>Authorised securely through Cashfree.</Text>
          </ScrollView>
        </Sheet>
      )}
    </View>
  )
}

// ─── Cancel, pause and reserve ───────────────────────────────────────────────
// The "Credits, cancellation and pausing" terms (privacy policy, data
// protection terms). Which buttons show comes from the server (can* flags).

function ControlRow({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  useTheme()
  return (
    <View style={s.controlRow}>
      <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
        <Text style={s.bodyStrong}>{title}</Text>
        <Text style={s.muted}>{text}</Text>
      </View>
      {!!children && <View style={s.controlButtons}>{children}</View>}
    </View>
  )
}

function ManagePlan({ controls: c, renewalAt, busy, onAction }: {
  controls: B2BPlanControls
  renewalAt: string | null
  busy: boolean
  onAction: (action: B2BPlanAction, done: string, credits?: number) => void
}) {
  useTheme()
  const cycleEnd = fmtDate(c.endsAt ?? renewalAt)
  const releaseOn = renewalAt ? fmtDate(new Date(Date.parse(renewalAt) - c.releaseDays * 86_400_000).toISOString()) : '—'

  async function cancel() {
    const ok = await confirmDialog({
      title: 'Cancel your plan?',
      body: `Your plan won’t renew and you won’t be charged for the next billing period (automatic renewal is turned off). You can keep using your credits until ${cycleEnd}; after that, try-ons stop until you choose a plan again. Top-up credits stay on the account. You can undo this until ${cycleEnd}.`,
      confirmLabel: 'Cancel plan', cancelLabel: 'Keep plan', danger: true,
    })
    if (ok) onAction('cancel', `Your plan is cancelled. It ends on ${cycleEnd}.`)
  }

  async function pause() {
    const ok = await confirmDialog({
      title: 'Pause plan credits?',
      body: `Try-ons can’t use your plan credits until you resume. Top-up credits can still be used. Pausing doesn’t stop your billing cycle: plan credits still expire on ${cycleEnd}.`,
      confirmLabel: 'Pause plan credits',
    })
    if (ok) onAction('pause', 'Your plan credits are paused. Resume them here whenever you’re ready.')
  }

  async function reserve() {
    const value = await promptDialog({
      title: 'Reserve plan credits',
      body: `Set plan credits aside for the end of your cycle. Try-ons can’t use them until ${releaseOn} (${c.releaseDays} days before the cycle ends), when they unlock by themselves. You can release them sooner.`,
      confirmLabel: 'Reserve',
      input: {
        label: `Plan credits to reserve (up to ${c.reserveMax.toLocaleString('en-IN')})`,
        initial: c.reservedCredits > 0 ? String(c.reservedCredits) : '',
        keyboardType: 'number-pad',
        validate: (v) => {
          const n = Number(v)
          if (!/^\d+$/.test(v) || n < 1) return 'Enter a whole number of credits.'
          if (n > c.reserveMax) return `You have ${c.reserveMax.toLocaleString('en-IN')} plan credits to reserve from.`
          return null
        },
      },
    })
    if (value) onAction('reserve', `${Number(value).toLocaleString('en-IN')} plan credits reserved until ${releaseOn}.`, Number(value))
  }

  return (
    <View style={s.block}>
      <SectionHeader title="Cancel, pause or reserve" detail="Changes apply to every device in this store." />
      <Card padded={false}>
        {c.cancelledAt ? (
          <ControlRow title="Plan cancelled"
            text={`Your plan won’t renew. You can keep using your credits until ${cycleEnd}; after that, try-ons stop until you choose a plan again.`}>
            {c.canUndoCancel && <PillButton label="Keep my plan" size="sm" variant="outline" disabled={busy} onPress={() => onAction('undo_cancel', 'Your plan is no longer cancelled. Turn automatic renewal on again below so it renews.')} />}
          </ControlRow>
        ) : (
          <ControlRow title="Cancel plan"
            text={c.canCancel
              ? `Stop your plan at the end of this billing period (${cycleEnd}). You keep using your credits until then.`
              : 'There’s no paid plan running to cancel.'}>
            {c.canCancel && <PillButton label="Cancel plan" size="sm" variant="ghost" disabled={busy} onPress={cancel} />}
          </ControlRow>
        )}

        <View style={s.listBorder} />
        {c.paused ? (
          <ControlRow title={`Plan credits paused${c.pausedAt ? ` since ${fmtDate(c.pausedAt)}` : ''}`}
            text={`Try-ons can only use top-up credits until you resume. Plan credits still expire on ${cycleEnd}.`}>
            {c.canResume && <PillButton label="Resume" size="sm" variant="secondary" disabled={busy} onPress={() => onAction('resume', 'Your plan credits can be used again.')} />}
          </ControlRow>
        ) : (
          <ControlRow title="Pause plan credits"
            text="Stop try-ons from using your plan credits on every device; top-up credits can still be used. Pausing doesn’t stop your billing cycle: unused plan credits still expire at its end.">
            {c.canPause && <PillButton label="Pause" size="sm" variant="outline" disabled={busy} onPress={pause} />}
          </ControlRow>
        )}

        <View style={s.listBorder} />
        {c.reservedCredits > 0 ? (
          <ControlRow title={`${c.reservedCredits.toLocaleString('en-IN')} plan credits reserved`}
            text={`Set aside for the end of your cycle. They unlock on ${fmtDate(c.reserveReleasesAt)}; until then try-ons use your other credits.`}>
            {c.canReserve && <PillButton label="Change" size="sm" variant="outline" disabled={busy} onPress={reserve} />}
            <PillButton label="Release" size="sm" variant="ghost" disabled={busy} onPress={() => onAction('reserve', 'Your reserved credits are released.', 0)} />
          </ControlRow>
        ) : (
          <ControlRow title="Reserve plan credits"
            text={c.canReserve
              ? `Keep plan credits for the last ${c.releaseDays} days of your cycle instead of pausing. They unlock by themselves on ${releaseOn}.`
              : `You can reserve plan credits while a paid plan is running, until ${c.releaseDays} days before it ends.`}>
            {c.canReserve && c.reserveMax > 0 && <PillButton label="Reserve" size="sm" variant="outline" disabled={busy} onPress={reserve} />}
          </ControlRow>
        )}
      </Card>
    </View>
  )
}

// ─── Confirm + Terms + pay ───────────────────────────────────────────────────

function ConfirmPurchase({ purchase, billing, setupProblem, credits, resumed, viaPlay = false, playPrices = null, onBilling, onClose, onDone }: {
  purchase: Purchase
  /** Android: buy through Google Play (Cashfree only after Google's choice screen). */
  viaPlay?: boolean
  playPrices?: Record<string, PlayProduct> | null
  billing: B2BBilling | null
  /** Why payment can't start yet (Cashfree / Terms not set up), or null. */
  setupProblem: string | null
  credits: { planCredits: number; topupCredits: number }
  /** Back from step 1 (the mandate): the Terms were accepted there. */
  resumed?: boolean
  onBilling: (b: B2BBilling) => void
  onClose: () => void
  onDone: (notice: Notice) => void
}) {
  useTheme()
  const [agreed, setAgreed] = useState(!!resumed)
  const [busy, setBusy] = useState<null | 'mandate' | 'paying' | 'confirming'>(null)
  const [mandateReady, setMandateReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Android: the token from Google's choice screen once the store picked Cashfree.
  const [choiceToken, setChoiceToken] = useState<string | null>(null)
  const terms = billing?.terms ?? null
  const { planCredits, topupCredits } = credits
  const canPay = !setupProblem && !!terms
  const playMode = viaPlay && !choiceToken
  const playProductId = purchase.kind === 'plan' ? purchase.plan.playProductId : purchase.pack.playProductId
  const playProduct = playProductId ? playPrices?.[playProductId] : undefined

  const isPlan = purchase.kind === 'plan'
  const title = isPlan ? `${purchase.plan.name} plan` : `${purchase.pack.credits.toLocaleString('en-IN')} top-up credits`
  const item = isPlan ? purchase.plan : purchase.pack
  const gstPct = billing ? Math.round(billing.gstRate * 100) : null
  const nextRenewal = new Date(Date.now() + 30 * 86_400_000).toISOString() // display only; the server sets it

  // Plans renew automatically: without a mandate covering this plan, step 1
  // sets one up (the server refuses the plan payment otherwise).
  const ap = viaPlay && !choiceToken ? null : billing?.autopay
  const covered = !!ap?.authorised && (ap.maxAmountInr ?? 0) >= (isPlan ? purchase.plan.totalInr : 0)
  const needsMandate = isPlan && !!ap?.required && !covered && !mandateReady
  const twoSteps = isPlan && !!ap?.required && (!covered || mandateReady || !!resumed)

  const effects: string[] = isPlan
    ? [
        `Starts a new monthly cycle today with ${purchase.plan.credits.toLocaleString('en-IN')} plan credits, ending around ${fmtDate(nextRenewal)}.`,
        ...(purchase.plan.action === 'upgrade' ? ['Charged at the full price of the new plan — no proration.'] : []),
        ...(planCredits > 0 ? [`Your ${planCredits.toLocaleString('en-IN')} unused plan credits from the current cycle will expire.`] : []),
        ...(topupCredits > 0 ? [`Your ${topupCredits.toLocaleString('en-IN')} top-up credits are kept.`] : []),
        'Plan credits expire at the end of each cycle and do not carry forward. There is no grace period.',
        ap?.required
          ? `Renews automatically each month until you cancel it: ${inr(purchase.plan.totalInr)} (incl. GST) is charged on the day each billing month ends.${
              covered ? '' : ' First you authorise a mandate for up to that amount (UPI AutoPay, card or bank mandate), then you pay for this month.'}`
          : ap?.state === 'on' && purchase.plan.totalInr <= (ap.maxAmountInr ?? 0)
            ? 'Automatic renewal stays on and renews this plan from your next billing month.'
            : 'To renew by itself each month, turn on automatic renewal after paying.',
        ...(ap?.required && !covered && purchase.plan.totalInr > 15_000
          ? ['Plans above ₹15,000 renew through a bank mandate (eNACH): you approve it once with net banking or a debit card. It can take a few days for the bank to confirm; you can pay for this month meanwhile.']
          : []),
        ...(ap?.required && !covered && ap.authorised ? ['This replaces your current automatic renewal mandate.'] : []),
        ...(playMode ? ['Renews automatically each month through Google Play until you cancel it (here, or in Google Play).'] : []),
      ]
    : [
        `Adds ${purchase.pack.credits.toLocaleString('en-IN')} credits that never expire.`,
        'Top-up credits are used after your monthly plan credits and are kept through renewals and upgrades.',
      ]

  /** Step 1: authorise the mandate for this plan. Web leaves for Cashfree and comes back with ?autopay=&buy=. */
  async function setUpMandate() {
    if (!isPlan) return
    setError(null)
    setBusy('mandate')
    try {
      const start = await startB2BAutopay({
        acceptTerms: agreed, termsVersion: terms!.version, planId: purchase.plan.id,
        platform: Platform.OS === 'web' ? 'web' : 'native',
      })
      if (!start.covered) {
        await openB2BAutopay(start)
        if (Platform.OS === 'web') return // the page is leaving for Cashfree
      }
      // App (or already covered): ask the server whether the mandate is authorised now.
      for (let i = 0; i < 4; i++) {
        const b = await fetchB2BBilling()
        onBilling(b)
        if (start.covered || (b.autopay?.authorised && (b.autopay.maxAmountInr ?? 0) >= purchase.plan.totalInr)) {
          setMandateReady(true)
          setBusy(null)
          return
        }
        await new Promise((r) => setTimeout(r, 2000))
      }
      setError('Automatic renewal wasn’t set up, so the plan can’t be paid for yet. Please try again.')
      setBusy(null)
    } catch (e: any) {
      setError(e?.message ?? 'Automatic renewal could not start. Please try again.')
      setBusy(null)
    }
  }

  /** Android: the server checks the rules, then Google Play takes the payment, then the server verifies it. */
  async function payOnPlay() {
    setError(null)
    if (!playProduct) { setError('This isn’t on Google Play yet. Please try again later or contact Atelier support.'); return }
    setBusy('paying')
    try {
      const prep = await prepareB2BPlayPurchase({
        kind: purchase.kind, itemId: isPlan ? purchase.plan.id : purchase.pack.id, acceptTerms: agreed, termsVersion: terms!.version,
      })
      const out = await buyOnPlay({
        productId: prep.productId, type: prep.productType === 'subs' ? 'subs' : 'in-app',
        accountId: prep.accountId, profileId: prep.profileId, offerToken: playProduct.offerToken, replace: prep.replace,
      })
      if (out.kind === 'cancelled') { setBusy(null); return }
      if (out.kind === 'error') { setError(out.message); setBusy(null); return }
      if (out.kind === 'alternative') {
        // Cashfree chosen on Google's choice screen: the Cashfree steps follow, with this token.
        setChoiceToken(out.token)
        setBusy(null)
        return
      }
      if (out.kind === 'pending' || out.purchase.pending) {
        onDone({ tone: 'info', text: 'Google Play is waiting for the payment. It’s applied here as soon as it goes through.' })
        return
      }
      setBusy('confirming')
      const st = await verifyB2BPlayPurchase(prep.productId, out.purchase.purchaseToken)
      if (st.status === 'paid' || st.status === 'review') await finishPlayPurchase(out.purchase, prep.productType !== 'subs')
      onDone(prep.replace?.mode === 'deferred' && st.status === 'pending'
        ? { tone: 'ok', text: 'Your plan changes when your current billing month ends.' }
        : noticeFor(st))
    } catch (e: any) {
      setError(e?.message ?? 'Could not complete the purchase. Please try again.')
      setBusy(null)
    }
  }

  async function pay() {
    setError(null)
    setBusy('paying')
    try {
      const order = await createB2BOrder({
        kind: purchase.kind,
        itemId: isPlan ? purchase.plan.id : purchase.pack.id,
        acceptTerms: agreed,
        termsVersion: terms!.version,
        platform: Platform.OS === 'web' ? 'web' : 'native',
        ...(choiceToken ? { externalTransactionToken: choiceToken } : {}),
      })
      try {
        await openB2BCheckout(order)
      } catch {
        // Closed or failed checkout — the server check below is the authority.
      }
      setBusy('confirming')
      onDone(noticeFor(await confirmB2BPayment(order.orderId)))
    } catch (e: any) {
      setError(e?.message ?? 'Could not start the payment. Please try again.')
      setBusy(null)
    }
  }

  return (
    <Sheet visible title={title} onClose={onClose} closeDisabled={!!busy}>
      <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: Space.base }}>
        <View style={s.priceTable}>
          <View style={s.priceRow}><Text style={s.body}>Price</Text><Text style={s.body}>{inr(item.priceInr)}</Text></View>
          <View style={s.priceRow}><Text style={s.body}>GST{gstPct != null ? ` (${gstPct}%)` : ''}</Text><Text style={s.body}>{inr(item.gstInr)}</Text></View>
          <View style={[s.priceRow, s.priceTotal]}><Text style={s.bodyStrong}>Total</Text><Text style={s.sheetAmount}>{inr(item.totalInr)}</Text></View>
          {playMode && (
            <View style={s.priceRow}>
              <Text style={s.bodySmall}>On Google Play</Text>
              <Text style={s.bodySmall}>{playProduct?.displayPrice ?? (playPrices ? 'Not available yet' : 'Loading…')}</Text>
            </View>
          )}
        </View>

        <View style={s.effects}>
          {effects.map((e) => (
            <View key={e} style={s.effectRow}>
              <View style={s.effectDot} />
              <Text style={[s.bodySmall, { flex: 1 }]}>{e}</Text>
            </View>
          ))}
        </View>

        <Checkbox checked={agreed} onChange={setAgreed} disabled={!!busy}>
          <Text style={s.bodySmall}>
            I have read and agree to the{' '}
            {terms
              ? <Text style={s.link} onPress={() => Linking.openURL(terms.url)}>Terms & Conditions</Text>
              : 'Terms & Conditions'}
            {' '}on behalf of my company{isPlan ? ', including automatic renewal' : ''}.
          </Text>
        </Checkbox>

        {twoSteps && (
          <View style={s.steps}>
            <Text style={[s.bodySmall, !needsMandate && s.stepDone]}>
              {needsMandate ? '1. Set up automatic renewal' : '✓ 1. Automatic renewal set up'}
            </Text>
            <Text style={[s.bodySmall, needsMandate && s.muted]}>2. Pay {inr(item.totalInr)} for this month</Text>
          </View>
        )}

        {!!setupProblem && <Notice tone="error" text={setupProblem} />}
        {!!error && <Notice tone="error" text={error} />}

        {playMode ? (
          <PillButton
            icon={busy ? undefined : 'lock'}
            label={busy === 'paying' ? 'Opening Google Play…' : busy === 'confirming' ? 'Confirming purchase…' : 'Continue to Google Play'}
            loading={!!busy}
            disabled={!agreed || !canPay || !!busy || !playProduct}
            onPress={payOnPlay}
          />
        ) : needsMandate ? (
          <PillButton
            icon={busy ? undefined : 'lock'}
            label={busy === 'mandate' ? 'Opening Cashfree…' : 'Set up automatic renewal'}
            loading={!!busy}
            disabled={!agreed || !canPay || !!busy}
            onPress={setUpMandate}
          />
        ) : (
          <PillButton
            icon={busy ? undefined : 'lock'}
            label={busy === 'paying' ? 'Opening payment…' : busy === 'confirming' ? 'Confirming payment…' : `Pay ${inr(item.totalInr)}`}
            loading={!!busy}
            disabled={!agreed || !canPay || !!busy}
            onPress={pay}
          />
        )}
        <Text style={s.secure}>{playMode ? 'Paid securely through Google Play.' : 'Paid securely through Cashfree.'}</Text>
      </ScrollView>
    </Sheet>
  )
}

const s = themed(() => StyleSheet.create({
  block: { gap: Space.base },
  hero: { gap: Space.lg, backgroundColor: Colors.bgDark, borderRadius: Radius.xl, padding: Space.xl },
  heroTop: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: Space.md },
  heroLabel: { ...Typography.label, color: Colors.textOnDarkMuted },
  planRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.sm },
  period: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  big: { ...Typography.numeral, fontSize: 64, lineHeight: 70, color: Colors.textOnDark },
  heroLine: { ...Typography.body, color: Colors.textOnDarkMuted },
  heroMuted: { ...Typography.bodySmall, color: Colors.textOnDarkMuted },
  // Credits to spend (left) beside where they come from (right); under each other when narrow.
  heroBody: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.xl, alignItems: 'stretch' },
  balance: { gap: Space.base, flexBasis: 360, flexGrow: 3, flexShrink: 1, minWidth: 0 },
  allowance: { gap: Space.sm, alignSelf: 'stretch' },
  bar: { height: 12, borderRadius: 6, backgroundColor: 'rgba(236,228,225,0.14)', overflow: 'hidden' },
  // Used credits, in red, so how much is spent reads at a glance.
  barFill: { height: '100%', backgroundColor: '#E58C7B', borderRadius: 6 },
  barLegend: { flexDirection: 'row', justifyContent: 'space-between', gap: Space.md },
  heroStrong: { ...Weight.semibold, color: Colors.textOnDark },
  heroWarn: { color: '#E58C7B' },
  split: {
    flexBasis: 240, flexGrow: 2, flexShrink: 1, minWidth: 0, gap: Space.base, justifyContent: 'center',
    borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: 'rgba(236,228,225,0.2)', paddingLeft: Space.xl,
  },
  splitNarrow: {
    flexBasis: '100%', flexDirection: 'row', flexWrap: 'wrap',
    borderLeftWidth: 0, paddingLeft: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(236,228,225,0.2)', paddingTop: Space.lg,
  },
  splitCell: { gap: 2 },
  // Side by side under the balance on narrow screens.
  splitCellNarrow: { flexBasis: 200, flexGrow: 1, flexShrink: 1, minWidth: 0 },
  splitNum: { ...Typography.numeral, fontSize: 32, lineHeight: 38, color: Colors.textOnDark },

  plans: { flexDirection: 'row', gap: Space.md },
  plansStacked: { flexDirection: 'column' },
  // Row: equal shares. Stacked: natural height (basis 0 in a column collapses the cards).
  planCardRow:   { flexBasis: 0, flexGrow: 1 },
  planCardStack: { alignSelf: 'stretch' },
  planCard: {
    minWidth: 0, backgroundColor: Colors.bgCard, borderRadius: Radius.xl,
    borderWidth: 1, borderColor: Colors.border, padding: Space.lg, gap: Space.xs,
  },
  planCurrent: { borderColor: Colors.secondary, borderWidth: 2 },
  packCard: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.base, borderRadius: Radius.lg },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.sm, minHeight: 26 },
  planName: { ...Typography.h3 },
  planPrice: { ...Typography.numeral, fontSize: 36, lineHeight: 44, marginTop: Space.sm },
  planCredits: { ...Typography.body, ...Weight.medium, marginTop: Space.xs },
  reason: { ...Typography.caption, marginTop: Space.xs },
  reasonStrong: { ...Typography.bodySmall, color: Colors.error },
  packOff: { opacity: 0.7 },

  body: { ...Typography.body },
  bodySmall: { ...Typography.bodySmall },
  bodyStrong: { ...Typography.body, ...Weight.semibold },
  muted: { ...Typography.bodySmall, color: Colors.textMuted },
  amount: { ...Typography.body, ...Weight.semibold, fontVariant: ['tabular-nums'] },
  link: { ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline' },
  listRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
  listBorder: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle },
  listRight: { flexDirection: 'row', alignItems: 'center', gap: Space.md },
  controlRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
  controlButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },

  priceTable: { gap: Space.sm, backgroundColor: Colors.bgSubtle, borderRadius: Radius.lg, padding: Space.base },
  priceRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' },
  priceTotal: { borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: Space.sm, marginTop: Space.xs },
  sheetAmount: { ...Typography.numeral, fontSize: 26, lineHeight: 32 },
  effects: { gap: Space.sm },
  steps: { gap: Space.xs, backgroundColor: Colors.bgSubtle, borderRadius: Radius.lg, padding: Space.base },
  stepDone: { color: Colors.textMuted },
  effectRow: { flexDirection: 'row', gap: Space.md, alignItems: 'flex-start' },
  effectDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.primary, marginTop: 8 },
  secure: { ...Typography.caption, textAlign: 'center' },
}))
