import { useState, type ReactNode } from 'react'
import { View, Text, ScrollView, StyleSheet, Linking, useWindowDimensions, Platform } from 'react-native'
import { say } from '../../lib/wording'
import { inr } from '../../lib/pricing'
import {
  fetchB2BBilling, createB2BOrder, startB2BAutopay,
  type B2BAutopay, type B2BBilling, type B2BPlanOption, type B2BTopupPack, type B2BPaymentStatus,
} from '../../lib/api'
import { openB2BCheckout, openB2BAutopay, confirmB2BPayment } from '../../lib/b2bCheckout'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import { DotGrid, IconDisc } from '../CardArt'
import { Card, Checkbox, Notice, PillButton, SectionHeader, Sheet, Tag } from '../../lib/ui'

// Choosing and paying for a store's plan or top-up credits: the plans and packs,
// the confirm-and-pay step, and automatic renewal. Shown in Plan & Credits
// (app/store/plan.tsx: web and iPad, without AutoRenew) and on the website's
// checkout page, where the Android app sends stores to pay (app/checkout.tsx).

export const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'

// Bigger than the current plan → "Upgrade"; smaller (or no current plan) →
// "Choose". The current plan has no button while it's live; once it has lapsed
// it shows "Renew" (automatic renewal, when on, renews it before that).
// What each button may do still comes from the server (action / allowed).
function planButtonLabel(p: { priceInr: number; current: boolean }, currentPrice: number | null): string {
  if (p.current) return 'Renew'
  return currentPrice != null && p.priceInr > currentPrice ? 'Upgrade' : 'Choose'
}

export type Purchase = { kind: 'plan'; plan: B2BPlanOption } | { kind: 'topup'; pack: B2BTopupPack }
export type BillingNotice = { tone: 'ok' | 'info' | 'error'; text: string }

export function noticeFor(st: B2BPaymentStatus): BillingNotice {
  if (st.status === 'paid') {
    const r = st.result ?? {}
    if (!r.kind) return { tone: 'ok', text: say('Your plan is updated.', 'Payment received.') }
    return r.kind === 'topup'
      ? { tone: 'ok', text: `${say('', 'Payment received — ')}${Number(r.credits_added ?? 0).toLocaleString('en-IN')} top-up credits added.` }
      : { tone: 'ok', text: `${say('Your', 'Payment received — your')} plan is active until ${fmtDate((r.renewal_at as string) ?? null)}.` }
  }
  if (st.status === 'failed') return { tone: 'error', text: say('This wasn’t completed. No money was taken.', 'The payment was not completed. No money was taken for this order.') }
  if (st.status === 'review') return { tone: 'error', text: say('We need to check this before updating your plan. Atelier support will contact you, and will either add your credits or return your money.', 'We received your payment but need to check it before applying it. Atelier support will contact you, and will either add your credits or refund the payment.') }
  return { tone: 'info', text: say('We’re still confirming this with your bank. It can take a minute — check back shortly.', 'We’re still confirming your payment with the bank. This can take a minute — refresh this page shortly.') }
}

export function autopayNotice(a: B2BAutopay | null): BillingNotice {
  if (a?.state === 'on') return { tone: 'ok', text: 'Automatic renewal is on. Your plan now renews by itself at the end of each billing month.' }
  if (a?.state === 'pending') {
    return { tone: 'info', text: 'Your bank is still approving the mandate. This takes a few minutes, or a few days for a bank mandate (eNACH). It shows here once it’s on.' }
  }
  return { tone: 'error', text: 'Automatic renewal wasn’t set up. You can try again, or renew by hand before your plan ends.' }
}

const METHOD_LABEL: Record<string, string> = { upi: 'UPI AutoPay', card: 'your card', enach: 'a bank mandate (eNACH)', pnach: 'a bank mandate' }
const methodLabel = (m: string | null) => (m ? METHOD_LABEL[m.toLowerCase()] ?? null : null)

/** Why payment can't start yet (shown in the confirm step), or null when it can. */
export function setupProblemOf(billing: B2BBilling | null, billingError: string | null): string | null {
  if (!billing) return `${billingError ?? 'Billing is not available right now.'} Please try again later or contact Atelier support.`
  if (billing.setup?.database === false) return 'Online payment isn’t switched on yet (the billing database update hasn’t been applied). Contact Atelier support.'
  if (!billing.setup?.cashfree) return 'Online payment isn’t switched on yet (Cashfree is not configured). Contact Atelier support.'
  if (!billing.setup?.terms) return 'Online payment isn’t switched on yet (the Terms & Conditions are not published). Contact Atelier support.'
  return null
}

// The three/four plans sit in one row on tablets / desktop; only narrow phones stack them.
const STACK_BELOW = 560
/** Four plans go two by two under this, so a price like ₹25,000 is never cut. */
const PAIR_BELOW = 800

/** A plan as shown before the server answers: no GST totals yet, and nothing to buy. */
export type ShownPlan = Omit<B2BPlanOption, 'gstInr' | 'totalInr'> & { gstInr: number | null; totalInr: number | null }

/** The plans and top-up packs, each with its button. What may be bought comes from the server. */
export function PlanChooser({ plans, billing, planLapsed, onChoose, onRequestCredits }: {
  plans: ShownPlan[]
  billing: B2BBilling | null
  /** The current plan ended: it can be renewed by hand. */
  planLapsed: boolean
  onChoose: (purchase: Purchase) => void
  /** Shown instead of the packs while there are none. */
  onRequestCredits?: () => void
}) {
  useTheme()
  const { width } = useWindowDimensions()
  const [plansWidth, setPlansWidth] = useState(0)
  const stackPlans = (plansWidth || width) < STACK_BELOW
  const pairPlans = !stackPlans && plans.length > 3 && (plansWidth || width) < PAIR_BELOW
  const packs = billing?.packs ?? []
  const topups = billing?.topups ?? null
  // Why the store can't buy top-ups now (the same for every pack its plan offers).
  const topupReason = topups ? topups.reason : (packs.find((k) => k.onPlan !== false && !k.allowed)?.reason ?? null)
  const currentPrice = plans.find((p) => p.current)?.priceInr ?? null
  const buy = (k: B2BTopupPack) => (
    <PillButton label="Buy" size="sm" variant="outline" disabled={!k.allowed}
      disabledReason={k.reason || topupReason || 'Top-up credits can’t be bought right now.'}
      onPress={() => onChoose({ kind: 'topup', pack: k })} style={s.buy} />
  )
  return (
    <>
      <View style={s.block}>
        <SectionHeader title="Plans" detail="Monthly. Prices exclude 18% GST." />
        <View style={[s.plans, stackPlans && s.plansStacked, pairPlans && s.plansPaired]} onLayout={(e) => setPlansWidth(e.nativeEvent.layout.width)}>
          {plans.map((p) => {
            const showButton = !!p.action && !(p.current && !planLapsed)
            const upgrade = planButtonLabel(p, currentPrice) === 'Upgrade'
            return (
              <View key={p.id} style={[s.planCard, stackPlans ? s.planCardStack : pairPlans ? s.planCardPair : s.planCardRow, p.current && s.planCurrent]}>
                {p.current && <DotGrid />}
                <View style={s.cardHead}>
                  <Text style={s.planName}>{p.name}</Text>
                  {p.current && <Tag label="Current plan" tone="dark" />}
                </View>
                {/* Stacked, there is room for the terms beside the price. */}
                <View style={stackPlans && s.priceLine}>
                  <Text style={s.planPrice} numberOfLines={1}>{inr(p.priceInr)}</Text>
                  <Text style={s.muted}>per {p.cycle === 'annual' ? 'year' : 'month'} + 18% GST</Text>
                </View>
                <View style={[s.planCredits, p.current && s.planCreditsCurrent]}>
                  <IconDisc icon="coins" tone={p.current ? 'white' : 'mist'} size={28} />
                  <Text style={[s.bodyStrong, { flexShrink: 1 }]}>{p.credits.toLocaleString('en-IN')} credits a month</Text>
                </View>
                <View style={{ flexGrow: 1 }} />
                {showButton && (
                  <PillButton
                    label={planButtonLabel(p, currentPrice)} size="md"
                    variant={upgrade ? 'tint' : 'outline'}
                    disabled={!p.allowed}
                    disabledReason={p.reason || (!billing ? 'Plans can be bought once billing has loaded.' : 'This plan can’t be bought right now.')}
                    onPress={() => { if (p.totalInr != null) onChoose({ kind: 'plan', plan: p as B2BPlanOption }) }}
                    style={{ marginTop: Space.sm }}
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
          <Notice tone="info" text={
            `Available while your monthly plan is active, once your plan credits are at ${topups.thresholdPct}% or less (${topups.thresholdCredits.toLocaleString('en-IN')} credits) and your last top-up is used up. Up to ${topups.maxPerCycle} a billing month: you’ve bought ${topups.boughtThisCycle}.`} />
        )}
        {packs.length > 0 ? (
          <>
            <View style={[s.plans, stackPlans && s.plansStacked]}>
              {packs.map((k) => (
                <View key={k.id} style={[s.planCard, stackPlans ? s.packStacked : s.planCardRow, k.onPlan === false && s.packOff]}>
                  {/* In a row: the icon and Buy on top, the words below. Stacked: all on one line. */}
                  {stackPlans
                    ? <IconDisc icon="coins" color={Colors.caramel} size={44} />
                    : <View style={s.packHead}><IconDisc icon="coins" color={Colors.caramel} size={40} />{buy(k)}</View>}
                  <View style={[{ gap: 2 }, stackPlans && { flex: 1, minWidth: 0 }]}>
                    <Text style={s.packName}>{k.credits.toLocaleString('en-IN')} credits</Text>
                    <Text style={s.muted}>{inr(k.priceInr)} + 18% GST</Text>
                    {/* A pack the plan doesn't offer says which plans do. */}
                    {k.onPlan === false && !!k.reason && <Text style={s.reason}>{k.reason}</Text>}
                  </View>
                  {stackPlans && buy(k)}
                </View>
              ))}
            </View>
            {!!topupReason && <Text style={s.reason}>{topupReason}</Text>}
          </>
        ) : (
          <Card variant="sunken">
            <Text style={s.body}>Top-up packs appear here once billing loads.</Text>
            {!!onRequestCredits && (
              <PillButton label="Request more credits" icon="mail" size="md" onPress={onRequestCredits} style={{ alignSelf: 'flex-start' }} />
            )}
          </Card>
        )}
      </View>
    </>
  )
}

// ─── Automatic renewal ───────────────────────────────────────────────────────
// The policy: plans renew automatically each month until cancelled. The store
// authorises a Cashfree mandate once (capped at the plan's price + GST); the
// daily job charges it on the day each cycle ends (backend/lib/autopay.mjs).
// What may be done comes from the server (canTurnOn / reason).

export function AutoRenew({ autopay: a, terms, planName, onReturned }: {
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
              variant={a.state === 'off' ? 'primary' : 'outline'}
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

export function ControlRow({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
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

// ─── Confirm + Terms + pay ───────────────────────────────────────────────────

export function ConfirmPurchase({ purchase, billing, setupProblem, credits, resumed, onBilling, onClose, onDone }: {
  purchase: Purchase
  billing: B2BBilling | null
  /** Why payment can't start yet (Cashfree / Terms not set up), or null. */
  setupProblem: string | null
  credits: { planCredits: number; topupCredits: number }
  /** Back from step 1 (the mandate): the Terms were accepted there. */
  resumed?: boolean
  onBilling: (b: B2BBilling) => void
  onClose: () => void
  /** The payment went through or is being confirmed; `order` says which one. */
  onDone: (notice: BillingNotice, order: { orderId: string; status: B2BPaymentStatus['status'] }) => void
}) {
  useTheme()
  const [agreed, setAgreed] = useState(!!resumed)
  const [busy, setBusy] = useState<null | 'mandate' | 'paying' | 'confirming'>(null)
  const [mandateReady, setMandateReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const terms = billing?.terms ?? null
  const { planCredits, topupCredits } = credits
  const canPay = !setupProblem && !!terms
  const isPlan = purchase.kind === 'plan'
  const title = isPlan ? `${purchase.plan.name} plan` : `${purchase.pack.credits.toLocaleString('en-IN')} top-up credits`
  const item = isPlan ? purchase.plan : purchase.pack
  const gstPct = billing ? Math.round(billing.gstRate * 100) : null
  const nextRenewal = new Date(Date.now() + 30 * 86_400_000).toISOString() // display only; the server sets it

  // Plans renew automatically: without a mandate covering this plan, step 1
  // sets one up (the server refuses the plan payment otherwise).
  const ap = billing?.autopay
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
            : 'It doesn’t renew by itself: when it ends, choose a plan again to continue.',
        ...(ap?.required && !covered && purchase.plan.totalInr > 15_000
          ? ['Plans above ₹15,000 renew through a bank mandate (eNACH): you approve it once with net banking or a debit card. It can take a few days for the bank to confirm; you can pay for this month meanwhile.']
          : []),
        ...(ap?.required && !covered && ap.authorised ? ['This replaces your current automatic renewal mandate.'] : []),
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
      })
      try {
        await openB2BCheckout(order)
      } catch {
        // Closed or failed checkout — the server check below is the authority.
      }
      setBusy('confirming')
      const st = await confirmB2BPayment(order.orderId)
      onDone(noticeFor(st), { orderId: order.orderId, status: st.status })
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

        {needsMandate ? (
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
        <Text style={s.secure}>Paid securely through Cashfree.</Text>
      </ScrollView>
    </Sheet>
  )
}

const s = themed(() => StyleSheet.create({
  block: { gap: Space.base },

  plans: { flexDirection: 'row', gap: Space.md },
  plansPaired: { flexWrap: 'wrap' },
  plansStacked: { flexDirection: 'column' },
  // Row: equal shares. Stacked: natural height (basis 0 in a column collapses the cards).
  planCardRow:   { flexBasis: 0, flexGrow: 1 },
  planCardPair:  { flexBasis: '45%', flexGrow: 1 },
  planCardStack: { alignSelf: 'stretch' },
  planCard: {
    minWidth: 0, backgroundColor: Colors.bgCard, borderRadius: Radius.xl,
    borderWidth: 1, borderColor: Colors.border, padding: Space.lg, gap: Space.xs,
  },
  planCurrent: { borderColor: Colors.secondary, borderWidth: 1.5, backgroundColor: Colors.bgSubtle, overflow: 'hidden' },
  priceLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: Space.sm },
  packHead: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: Space.sm, marginBottom: Space.sm },
  packStacked: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: Space.md, padding: Space.base },
  packName: { ...Typography.h3, fontSize: 20, lineHeight: 26 },
  buy: { minWidth: 72 },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.sm, minHeight: 26 },
  planName: { ...Typography.h3 },
  planPrice: { ...Typography.numeral, fontSize: 36, lineHeight: 44 },
  planCredits: {
    flexDirection: 'row', alignItems: 'center', gap: Space.sm, marginTop: Space.sm, paddingVertical: Space.md,
    borderTopWidth: 1, borderBottomWidth: 1, borderColor: Colors.borderSubtle,
  },
  planCreditsCurrent: { borderColor: Colors.border },
  reason: { ...Typography.caption, marginTop: Space.xs },
  reasonStrong: { ...Typography.bodySmall, color: Colors.error },
  packOff: { opacity: 0.7 },

  body: { ...Typography.body },
  bodySmall: { ...Typography.bodySmall },
  bodyStrong: { ...Typography.body, ...Weight.semibold },
  muted: { ...Typography.bodySmall, color: Colors.textMuted },
  link: { ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline' },
  listBorder: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle },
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
