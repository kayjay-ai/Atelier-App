import { useEffect, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, AppState, useWindowDimensions } from 'react-native'
import { say } from '../../lib/wording'
import { composeEmail } from '../../lib/emailChooser'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Redirect, router, usePathname } from 'expo-router'
import { Tabs } from 'expo-router/js-tabs'
import { useAccountStore, usableCredits } from '../../lib/account'
import { dismissStoreNotice } from '../../lib/api'
import { SUPPORT_EMAIL, useClosedBanners, useStoreUnread } from '../../lib/b2b'
import { beatNow, signOutStore, startHeartbeat, stopHeartbeat, useHeartbeat } from '../../lib/heartbeat'
import { Colors, Typography, Space, Layout, Weight, themed, useTheme, currentScheme } from '../../lib/theme'
import {
  AppTabBar, CreditPill, Icon, confirmDialog, Loading, PillButton, TextLink, Title, tabScreenOptions, useDesktopLayout, type IconName, type TabItem, hoverProps, HomeLink } from '../../lib/ui'
import { BrandLockup } from '../../components/BrandLockup'
import PlanScreen from './plan'

// ─── B2B in-store app shell (/store) ──────────────────────────────────────────
// Only company logins reach this layout; anyone else is sent back to sign-in.
// Phones and every iPad: the store's name and credits on top, the tabs in the
// bottom bar. A computer's browser (useDesktopLayout): the tabs move into the
// top bar.

const TABS: TabItem[] = [
  { name: 'index',     title: 'Try On',          icon: 'tryOn' },
  { name: 'customers', title: 'Customers',       icon: 'profile' },
  { name: 'plan',      title: 'Plan & Credits',  short: 'Plan',    icon: 'premium' },
  { name: 'notifications', title: 'Notifications', icon: 'bell' },
  { name: 'company',   title: 'Company Profile', short: 'Company', icon: 'company' },
]

// Pages outside the tabs light up the tab they belong to.
const TAB_ALIASES: Record<string, string> = { 'customer/[id]': 'customers', 'new-customer': 'customers' }

/** The logo, store name, five tabs and credits only fit the top bar with icons from this width. */
const COMPACT_BELOW = 1240

/** The logo, then the store's own name. */
function StoreName({ bar = false }: { bar?: boolean }) {
  useTheme()
  const { width } = useWindowDimensions()
  const account = useAccountStore((s) => s.account)
  if (account?.type !== 'b2b_company') return null
  const { companyName, storeName } = account.client
  const longName = !bar && (storeName || companyName).length > 8
  return (
    <View style={{ flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: bar ? Space.md : Space.sm }}>
      <BrandLockup size="bar" />
      <View style={h.rule} />
      <View style={[{ flexShrink: 1, minWidth: 0 }, bar && { maxWidth: width < COMPACT_BELOW ? 125 : 170 }]}>
        <Text style={h.sub} numberOfLines={1}>STORE</Text>
        {/* A long name takes two smaller lines on a phone, so it isn't cut after a few letters. */}
        <Text style={[h.name, longName && h.nameLong]} numberOfLines={longName ? 2 : 1}>{storeName || companyName}</Text>
      </View>
    </View>
  )
}

/** Whether the store's credits are running low: the same rule as the banner
 *  (a share of the plan's monthly allowance; never during a free trial). */
function useLowCredits() {
  const account = useAccountStore((s) => s.account)
  const session = useAccountStore((s) => s.session)
  const b2b = account?.type === 'b2b_company' ? account : null
  if (!b2b || !session) return false
  const onTrial = b2b.client.status === 'trial' && !b2b.client.renewalAt
  const included = onTrial ? 0 : b2b.plan?.creditsIncluded ?? 0
  const lowPct = session.settings.lowCreditPct ?? 20
  return included > 0 && (usableCredits(b2b.client) / included) * 100 <= lowPct
}

// One try-on uses one credit, so staff see try-ons left; the credits show on hover.
function StoreCredits({ desktop = false }: { desktop?: boolean }) {
  useTheme()
  const account = useAccountStore((s) => s.account)
  const low = useLowCredits()
  if (account?.type !== 'b2b_company') return null
  const credits = usableCredits(account.client)
  const n = credits.toLocaleString('en-IN')
  return (
    <CreditPill
      empty={credits <= 0}
      low={low}
      onPress={() => router.navigate('/store/plan')}
      icon={desktop ? undefined : 'credits'}
      count={n} label={`try-on${credits === 1 ? '' : 's'} left`}
      tip={`${n} credit${credits === 1 ? '' : 's'} · 1 credit per try-on`}
      accessibilityLabel={`${n} try-ons left (${n} credits, one per try-on). Open Plan and Credits.`}
    />
  )
}

function StoreHeader() {
  useTheme()
  const { width } = useWindowDimensions()
  return (
    <SafeAreaView edges={['top']} style={h.safe}>
      <View style={[h.row, { gap: Space.sm, paddingHorizontal: Layout.gutter(width) }]}>
        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' }}><HomeLink home="/store" label="Store home"><StoreName /></HomeLink></View>
        <StoreCredits />
      </View>
    </SafeAreaView>
  )
}

const DAY_MS = 24 * 60 * 60 * 1000
const fmtDay = (ms: number) => new Date(ms).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

// One banner under the header (Admin spec §5.9, §8): an admin's own message
// first, otherwise one warning about the plan or credits, most urgent first.
// Every banner closes with its X. A closed warning stays closed on this device
// until it changes: credits stop being low / come back, or the plan or trial
// date moves. The admin's low / used-up credit notices aren't shown separately:
// they mean the same as the app's own credit warning, so that one shows (with
// the live balance) and closing it also dismisses the notice.
function StoreBanner({ lapsed }: { lapsed: boolean }) {
  useTheme()
  const account = useAccountStore((s) => s.account)
  const session = useAccountStore((s) => s.session)
  const dismissNotice = useAccountStore((s) => s.dismissNotice)
  const b2b = account?.type === 'b2b_company' ? account : null
  const storeId = b2b?.client.id ?? ''
  const lowPct = session?.settings.lowCreditPct ?? 20
  // A trial's credits aren't the plan's monthly allowance: no "% left" until a paid cycle starts.
  const onTrial = b2b?.client.status === 'trial' && !b2b.client.renewalAt
  const included = onTrial ? 0 : b2b?.plan?.creditsIncluded ?? 0
  const credits = b2b ? usableCredits(b2b.client) : 0
  const low = included > 0 && (credits / included) * 100 <= lowPct

  const closed = useClosedBanners((s) => s.closed[storeId])
  const closeBanner = useClosedBanners((s) => s.close)
  const reopenBanner = useClosedBanners((s) => s.reopen)
  const loaded = !!b2b && !!session // lowPct comes with the session; don't judge "low" before it
  useEffect(() => {
    if (!loaded) return
    if (closed?.low && included > 0 && !low) reopenBanner(storeId, 'low')
    if (closed?.out && credits > 0) reopenBanner(storeId, 'out')
  }, [loaded, low, included, credits, storeId, closed?.low, closed?.out, reopenBanner])

  const notActivated = useHeartbeat((s) => s.storeStatus) === 'pending'
  if (!b2b) return null
  const { client } = b2b
  const notice = session?.notice
  const creditNotice = notice?.template === 'low_credits' || notice?.template === 'out_of_credits'

  if (notice && !creditNotice && (notice.body || notice.subject)) {
    return <BannerBar tone="warn" text={notice.body || notice.subject || ''} onClose={() => { dismissNotice(); dismissStoreNotice(notice.id) }} />
  }

  // No grace period (b2b-autopay.sql): try-ons on plan credits stop when the cycle ends.
  const graceDays = session?.settings.graceDays ?? 0
  const now = Date.now()
  const renewal = client.renewalAt ? Date.parse(client.renewalAt) : null
  const trialEnd = client.trialEndsAt ? Date.parse(client.trialEndsAt) : null
  const pctLeft = included > 0 ? Math.round((credits / included) * 100) : 0

  const reserved = client.reservedCredits ?? 0
  const cancelled = !!client.planCancelledAt && !!renewal

  let warning: { key: string; tone: 'warn' | 'error'; text: string } | null = null
  if (notActivated) {
    // No plan bought yet (heartbeat 'pending'): buying one activates the store.
    warning = { key: 'not_activated', tone: 'warn',
      text: 'Your store isn’t active yet — choose a plan in Plan & Credits to activate it and start try-ons.' }
  } else if (client.paused) {
    // Paused by the store or its owner (Plan & Credits → Pause): plan credits only.
    warning = { key: 'paused', tone: 'warn',
      text: 'Your plan credits are paused — try-ons can only use top-up credits. Resume them in Plan & Credits.' }
  } else if (lapsed) {
    warning = { key: `lapsed:${client.renewalAt ?? client.trialEndsAt ?? ''}`, tone: 'error',
      text: 'Your plan or free trial has ended — try-ons are paused. Renew in Plan & Credits to continue.' }
  } else if (client.status === 'trial' && trialEnd && trialEnd < now) {
    warning = { key: `trial:${client.trialEndsAt}`, tone: 'error', text: 'Your free trial has ended — choose a plan in Plan & Credits.' }
  } else if (cancelled && renewal! < now) {
    warning = { key: `cancel_ended:${client.renewalAt}`, tone: 'error',
      text: 'Your cancelled plan has ended — choose a plan in Plan & Credits to start try-ons again.' }
  } else if (renewal && renewal < now) {
    const pauseAt = renewal + graceDays * DAY_MS
    warning = { key: `renewal:${client.renewalAt}`, tone: 'error', text: pauseAt > now
      ? `Your plan renewal is overdue — try-ons pause on ${fmtDay(pauseAt)} unless you renew in Plan & Credits.`
      : 'Your plan has ended — its credits have expired; top-up credits are kept. Renew in Plan & Credits.' }
  } else if (credits <= 0 && !client.renewalAt && !client.trialEndsAt) {
    // A store that has never had a plan or trial (just accepted its invite).
    warning = { key: 'noplan', tone: 'warn', text: 'Welcome to Atelier — choose a plan in Plan & Credits to start try-ons.' }
  } else if (credits <= 0) {
    warning = { key: 'out', tone: 'error', text: 'Credits used up — new try-ons are paused. Choose a plan or top-up in Plan & Credits.' }
  } else if (reserved > 0 && credits - reserved <= 0) {
    warning = { key: `reserved:${client.renewalAt}`, tone: 'warn',
      text: say('All your remaining credits are reserved for the end of your plan’s cycle. Release some in Plan & Credits to keep using try-ons.', 'All your remaining credits are reserved for the end of your billing cycle. Release some in Plan & Credits to keep using try-ons.') }
  } else if (low) {
    warning = { key: 'low', tone: 'warn',
      text: `${pctLeft}% of your plan credits are left (${credits.toLocaleString('en-IN')}). Choose a plan or top-up in Plan & Credits.` }
  } else if (cancelled) {
    warning = { key: `cancelled:${client.renewalAt}`, tone: 'warn',
      text: `Your plan is cancelled and ends on ${fmtDay(renewal!)}. Keep it in Plan & Credits if you change your mind.` }
  }
  if (!warning || closed?.[warning.key]) return null

  const key = warning.key
  return (
    <BannerBar tone={warning.tone} text={warning.text} onClose={() => {
      closeBanner(storeId, key)
      if (notice && creditNotice) { dismissNotice(); dismissStoreNotice(notice.id) }
    }} />
  )
}

function BannerBar({ tone, text, onClose }: { tone: 'warn' | 'error'; text: string; onClose: () => void }) {
  useTheme()
  const color = tone === 'error' ? Colors.error : Colors.warning
  return (
    <View style={[b.wrap, tone === 'error' ? b.error : b.warn]}>
      <View style={b.inner}>
        <Icon name="alert" size={18} color={color} />
        <TouchableOpacity style={{ flex: 1 }} onPress={() => router.navigate('/store/plan')} {...hoverProps('link')} accessibilityRole="button" accessibilityHint="Opens Plan and Credits">
          <Text style={[b.text, { color }]}>{text}</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Dismiss message" {...hoverProps('icon')}>
          <Icon name="close" size={18} color={Colors.textMuted} />
        </TouchableOpacity>
      </View>
    </View>
  )
}

function FullScreenMessage({ title, body, icon = 'lock', action }: {
  title: string
  body: string
  icon?: IconName
  action?: { label: string; onPress: () => void }
}) {
  useTheme()
  return (
    <SafeAreaView style={x.safe}>
      <View style={x.card}>
        <View style={x.icon}><Icon name={icon} size={26} color={Colors.primaryLight} /></View>
        <Title size="h2" tone="light" align="center">{title}</Title>
        <Text style={x.body}>{body}</Text>
        <View style={x.actions}>
          {action && <PillButton variant="light" label={action.label} onPress={action.onPress} size="md" />}
          {!!SUPPORT_EMAIL && (
            <PillButton variant={action ? 'ghost' : 'light'} label="Contact Atelier support" size="md"
              onPress={() => composeEmail({ to: SUPPORT_EMAIL, subject: `Atelier support — ${title}` })} style={action ? x.ghost : undefined} />
          )}
        </View>
        <TextLink label="Sign out of this device" tone="light" onPress={async () => {
          if (!(await confirmDialog({ title: 'Sign out of this device?', body: 'Staff on this device will need to sign in again.', confirmLabel: 'Sign out', caution: true }))) return
          await signOutStore(); router.replace('/auth')
        }} />
      </View>
    </SafeAreaView>
  )
}

export default function StoreLayout() {
  useTheme()
  const insets = useSafeAreaInsets()
  // A hook: before the early returns below, so it runs on every render.
  const desktop = useDesktopLayout()
  const account = useAccountStore((s) => s.account)
  const session = useAccountStore((s) => s.session)
  const userId = useAccountStore((s) => s.userId)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(userId ? 'ready' : 'loading')
  const [attempt, setAttempt] = useState(0)
  const pathname = usePathname()
  // A suspended store may still open Plan & Credits to pay and reactivate (the
  // server decides whether it may: only expiry-suspended stores can buy).
  const [lockedPlanOpen, setLockedPlanOpen] = useState(false)
  const onPlanRoute = pathname === '/store/plan' // e.g. web checkout returning with ?order_id=

  // Web reloads / deep links land here without going through sign-in.
  useEffect(() => {
    if (useAccountStore.getState().userId) { setStatus('ready'); return }
    setStatus('loading')
    useAccountStore.getState().load()
      .then(() => setStatus('ready'))
      .catch((e) => { console.error('[Atelier] store account load failed:', e); setStatus('error') })
  }, [attempt])

  // Heartbeat while a real store is signed in (the demo company has no device row).
  const storeStatus = useHeartbeat((s) => s.storeStatus)
  const heartbeatStore = account?.type === 'b2b_company' ? account.client.id : null
  useEffect(() => {
    if (!heartbeatStore) return
    startHeartbeat(heartbeatStore)
    return () => stopHeartbeat()
  }, [heartbeatStore])

  // The Notifications tab's unread badge: on open, every minute, and when the
  // app comes back to the foreground.
  const unread = useStoreUnread((s) => s.count)
  useEffect(() => {
    if (!heartbeatStore) return
    const refresh = () => useStoreUnread.getState().refresh()
    refresh()
    const t = setInterval(refresh, 60_000)
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') refresh() })
    return () => { clearInterval(t); sub.remove() }
  }, [heartbeatStore])

  // A payment just reactivated the store: re-check the heartbeat's status now
  // rather than staying locked until the next 30 s tick.
  const accountStatus = account?.type === 'b2b_company' ? account.client.status : null
  useEffect(() => {
    if (accountStatus === 'active' && storeStatus === 'suspended') beatNow()
    // The heartbeat saw the pause first: reload the account so the session says
    // whether it's a lapsed plan (app stays open) or an admin's hold (locked).
    else if (storeStatus === 'suspended' && accountStatus !== 'suspended') useAccountStore.getState().refresh(true)
  }, [accountStatus, storeStatus])

  // Not activated yet: the plan screen reloads the account after a payment, so
  // ask again then, and the store opens without waiting for the next 30 s beat.
  useEffect(() => {
    if (storeStatus === 'pending') beatNow()
  }, [account, session]) // eslint-disable-line react-hooks/exhaustive-deps

  if (status === 'loading') {
    return <Loading label="Opening your store…" />
  }
  if (status === 'error') {
    return (
      <FullScreenMessage
        title="Couldn’t load your store"
        icon="alert"
        body="Check this device’s internet connection, then try again."
        action={{ label: 'Try again', onPress: () => setAttempt((n) => n + 1) }}
      />
    )
  }
  if (account?.type !== 'b2b_company') return <Redirect href="/auth" />

  if (account.client.status === 'revoked') {
    return (
      <FullScreenMessage
        title="Your account is paused"
        body={`${account.client.companyName}'s Atelier access is paused. Contact support to restore it.`}
      />
    )
  }

  // Suspended (by the heartbeat or the account row). Paused because the plan or
  // trial ran out: the app stays open with a banner, so staff can see their
  // customers and renew in Plan & Credits (the server refuses try-ons until
  // then). An admin's hold locks the app; Plan & Credits shows the reason there.
  const suspended = account.client.status === 'suspended' || storeStatus === 'suspended'
  const lapsed = suspended && session?.suspendedByExpiry === true
  if (suspended && !lapsed && (lockedPlanOpen || onPlanRoute)) {
    return (
      <View style={{ flex: 1, backgroundColor: Colors.bg }}>
        <SafeAreaView edges={['top']} style={h.safe}>
          <View style={h.row}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={h.sub}>ATELIER  ·  STORE PAUSED</Text>
              <Title size="h2" numberOfLines={1}>{account.client.storeName || account.client.companyName}</Title>
            </View>
            <PillButton label="Close" variant="outline" size="sm" icon="close"
              onPress={() => { setLockedPlanOpen(false); if (onPlanRoute) router.replace('/store') }} />
          </View>
        </SafeAreaView>
        <PlanScreen />
      </View>
    )
  }
  if (suspended && !lapsed) {
    return (
      <FullScreenMessage
        title="Your account is paused"
        body={`Atelier access for ${account.client.storeName || account.client.companyName} is paused — usually because the plan or free trial has ended. Renew in Plan & Credits, or contact support.`}
        action={{ label: 'Open Plan & Credits', onPress: () => setLockedPlanOpen(true) }}
      />
    )
  }

  // The heartbeat (device_heartbeat) reports the store's status; anything else but 'active' locks the app.
  // 'pending' = the store row has no activated_at yet: no plan bought. The app opens,
  // with a banner; the server refuses try-ons and the other AI features until a plan
  // is paid for, which activates the store (apply_b2b_payment sets activated_at).
  const notActivated = storeStatus === 'pending'
  if (storeStatus && storeStatus !== 'active' && !notActivated && !lapsed) {
    return (
      <FullScreenMessage
        title="Your store is paused"
        body={`Atelier access for ${account.client.storeName || account.client.companyName} is paused (${storeStatus}). Contact support to restore it.`}
      />
    )
  }

  if (session?.device?.status === 'blocked') {
    return (
      <FullScreenMessage
        title="This device is blocked"
        body={`Your Atelier admin has blocked this device for ${account.client.companyName}. Contact them if this is a mistake.`}
      />
    )
  }


  return (
    <View style={{ flex: 1, backgroundColor: Colors.bg }}>
      {!desktop && <StoreHeader />}
      {!desktop && <StoreBanner lapsed={lapsed} />}
      <View style={{ flex: 1 }}>
        <Tabs
          screenOptions={tabScreenOptions(desktop)}
          tabBar={(props) => (
            <View>
              <AppTabBar {...props} items={TABS} aliases={TAB_ALIASES} desktop={desktop} insetBottom={insets.bottom}
                brand={<HomeLink home="/store" label="Store home"><StoreName bar /></HomeLink>} right={<StoreCredits desktop />} badges={{ notifications: unread }} compactBelow={COMPACT_BELOW} />
              {desktop && <StoreBanner lapsed={lapsed} />}
            </View>
          )}
        >
          {TABS.map((t) => <Tabs.Screen key={t.name} name={t.name} options={{ title: t.title }} />)}
          {/* Pushed screens — reachable, but not in the tab bar */}
          <Tabs.Screen name="new-customer"  options={{ href: null }} />
          <Tabs.Screen name="customer/[id]" options={{ href: null }} />
        </Tabs>
      </View>
    </View>
  )
}

const h = themed(() => StyleSheet.create({
  safe: { backgroundColor: Colors.bg, borderBottomWidth: 1, borderBottomColor: Colors.borderSubtle },
  row:  { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.md },
  sub:  { ...Typography.label, fontSize: 10, lineHeight: 13 },
  name: { ...Typography.h3, lineHeight: 21 },
  nameLong: { fontSize: 13, lineHeight: 15 },
  rule: { width: 1, height: 32, backgroundColor: Colors.border },
}))

const b = themed(() => StyleSheet.create({
  wrap:  { paddingVertical: Space.sm + 2, borderBottomWidth: 1 },
  inner: { flexDirection: 'row', alignItems: 'center', gap: Space.md, width: '100%', maxWidth: Layout.wide + 64, alignSelf: 'center', paddingHorizontal: Space.lg },
  warn:  { backgroundColor: Colors.warningBg, borderBottomColor: Colors.warningLine },
  error: { backgroundColor: Colors.errorBg, borderBottomColor: Colors.errorLine },
  text:  { ...Typography.bodySmall, ...Weight.semibold },
}))

const x = themed(() => StyleSheet.create({
  safe:   { flex: 1, backgroundColor: currentScheme() === 'dark' ? Colors.bg : Colors.bgDark, alignItems: 'center', justifyContent: 'center', padding: Space.lg },
  card:   { width: '100%', maxWidth: 460, gap: Space.base, alignItems: 'center' },
  icon:   { width: 64, height: 64, borderRadius: 32, backgroundColor: 'rgba(236,228,225,0.08)', alignItems: 'center', justifyContent: 'center', marginBottom: Space.sm },
  body:   { ...Typography.body, color: Colors.textOnDarkMuted, textAlign: 'center' },
  actions: { alignSelf: 'stretch', gap: Space.sm, marginTop: Space.sm },
  ghost:  { backgroundColor: 'rgba(236,228,225,0.08)' },
}))
