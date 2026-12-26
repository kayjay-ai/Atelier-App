import { useState, useEffect, useCallback, type ReactNode } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { ON_ANDROID, say } from '../../lib/wording'
import { useFocusEffect, useGlobalSearchParams, useRouter } from 'expo-router'
import { auth } from '../../lib/auth'
import { useMembershipStore, isPremium, creditsLeft } from '../../lib/store'
import { PurchaseOptions, claimConfirmation, confirmPurchase, reportPurchase, usePricingOptions } from '../../lib/purchaseOptions'
import { showAlert } from '../../lib/notify'
import { apiCall, setMembershipControl } from '../../lib/api'
import type { MembershipAction } from '../../lib/types'
import { FREE_CREDITS, inr } from '../../lib/pricing'
import { Colors, Typography, Space, Weight, themed, useTheme } from '../../lib/theme'
import { Card, EmptyState, Notice, Page, PageHeader, PillButton, SectionHeader, confirmDialog } from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { MistCard } from '../../components/CardArt'

// Premium tab (spec §3.5): credits left (free starter credits shown as such),
// the 3 plans side by side, current plan, and purchase history. Plans are
// one-time credit packs — nothing renews. "Cancel" turns buying off (credits
// already bought stay); "Pause" turns AI features off, and credits left expire
// if the account is still paused when the month ends (member-plan-controls.sql).
// Bought credits expire 90 days after purchase (member-credit-expiry.sql); the
// server says which expire next (membership.expiring).

/** 1 Jan 2027 style, for the month-end expiry. */
const fmtDay = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }) : 'the end of the month'

interface Purchase { id: string; type: string; amount_inr: number; credits_granted: number; paid_at: string | null; created_at: string }

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

export default function PremiumScreen() {
  useTheme()
  const router = useRouter()
  const { membership, refresh, setMembership } = useMembershipStore()
  const balance = creditsLeft(membership) ?? '—' // '—' until loaded
  const options = usePricingOptions()
  const [userId, setUserId] = useState<string | null>(null)
  const [checked, setChecked] = useState(false)
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null)

  useEffect(() => {
    auth.getSession().then(({ data }) => { setUserId(data.session?.user?.id ?? null); setChecked(true) })
    const { data: { subscription } } = auth.onAuthStateChange((_e, s) => setUserId(s?.user?.id ?? null))
    return () => subscription.unsubscribe()
  }, [])

  const load = useCallback(async () => {
    if (!userId) return
    refresh()
    const { purchases: rows } = await apiCall<{ purchases: Purchase[] }>('GET', '/api/me/purchases').catch(() => ({ purchases: [] as Purchase[] }))
    setPurchases(rows ?? [])
  }, [userId]) // eslint-disable-line react-hooks/exhaustive-deps

  useFocusEffect(useCallback(() => { load() }, [load]))

  // Checkout can come back here with ?order_id=: on the web when the payment page
  // took over the whole tab (e.g. inside another app's browser), and in the app
  // from the in-app browser's return link (Android: the website's checkout page,
  // app/checkout.tsx). Confirm it once, with the server.
  const params = useGlobalSearchParams<{ order_id?: string }>()
  useEffect(() => {
    const orderId = typeof params.order_id === 'string' ? params.order_id : null
    if (!orderId || !userId) return
    router.setParams({ order_id: undefined })
    if (!/^atelier_[A-Za-z0-9_]{1,80}$/.test(orderId) || !claimConfirmation(orderId)) return
    confirmPurchase(orderId)
      .then((st) => reportPurchase(st))
      .catch(() => showAlert(say('Couldn’t check your plan', 'Couldn’t check your payment'), say('If money was taken, your credits are added automatically once it’s confirmed.', 'If money was taken, your credits are added automatically once the payment is confirmed.')))
      .finally(() => load())
  }, [params.order_id, userId, router, load])

  const control = useCallback(async (action: MembershipAction, done: string) => {
    setBusy(true); setNotice(null)
    try {
      const { expired, ...m } = await setMembershipControl(action)
      setMembership(m)
      setNotice(expired
        ? { tone: 'warning', text: `Your account is active again. ${expired} unused credit${expired === 1 ? '' : 's'} expired because the month ended while it was paused.` }
        : { tone: 'success', text: done })
    } catch (e: any) {
      setNotice({ tone: 'error', text: e?.message ?? 'Couldn’t change your account. Try again.' })
    } finally {
      setBusy(false)
    }
  }, [setMembership])

  if (checked && !userId) {
    return (
      <Page width="reading" footer={<LegalFooter links={false} />}>
        <EmptyState icon="premium" title="Atelier Premium" body={`Sign in to get your ${FREE_CREDITS} free try-ons${say('', ' and buy more')}.`}
          action={{ label: 'Sign in', onPress: () => router.push('/auth') }} />
      </Page>
    )
  }

  const premium = isPremium(membership)
  const onFreeCredits = !premium && !membership?.plan
  const planName = (type: string) => options.find((o) => o.type === type)?.label ?? type
  const last = purchases[0]
  const paused = !!membership?.paused
  const cancelled = !!membership?.cancelledAt
  // Older servers don't send these fields: hide the controls rather than offer ones that fail.
  const hasControls = !!membership && 'paused' in membership

  return (
    <Page width="app" footer={<LegalFooter links={false} />}>
      <PageHeader title="Your credits" subtitle={say('Credits for try-ons. Plans are one-time: nothing renews automatically.', 'Credits for try-ons. Plans are one-time packs: nothing renews automatically.')} />

      {!!notice && <Notice tone={notice.tone} text={notice.text} onClose={() => setNotice(null)} />}
      {paused && (
        <Notice tone="warning" title="Your account is paused"
          text={`Try-ons, size advice and style tips are off. If you’re still paused at the end of the month (${fmtDay(membership?.creditsExpireAt)}), your remaining credits expire. Resume before then to keep them.`}
          actionLabel={busy ? undefined : 'Resume now'} onAction={() => control('resume', 'Your account is active again.')} />
      )}

      <MistCard style={s.balance}>
        <View style={{ flexGrow: 1, flexBasis: 180, gap: Space.xs }}>
          <Text style={s.balanceLabel}>CREDITS LEFT</Text>
          <Text style={s.balanceBig}>{premium ? '∞' : balance}</Text>
        </View>
        <View style={{ flexGrow: 3, flexShrink: 1, flexBasis: 260, minWidth: 0, gap: Space.xs }}>
          <Text style={s.balanceLine}>
            {premium
              ? 'Premium: unlimited try-ons and clean downloads.'
              : onFreeCredits
                ? typeof balance === 'number' && balance > FREE_CREDITS
                  ? `${balance} credits left. Each try-on uses one credit.` // e.g. credits given by the Atelier team
                  : `Free starter credits — ${balance} of ${FREE_CREDITS} left.`
                : paused
                  ? `Paused: these credits expire on ${fmtDay(membership?.creditsExpireAt)} unless you resume.`
                  : say('Each try-on uses one credit. Plan credits expire 90 days after they’re added.', 'Each try-on uses one credit. Credits you buy expire 90 days after you buy them.')}
          </Text>
          {!premium && !onFreeCredits && !!membership?.expiring && (
            <Text style={s.balanceHint}>
              {membership.expiring.credits} credit{membership.expiring.credits === 1 ? '' : 's'} expire{membership.expiring.credits === 1 ? 's' : ''} on {fmtDay(membership.expiring.at)}.
            </Text>
          )}
          {onFreeCredits && <Text style={s.balanceHint}>Every new account starts with {FREE_CREDITS} free try-ons. Size advice and style tips are always free.</Text>}
        </View>
      </MistCard>

      {!premium && (
        <View style={{ gap: Space.base }}>
          <SectionHeader title={say('Plans', 'Get more credits')} />
          {cancelled ? (
            <Card>
              <Text style={s.subtle}>{say('You cancelled plans, so they’re hidden. Choose “Keep plans” below to see them again.', 'You cancelled buying credits, so plans are hidden. Choose “Keep buying” below to see them again.')}</Text>
            </Card>
          ) : (
            <PurchaseOptions onPurchased={() => load()} />
          )}
        </View>
      )}

      <View style={{ gap: Space.base }}>
        <SectionHeader title="Your plan" />
        <Card>
          {premium ? (
            <Text style={s.body}>Atelier Premium — unlimited try-ons and clean downloads.</Text>
          ) : last ? (
            <View style={{ gap: Space.xs }}>
              <Text style={s.bodyStrong}>{planName(last.type)} · {last.credits_granted} credits</Text>
              <Text style={s.subtle}>{say('Started', 'Bought')} {fmtDate(last.paid_at ?? last.created_at)}. {say('Choose a plan again', 'Buy again')} whenever you need more.</Text>
            </View>
          ) : (
            <Text style={s.subtle}>You’re on free starter credits. Choose a plan above when you need more.</Text>
          )}
        </Card>
      </View>

      {hasControls && (
        <ManageAccount paused={paused} cancelled={cancelled} premium={premium} busy={busy}
          expiresOn={fmtDay(membership?.creditsExpireAt)} onAction={control} />
      )}

      {purchases.length > 0 && (
        <View style={{ gap: Space.base }}>
          <SectionHeader title={say('Plan history', 'Purchase history')} />
          <Card padded={false}>
            {purchases.map((p, i) => (
              <View key={p.id} style={[s.historyRow, i > 0 && s.historyBorder]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={s.bodyStrong}>{planName(p.type)}</Text>
                  <Text style={s.subtle}>{fmtDate(p.paid_at ?? p.created_at)} · +{p.credits_granted} credits</Text>
                </View>
                {!ON_ANDROID && <Text style={s.amount}>{inr(Number(p.amount_inr))}</Text>}
              </View>
            ))}
          </Card>
        </View>
      )}
    </Page>
  )
}

// ─── Cancel and pause ────────────────────────────────────────────────────────
// The "Credits, cancellation and pausing" section of the privacy policy, as it
// applies to one-time packs: nothing is billed again, so cancelling stops buying.

function ControlRow({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  useTheme()
  return (
    <View style={s.controlRow}>
      <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
        <Text style={s.bodyStrong}>{title}</Text>
        <Text style={s.subtle}>{text}</Text>
      </View>
      {!!children && <View style={s.controlButtons}>{children}</View>}
    </View>
  )
}

function ManageAccount({ paused, cancelled, premium, busy, expiresOn, onAction }: {
  paused: boolean; cancelled: boolean; premium: boolean; busy: boolean; expiresOn: string
  onAction: (action: MembershipAction, done: string) => void
}) {
  useTheme()
  async function cancel() {
    const ok = await confirmDialog({
      title: say('Cancel plans?', 'Stop buying credits?'),
      body: say('Plans won’t be offered until you undo this. Nothing renews automatically either way. The credits you already have stay yours to use.', 'Plans won’t be offered and you can’t buy credits until you undo this. Nothing is charged automatically either way. The credits you already have stay yours to use.'),
      confirmLabel: say('Cancel plans', 'Stop buying'), cancelLabel: say('Keep plans', 'Keep buying'), danger: true,
    })
    if (ok) onAction('cancel', say('Plans are cancelled. Your credits stay on your account.', 'Buying credits is off. Your credits stay on your account.'))
  }

  async function pause() {
    const ok = await confirmDialog({
      title: 'Pause your account?',
      body: `Try-ons, size advice and style tips turn off until you resume. If you’re still paused when the month ends (${expiresOn}), any credits left expire.`,
      confirmLabel: 'Pause account', caution: true,
    })
    if (ok) onAction('pause', 'Your account is paused. Resume here whenever you’re ready.')
  }

  return (
    <View style={{ gap: Space.base }}>
      <SectionHeader title="Cancel or pause" />
      <Card padded={false}>
        {!premium && (cancelled ? (
          <ControlRow title={say('Plans cancelled', 'Buying cancelled')} text={say('You can’t choose a plan until you undo this. The credits you have stay usable.', 'You can’t buy credits until you undo this. The credits you have stay usable.')}>
            <PillButton label={say('Keep plans', 'Keep buying')} size="sm" variant="outline" disabled={busy} onPress={() => onAction('undo_cancel', say('You can choose a plan again.', 'You can buy credits again.'))} />
          </ControlRow>
        ) : (
          <ControlRow title="Cancel" text={say('Stop being offered plans. Nothing renews; the credits you have stay usable.', 'Stop buying credits. Nothing renews, so nothing more is charged; the credits you have stay usable.')}>
            <PillButton label="Cancel" size="sm" variant="danger" disabled={busy} onPress={cancel} />
          </ControlRow>
        ))}

        {!premium && <View style={s.historyBorder} />}
        {paused ? (
          <ControlRow title="Account paused" text={`AI features are off. Resume before ${expiresOn} to keep your credits.`}>
            <PillButton label="Resume" size="sm" disabled={busy} onPress={() => onAction('resume', 'Your account is active again.')} />
          </ControlRow>
        ) : (
          <ControlRow title="Pause" text="Turn Atelier’s AI features off for a while. Credits left expire if you’re still paused at the end of the month.">
            <PillButton label="Pause" size="sm" variant="caution" disabled={busy} onPress={pause} />
          </ControlRow>
        )}
      </Card>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  balance: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.base },
  balanceLabel: { ...Typography.label, fontSize: 15, lineHeight: 20, letterSpacing: 1.4 },
  balanceBig:   { ...Typography.numeral, fontSize: 64, lineHeight: 70 },
  balanceLine:  { ...Typography.body, ...Weight.semibold },
  balanceHint:  { ...Typography.bodySmall, color: Colors.textMuted },

  subtle:     { ...Typography.bodySmall, color: Colors.textMuted },
  body:       { ...Typography.body },
  bodyStrong: { ...Typography.body, ...Weight.semibold },
  amount:     { ...Typography.body, ...Weight.semibold },
  historyRow:    { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
  historyBorder: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle },
  controlRow:     { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.md, paddingVertical: Space.base, paddingHorizontal: Space.lg },
  controlButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
}))
