import { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, StyleSheet, Linking, useWindowDimensions, Platform } from 'react-native'
import { ON_ANDROID, say } from '../../lib/wording'
import { useFocusEffect, useGlobalSearchParams, useRouter } from 'expo-router'
import { useAccountStore, usableCredits } from '../../lib/account'
import { SUPPORT_EMAIL } from '../../lib/b2b'
import { inr } from '../../lib/pricing'
import { apiCall, fetchB2BBilling, setB2BPlanControl, type B2BBilling, type B2BPlanAction, type B2BPlanControls } from '../../lib/api'
import { confirmB2BPayment } from '../../lib/b2bCheckout'
import { openWebCheckout } from '../../lib/webCheckout'
import { composeEmail } from '../../lib/emailChooser'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import {
  Card, Icon, Notice, Page, PageHeader, PillButton, SectionHeader, Tag, TextLink, Title, confirmDialog, promptDialog,
} from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import {
  AutoRenew, ConfirmPurchase, ControlRow, PlanChooser, autopayNotice, fmtDate, noticeFor, setupProblemOf,
  type BillingNotice, type Purchase, type ShownPlan,
} from '../../components/store/PlanBilling'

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


export default function PlanScreen() {
  useTheme()
  const { width } = useWindowDimensions()
  const router = useRouter()
  // Global: this screen is also shown by the store layout while it is paused.
  const params = useGlobalSearchParams<{ order_id?: string; autopay?: string; buy?: string }>()
  const account = useAccountStore((st) => st.account)
  const session = useAccountStore((st) => st.session)
  const refresh = useAccountStore((st) => st.refresh)
  const [invoices, setInvoices] = useState<Invoice[]>([])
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
    if (clientId) loadInvoices(clientId).then(setInvoices)
  }, [refresh, loadBilling, clientId])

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
  // Android has no Automatic renewal section, so the date itself says whether the plan renews.
  const wontRenew = ON_ANDROID && !!billing?.autopay && billing.autopay.state !== 'on' && !billing.playPlan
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

      {/* Android: renewal is set up on the checkout page, and stopped under Cancel plan below. */}
      {!ON_ANDROID && !!billing?.autopay && !billing.playPlan && (
        <AutoRenew autopay={billing.autopay} terms={billing.terms} planName={planName} onReturned={() => afterAutopay()} />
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

      {!ON_ANDROID && <View style={s.block}>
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
      </View>}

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
            {c.canUndoCancel && <PillButton label="Keep my plan" size="sm" variant="outline" disabled={busy} onPress={() => onAction('undo_cancel', say('Your plan is no longer cancelled. To have it renew by itself again, open “Choose a plan or top-up” and turn on automatic renewal.', 'Your plan is no longer cancelled. Turn automatic renewal on again below so it renews.'))} />}
          </ControlRow>
        ) : (
          <ControlRow title="Cancel plan"
            text={c.canCancel
              ? `Stop your plan at the end of this ${say('', 'billing ')}period (${cycleEnd}). You keep using your credits until then.`
              : say('There’s no plan running to cancel.', 'There’s no paid plan running to cancel.')}>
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
            text={`Stop try-ons from using your plan credits on every device; top-up credits can still be used. Pausing doesn’t stop your ${say('plan’s', 'billing')} cycle: unused plan credits still expire at its end.`}>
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

  body: { ...Typography.body },
  bodyStrong: { ...Typography.body, ...Weight.semibold },
  muted: { ...Typography.bodySmall, color: Colors.textMuted },
  amount: { ...Typography.body, ...Weight.semibold, fontVariant: ['tabular-nums'] },
  listRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
  listBorder: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle },
  listRight: { flexDirection: 'row', alignItems: 'center', gap: Space.md },
  controlRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
}))
