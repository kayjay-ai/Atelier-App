import { useCallback, useEffect, useRef, useState } from 'react'
import { useGlobalSearchParams, useRouter } from 'expo-router'
import { fetchB2BBilling, type B2BBilling, type B2BPaymentStatus } from '../../lib/api'
import { confirmB2BPayment } from '../../lib/b2bCheckout'
import { kindOfOrder } from '../../lib/payReturn'
import { Loading, Notice } from '../../lib/ui'
import type { Outcome } from '../../app/checkout'
import {
  AutoRenew, ConfirmPurchase, PlanChooser, autopayNotice, noticeFor, setupProblemOf, type BillingNotice, type Purchase,
} from './PlanBilling'

// A store paying on the website from the Android app (app/checkout.tsx): the
// plans, top-ups and automatic renewal of Plan & Credits, without the rest of
// that screen. Prices and what may be bought come from the server.

export function StoreCheckout({ suspended, onOutcome }: { suspended: boolean; onOutcome: (o: Outcome) => void }) {
  const router = useRouter()
  const params = useGlobalSearchParams<{ order_id?: string; autopay?: string; buy?: string }>()
  const [billing, setBilling] = useState<B2BBilling | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<BillingNotice | null>(null)
  const [purchase, setPurchase] = useState<Purchase | null>(null)
  // Back from authorising the mandate for a plan: its payment step, Terms already accepted.
  const [resumed, setResumed] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const load = useCallback(async (): Promise<B2BBilling | null> => {
    try {
      const b = await fetchB2BBilling()
      setBilling(b); setError(null)
      return b
    } catch (e: any) {
      setError(e?.message ?? 'Could not load billing.')
      return null
    }
  }, [])

  const finish = useCallback((n: BillingNotice, order: { orderId: string; status: B2BPaymentStatus['status'] }) => {
    setPurchase(null); setResumed(false)
    if (order.status === 'paid' || order.status === 'review') {
      onOutcome({ state: order.status, kind: 'store', orderId: order.orderId, text: n.text })
      return
    }
    // Not paid (yet): usually the payment window was closed. Stay here, so they can try again.
    setNotice(order.status === 'failed' ? n
      : { tone: 'info', text: 'We haven’t received your payment. If you did pay, it’s added automatically once your bank confirms it.' })
    load()
  }, [load, onOutcome])

  // Once: load, and finish what Cashfree came back from (?order_id=, or ?autopay= and ?buy=).
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    const orderId = typeof params.order_id === 'string' && kindOfOrder(params.order_id) === 'store' ? params.order_id : null
    const mandate = typeof params.autopay === 'string'
    const buy = typeof params.buy === 'string' ? params.buy : null
    if (orderId || mandate) router.setParams({ order_id: undefined, autopay: undefined, buy: undefined })
    if (orderId) {
      setConfirming(true)
      confirmB2BPayment(orderId)
        .then((st) => finish(noticeFor(st), { orderId, status: st.status }))
        .catch(() => onOutcome({ state: 'pending', kind: 'store', orderId }))
        .finally(() => setConfirming(false))
      return
    }
    load().then((b) => {
      if (!b || !mandate) return
      const plan = buy ? b.plans.find((p) => p.id === buy && p.allowed) : null
      if (plan && b.autopay?.authorised && (b.autopay.maxAmountInr ?? 0) >= plan.totalInr) {
        // Step 2 of buying the plan: pay for the first month.
        setNotice({ tone: 'ok', text: 'Automatic renewal is set up. Now pay for your first month.' })
        setResumed(true)
        setPurchase({ kind: 'plan', plan })
      } else setNotice(autopayNotice(b.autopay ?? null))
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  if (confirming) return <Loading label="Confirming your payment…" />
  if (!billing) {
    return error
      ? <Notice tone="error" text={error} actionLabel="Try again" onAction={() => { setError(null); load() }} />
      : <Loading label="Loading your plan…" />
  }

  const { renewalAt, trialEndsAt } = billing.store
  const ends = renewalAt ?? trialEndsAt
  const planLapsed = suspended || (!!ends && Date.parse(ends) < Date.now())
  return (
    <>
      {notice && (
        <Notice tone={notice.tone === 'ok' ? 'success' : notice.tone === 'error' ? 'error' : 'info'} text={notice.text} onClose={() => setNotice(null)} />
      )}
      <PlanChooser plans={billing.plans} billing={billing} planLapsed={planLapsed} onChoose={setPurchase} />
      {/* Only to turn it on: cancelling is in the app's Plan & Credits. */}
      {!!billing.autopay?.canTurnOn && !billing.playPlan && (
        <AutoRenew autopay={billing.autopay} terms={billing.terms} planName={billing.store.planName} onReturned={load} />
      )}
      {purchase && (
        <ConfirmPurchase
          purchase={purchase}
          billing={billing}
          setupProblem={setupProblemOf(billing, error)}
          credits={{ planCredits: billing.store.planCredits, topupCredits: billing.store.topupCredits }}
          resumed={resumed}
          onBilling={setBilling}
          onClose={() => { setPurchase(null); setResumed(false) }}
          onDone={finish}
        />
      )}
    </>
  )
}
