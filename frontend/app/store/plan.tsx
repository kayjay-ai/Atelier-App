import { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, useWindowDimensions } from 'react-native'
import { ON_ANDROID, say } from '../../lib/wording'
import { useFocusEffect, useGlobalSearchParams, useRouter } from 'expo-router'
import { useAccountStore, usableCredits } from '../../lib/account'
import { SUPPORT_EMAIL } from '../../lib/b2b'
import { inr } from '../../lib/pricing'
import { fetchB2BBilling, setB2BPlanControl, type B2BBilling, type B2BPlanAction, type B2BPlanControls } from '../../lib/api'
import { confirmB2BPayment } from '../../lib/b2bCheckout'
import { openWebCheckout } from '../../lib/webCheckout'
import { composeEmail } from '../../lib/emailChooser'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import {
  Card, Icon, Notice, Page, PageHeader, PillButton, SectionHeader, Tag, Title, confirmDialog, promptDialog,
} from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { DotGrid, IconDisc, MistCard } from '../../components/CardArt'
import {
  ConfirmPurchase, ControlRow, PlanChooser, autopayNotice, fmtDate, noticeFor, setupProblemOf,
  type BillingNotice, type Purchase, type ShownPlan,
} from '../../components/store/PlanBilling'

// Spec §2.9 — the store pays for its plan and credit top-ups here (Cashfree).
// Prices, credits and what may be bought come from the server (GET
// /api/b2b/billing); the app never decides an amount. Billing rules:
//   • plans renew automatically: buying one is two steps, authorise the
//     Cashfree mandate, then pay the first month (ConfirmPurchase; the server
//     refuses a plan order without a mandate, lib/autopay.mjs). This screen has
//     no Automatic renewal or Invoices section; the date at the top says
//     whether the plan renews. No grace period: plan credits expire at the
//     end of each cycle;
//   • any plan payment (incl. upgrades, full price) starts a new cycle today;
//   • top-up credits never expire and are spent after plan credits;
//   • top-ups: only packs the plan offers, on a running plan that isn't
//     cancelled, once plan credits are at 20% or less and the last top-up is
//     used up, at most 2 a cycle (b2b-topup-rules.sql; the server decides);
//   • every payment needs the Terms ticked;
//   • prices are shown excl. GST; the store is charged price + 18% GST.
// Android app: nothing is bought here. One button opens the website's checkout
// page (app/checkout.tsx), where the store picks a plan or top-up and pays; the
// website then opens this screen again with ?order_id= (lib/webCheckout.ts).
// The plans, packs and pay steps are in components/store/PlanBilling.tsx.
// The store can also cancel its plan, pause its plan credits (top-ups stay
// usable) and reserve plan credits for the end of the cycle (ManagePlan below;
// rules in store-plan-controls.sql and store-pause-plan-credits.sql).

function requestChange(subject: string, company: string) {
  if (!SUPPORT_EMAIL) return
  composeEmail({ to: SUPPORT_EMAIL, subject, body: `Company: ${company}\n\n` })
}

export default function PlanScreen() {
  useTheme()
  const { width } = useWindowDimensions()
  const router = useRouter()
  // Global: this screen is also shown by the store layout while it is paused.
  const params = useGlobalSearchParams<{ order_id?: string; autopay?: string; buy?: string }>()
  const account = useAccountStore((st) => st.account)
  const session = useAccountStore((st) => st.session)
  const refresh = useAccountStore((st) => st.refresh)
  const [billing, setBilling] = useState<B2BBilling | null>(null)
  const [billingError, setBillingError] = useState<string | null>(null)
  const [purchase, setPurchase] = useState<Purchase | null>(null)
  // Back from authorising the mandate for a plan: its payment step, Terms already accepted.
  const [resumed, setResumed] = useState(false)
  const [notice, setNotice] = useState<BillingNotice | null>(null)
  const [controlBusy, setControlBusy] = useState(false)
  const clientId = account?.type === 'b2b_company' ? account.client.id : null
  const [opening, setOpening] = useState(false)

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
      setBillingError(e?.message ?? say('Could not load your plan.', 'Could not load billing.'))
    }
  }, [clientId])

  const reloadAll = useCallback(() => {
    refresh(true)
    loadBilling()
  }, [refresh, loadBilling])

  useFocusEffect(useCallback(() => { reloadAll() }, [reloadAll]))

  // Android: choose and pay on the website. Coming back with an order (or a new
  // mandate) in the link is handled below, like a return from web checkout; a
  // browser closed by hand just reloads, in case the payment went through.
  const buyOnWebsite = useCallback(async () => {
    setOpening(true)
    try {
      await openWebCheckout('store')
    } catch (e: any) {
      console.warn('[Atelier] opening the checkout page failed:', e?.message)
      setNotice({ tone: 'error', text: 'Couldn’t open plans. Check your connection and try again.' })
    } finally {
      setOpening(false)
      reloadAll()
    }
  }, [reloadAll])

  // Web checkout, and the website on Android, return here with ?order_id= — confirm it once.
  const confirmedReturn = useRef<string | null>(null)
  useEffect(() => {
    const orderId = typeof params.order_id === 'string' ? params.order_id : null
    if (!orderId || confirmedReturn.current === orderId || !clientId) return
    confirmedReturn.current = orderId
    confirmB2BPayment(orderId)
      .then((st) => setNotice(noticeFor(st)))
      .catch((e) => setNotice({ tone: 'error', text: e?.message ?? say('Could not check your plan. Please try again.', 'Could not check the payment.') }))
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
  // There is no Automatic renewal section, so the date itself says whether the plan renews.
  const wontRenew = !!billing?.autopay && billing.autopay.state !== 'on' && !billing.playPlan
  const periodLine = !planCreditsEnd ? null
    : onTrial ? `Free trial ${endPassed ? 'ended' : 'ends'} ${fmtDate(planCreditsEnd)}`
      : `${endPassed ? 'Plan ended' : cancelled ? 'Cancelled · ends' : wontRenew ? 'Ends' : 'Renews'} ${fmtDate(planCreditsEnd)}`
  const planName = billing?.store.planName ?? plan?.name ?? null

  // Until the server answers, show the plans without GST totals or buttons —
  // GST and what may be bought come only from the server. Only plans on sale,
  // the same list billing answers with, so retired plans don't flash up first.
  const plans: ShownPlan[] =
    billing?.plans ?? account.plans.filter((p) => p.active).map((p) => ({
      id: p.id, name: p.name, priceInr: p.priceInr, gstInr: null, totalInr: null, cycle: p.cycle, credits: p.creditsIncluded,
      current: p.id === plan?.id, action: null, allowed: false, reason: null,
    }))
  const nowMs = Date.now()
  const trialEnded = !!client.trialEndsAt && !renewalAt && Date.parse(client.trialEndsAt) < nowMs
  const planLapsed = client.status === 'suspended' || trialEnded || (!!renewalAt && Date.parse(renewalAt) < nowMs)

  const setupProblem = setupProblemOf(billing, billingError)

  const statusTone = (st: string) => (st === 'paid' ? 'success' : st === 'review' ? 'warning' : 'error') as 'success' | 'warning' | 'error'

  const wide = width >= 900
  const usedPct = Math.round((1 - pct) * 100)
  const planTitle = (
    <View style={s.planRow}>
      <Title size="h2" style={s.planName}>{planName ?? 'No plan yet'}</Title>
      {onTrial && <Tag label="Free trial" tone="warning" />}
      {cancelled && !endPassed && <Tag label="Cancelled" tone="warning" />}
      {paused && <Tag label="Paused" tone="warning" />}
    </View>
  )
  const period = !!periodLine && (
    <View style={[s.period, !wide && s.periodNarrow]}>
      <Icon name="clock" size={15} color={Colors.text} />
      <Text style={s.periodText}>{periodLine}</Text>
    </View>
  )
  const balance = (
    <View accessible accessibilityLabel={`${total.toLocaleString('en-IN')} credits available`}>
      <Text style={s.big}>{total.toLocaleString('en-IN')}</Text>
      <Text style={s.body}>credits available to use</Text>
      {paused
        ? <Text style={s.muted}>Plan credits paused · top-up credits can still be used</Text>
        : reserved > 0 && (
          <Text style={s.muted}>
            {reserved.toLocaleString('en-IN')} plan credits reserved until {fmtDate(controls?.reserveReleasesAt ?? null)}
          </Text>
        )}
    </View>
  )
  const allowance = included > 0 && (
    <View style={s.allowance}>
      <View style={s.bar} accessibilityLabel={`${usedPct}% of plan credits used`}>
        <View style={[s.barFill, { width: `${usedPct}%` }]} />
      </View>
      <View style={s.barLegend}>
        <Text style={s.legend}>
          <Text style={[Weight.semibold, (low || total <= 0) && { color: Colors.error }]}>{usedPlan.toLocaleString('en-IN')}</Text>
          {` of ${included.toLocaleString('en-IN')} plan credits used`}
        </Text>
        <Text style={s.muted}>{usedPct}%</Text>
      </View>
    </View>
  )

  return (
    <Page width="wide" footer={<LegalFooter links={false} />}>
      <PageHeader title="Plan & Credits" subtitle="Credits are shared by every device in this store." />

      {notice && (
        <Notice tone={notice.tone === 'ok' ? 'success' : notice.tone === 'error' ? 'error' : 'info'} text={notice.text} onClose={() => setNotice(null)} />
      )}

      {/* What the store has: credits to spend and the plan in one white card,
          where the credits come from in two tiles beside it (below it, side by
          side, when narrow). */}
      <View style={[s.top, wide && s.topWide]}>
        <View style={[s.hero, wide && s.heroWide]}>
          <DotGrid color={Colors.accent} fade={Colors.bgCard} />
          {wide ? (
            <>
              <View style={s.balance}>{balance}</View>
              <View style={s.heroRule} />
              <View style={s.plan}>
                <View style={{ gap: Space.xs }}>
                  <Text style={s.caramelLabel}>YOUR PLAN</Text>
                  {planTitle}
                </View>
                {period}
                {allowance}
              </View>
            </>
          ) : (
            <>
              <View style={s.heroTop}>
                <View style={{ gap: Space.xs, flexShrink: 1 }}>
                  <Text style={s.caramelLabel}>YOUR PLAN</Text>
                  {planTitle}
                </View>
                {period}
              </View>
              {balance}
              {allowance}
            </>
          )}
        </View>

        <View style={[s.tiles, wide && s.tilesWide]}>
          <MistCard padded={false} style={[s.tile, width < 600 && s.tileStacked]}>
            <IconDisc icon="premium" tone="white" color={Colors.caramel} size={44} />
            <View style={s.tileWords}>
              <Text style={s.tileLabel}>PLAN CREDITS</Text>
              <Text style={s.tileNum}>{planCredits.toLocaleString('en-IN')}</Text>
              <Text style={s.muted}>
                Used first{planCreditsEnd ? ` · ${endPassed ? 'expired' : 'expire'} ${fmtDate(planCreditsEnd)}` : ''}
              </Text>
            </View>
          </MistCard>
          <View style={[s.tile, s.tileWhite, width < 600 && s.tileStacked]}>
            <IconDisc icon="coins" color={Colors.caramel} size={44} />
            <View style={s.tileWords}>
              <Text style={s.tileLabel}>TOP-UP CREDITS</Text>
              <Text style={s.tileNum}>{topupCredits.toLocaleString('en-IN')}</Text>
              <Text style={s.muted}>Used after plan credits · never expire</Text>
            </View>
          </View>
        </View>
      </View>

      {total <= 0 && !renewalAt && !trialEndsAt
        ? <Notice tone="info" title="Choose a plan to start" text={say('Your credits are added as soon as your plan is confirmed.', 'Pick a plan below. Its credits are added as soon as the payment goes through.')} />
        : total <= 0
        ? <Notice tone="error" title="Credits used up" text="New try-ons are stopped until you choose a plan or top-up." />
        : low && <Notice tone="warning" text={`Running low — ${lowPct}% or less of your plan credits are left.`} />}
      {!!billingError && <Notice tone="error" text={billingError} actionLabel="Try again" onAction={reloadAll} />}

      {ON_ANDROID ? (
        billing && !billing.webCheckout
          ? <Notice tone="info" text="Plans and top-ups aren’t available right now. Please try again later or contact Atelier support." />
          : <PillButton label={opening ? 'Opening…' : 'Choose a plan or top-up'} loading={opening}
              disabled={!billing} disabledReason="Loading your plan…" onPress={buyOnWebsite} />
      ) : (
        <PlanChooser plans={plans} billing={billing} planLapsed={planLapsed} onChoose={setPurchase}
          onRequestCredits={!payEnabled && SUPPORT_EMAIL ? () => requestChange('Add credits', client.companyName) : undefined} />
      )}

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
            </View>
          </Card>
        </View>
      )}

      {!!controls && (
        <ManagePlan controls={controls} renewalAt={renewalAt} busy={controlBusy} onAction={control} />
      )}

      {!ON_ANDROID && billing && billing.payments.length > 0 && (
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

      {purchase && (
        <ConfirmPurchase
          purchase={purchase}
          billing={billing}
          setupProblem={setupProblem}
          credits={{ planCredits, topupCredits }}
          resumed={resumed}
          onBilling={setBilling}
          onClose={() => { setPurchase(null); setResumed(false) }}
          onDone={(n) => { setPurchase(null); setResumed(false); setNotice(n); reloadAll() }}
        />
      )}
    </Page>
  )
}

// ─── Cancel, pause and reserve ───────────────────────────────────────────────
// The "Credits, cancellation and pausing" terms (privacy policy, data
// protection terms). Which buttons show comes from the server (can* flags).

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
      body: `${say('Your plan won’t renew (automatic renewal is turned off).', 'Your plan won’t renew and you won’t be charged for the next billing period (automatic renewal is turned off).')} You can keep using your credits until ${cycleEnd}; after that, try-ons stop until you choose a plan again. Top-up credits stay on the account. You can undo this until ${cycleEnd}.`,
      confirmLabel: 'Cancel plan', cancelLabel: 'Keep plan', danger: true,
    })
    if (ok) onAction('cancel', `Your plan is cancelled. It ends on ${cycleEnd}.`)
  }

  async function pause() {
    const ok = await confirmDialog({
      title: 'Pause plan credits?',
      body: `Try-ons can’t use your plan credits until you resume. Top-up credits can still be used. Pausing doesn’t stop your ${say('plan’s', 'billing')} cycle: plan credits still expire on ${cycleEnd}.`,
      confirmLabel: 'Pause plan credits', caution: true,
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
            {c.canUndoCancel && <PillButton label="Keep my plan" size="sm" variant="outline" disabled={busy} onPress={() => onAction('undo_cancel', say('Your plan is no longer cancelled. To have it renew by itself again, open “Choose a plan or top-up” and turn on automatic renewal.', `Your plan is no longer cancelled. It runs until ${cycleEnd} and won’t renew by itself; renew it here once it ends.`))} />}
          </ControlRow>
        ) : (
          <ControlRow title="Cancel plan"
            text={c.canCancel
              ? `Stop your plan at the end of this ${say('', 'billing ')}period (${cycleEnd}). You keep using your credits until then.`
              : say('There’s no plan running to cancel.', 'There’s no paid plan running to cancel.')}>
            {c.canCancel && <PillButton label="Cancel plan" size="sm" variant="danger" disabled={busy} onPress={cancel} />}
          </ControlRow>
        )}

        <View style={s.listBorder} />
        {c.paused ? (
          <ControlRow title={`Plan credits paused${c.pausedAt ? ` since ${fmtDate(c.pausedAt)}` : ''}`}
            text={`Try-ons can only use top-up credits until you resume. Plan credits still expire on ${cycleEnd}.`}>
            {c.canResume && <PillButton label="Resume" size="sm" disabled={busy} onPress={() => onAction('resume', 'Your plan credits can be used again.')} />}
          </ControlRow>
        ) : (
          <ControlRow title="Pause plan credits"
            text={`Stop try-ons from using your plan credits on every device; top-up credits can still be used. Pausing doesn’t stop your ${say('plan’s', 'billing')} cycle: unused plan credits still expire at its end.`}>
            {c.canPause && <PillButton label="Pause" size="sm" variant="caution" disabled={busy} onPress={pause} />}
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
              : `You can reserve plan credits while a ${say('', 'paid ')}plan is running, until ${c.releaseDays} days before it ends.`}>
            {c.canReserve && c.reserveMax > 0 && <PillButton label="Reserve" size="sm" variant="outline" disabled={busy} onPress={reserve} />}
          </ControlRow>
        )}
      </Card>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  block: { gap: Space.base },
  top: { gap: Space.md },
  topWide: { flexDirection: 'row' },
  hero: {
    gap: Space.lg, padding: Space.lg, overflow: 'hidden',
    backgroundColor: Colors.bgCard, borderRadius: Radius.xl, borderWidth: 1, borderColor: Colors.border,
  },
  heroWide: { flex: 1.9, flexDirection: 'row', alignItems: 'center', gap: Space.xl, padding: Space.xl },
  heroRule: { width: 1, height: 112, backgroundColor: Colors.border },
  heroTop: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: Space.md },
  balance: { flexShrink: 1 },
  plan: { flex: 1, minWidth: 0, gap: Space.md },
  caramelLabel: { ...Typography.label, color: Colors.caramel },
  planRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.sm },
  planName: { fontSize: 26, lineHeight: 32 },
  period: {
    flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start',
    paddingHorizontal: Space.md, paddingVertical: 6, borderRadius: Radius.full, backgroundColor: Colors.bgSubtle,
  },
  periodNarrow: { backgroundColor: Colors.bgCard, borderWidth: 1, borderColor: Colors.border },
  periodText: { ...Typography.bodySmall },
  big: { ...Typography.numeral, fontSize: 72, lineHeight: 78, letterSpacing: -1.5 },
  allowance: { gap: Space.sm, alignSelf: 'stretch' },
  bar: { height: 8, borderRadius: 4, backgroundColor: Colors.bgSubtle, overflow: 'hidden' },
  // Used credits, in red, so how much is spent reads at a glance.
  barFill: { height: '100%', backgroundColor: Colors.error, borderRadius: 4 },
  barLegend: { flexDirection: 'row', justifyContent: 'space-between', gap: Space.md },
  legend: { ...Typography.bodySmall, flexShrink: 1 },

  tiles: { flexDirection: 'row', gap: Space.md },
  tilesWide: { flex: 1, flexDirection: 'column' },
  tile: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: Space.base, borderRadius: Radius.xl, padding: Space.lg },
  // A phone: the two tiles share a row, so the icon goes above the words.
  tileStacked: { flexDirection: 'column', alignItems: 'flex-start', gap: Space.md, padding: Space.base },
  tileWhite: { backgroundColor: Colors.bgCard, borderWidth: 1, borderColor: Colors.border },
  tileWords: { flexShrink: 1, minWidth: 0 },
  tileLabel: { ...Typography.label },
  tileNum: { ...Typography.numeral, fontSize: 30, lineHeight: 37 },

  body: { ...Typography.body },
  bodyStrong: { ...Typography.body, ...Weight.semibold },
  muted: { ...Typography.bodySmall, color: Colors.textMuted },
  amount: { ...Typography.body, ...Weight.semibold, fontVariant: ['tabular-nums'] },
  listRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
  listBorder: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle },
  listRight: { flexDirection: 'row', alignItems: 'center', gap: Space.md },
  controlRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
}))
