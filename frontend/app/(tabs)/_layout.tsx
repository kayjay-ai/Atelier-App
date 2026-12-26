import { useEffect, useState } from 'react'
import { Redirect, router } from 'expo-router'
import { Tabs } from 'expo-router/js-tabs'
import { View, StyleSheet, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { Colors, Layout, Space, themed, useTheme } from '../../lib/theme'
import { AppTabBar, CreditPill, tabScreenOptions, useDesktopLayout, type TabItem, HomeLink } from '../../lib/ui'
import { useAccountStore } from '../../lib/account'
import { useMembershipStore, useProfileStore, isPremium, creditsLeft } from '../../lib/store'
import { auth } from '../../lib/auth'
import { AccountGate } from '../../components/AccountGate'
import { BrandLockup } from '../../components/BrandLockup'

// ─── B2C consumer app shell (spec §3) ─────────────────────────────────────────
// Tabs: Try On · Style · Premium · History · Profile. Phones and tablets: the
// wordmark and credit counter on top, the tabs in the bottom bar. A computer's
// browser (useDesktopLayout): the tabs join the wordmark in one top bar. The
// credit counter is on every tab and opens Premium.

const TABS: TabItem[] = [
  { name: 'index',   title: 'Try On',  icon: 'tryOn' },
  { name: 'style',   title: 'Style',   icon: 'style' },
  { name: 'premium', title: 'Premium', icon: 'premium' },
  { name: 'history', title: 'History', icon: 'history' },
  { name: 'profile', title: 'Profile', icon: 'profile' },
]

function CreditCounter({ signedIn }: { signedIn: boolean }) {
  useTheme()
  const membership = useMembershipStore((s) => s.membership)
  const premium = isPremium(membership)
  const balance = creditsLeft(membership) // null until loaded

  if (!signedIn) return <CreditPill label="Sign in" onPress={() => router.push('/auth')} />
  const empty = !premium && balance !== null && balance <= 0
  return (
    <CreditPill
      empty={empty}
      onPress={() => router.navigate('/(tabs)/premium')}
      disc count={premium || balance === null ? undefined : String(balance)}
      label={premium ? 'Unlimited' : balance === null ? 'Credits' : balance === 1 ? 'credit' : 'credits'}
      accessibilityLabel={premium ? 'Unlimited credits. Open Premium.' : balance === null ? 'Credits. Open Premium.' : `${balance} credits left. Open Premium.`}
    />
  )
}

function B2CHeader({ signedIn }: { signedIn: boolean }) {
  useTheme()
  const { width } = useWindowDimensions()
  return (
    <SafeAreaView edges={['top']} style={h.safe}>
      <View style={[h.row, { paddingHorizontal: Layout.gutter(width) }]}>
        {/* A row, so the logo sits at the left edge, centred on the credits pill's line. */}
        <View style={h.brand}><HomeLink home="/" to="/(tabs)" label="Atelier home"><BrandLockup size="bar" /></HomeLink></View>
        <CreditCounter signedIn={signedIn} />
      </View>
    </SafeAreaView>
  )
}

export default function TabLayout() {
  useTheme()
  const insets = useSafeAreaInsets()
  // A hook: before the early returns below, so it runs on every render.
  const desktop = useDesktopLayout()
  const account = useAccountStore((s) => s.account)
  // undefined = still checking the session; null = signed out (sent to sign-in).
  const [userId, setUserId] = useState<string | null | undefined>(undefined)

  // Deep links / web reloads can land here without passing through sign-in:
  // resolve the account type (a company login goes to the store app) and load
  // the profile + credits once, so every tab and the counter are populated.
  useEffect(() => {
    if (!useAccountStore.getState().userId) {
      useAccountStore.getState().load().catch((e) => console.warn('[Atelier] account check failed:', e))
    }
    const sync = (id: string | null) => {
      setUserId(id)
      if (!id) return
      useProfileStore.getState().hydrate(id).catch(() => {})
      useMembershipStore.getState().refresh()
    }
    auth.getSession().then(({ data }) => sync(data.session?.user?.id ?? null))
    const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
      sync(session?.user?.id ?? null)
      // Signing out (Profile, or the session ending elsewhere) goes back to sign-in.
      if (event === 'SIGNED_OUT') router.replace('/auth')
    })
    return () => subscription.unsubscribe()
  }, [])

  if (account?.type === 'b2b_company') return <Redirect href="/store" />
  // The app needs an account — no guest mode (links / reloads while signed out land on sign-in).
  if (userId === null) return <Redirect href="/auth" />
  if (userId === undefined) return <View style={{ flex: 1, backgroundColor: Colors.bg }} />


  return (
    <View style={{ flex: 1, backgroundColor: Colors.bg }}>
      {!desktop && <B2CHeader signedIn={!!userId} />}
      <View style={{ flex: 1 }}>
        <Tabs
          screenOptions={tabScreenOptions(desktop)}
          tabBar={(props) => (
            <AppTabBar
              {...props} items={TABS} desktop={desktop} insetBottom={insets.bottom} mist
              brand={<HomeLink home="/" to="/(tabs)" label="Atelier home"><BrandLockup size="bar" /></HomeLink>}
              right={<CreditCounter signedIn={!!userId} />}
            />
          )}
        >
          {TABS.map((t) => <Tabs.Screen key={t.name} name={t.name} options={{ title: t.title }} />)}
        </Tabs>
      </View>
      <AccountGate />
    </View>
  )
}

const h = themed(() => StyleSheet.create({
  safe: { backgroundColor: Colors.bg, borderBottomWidth: 1, borderBottomColor: Colors.borderSubtle },
  row:  { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.lg, paddingVertical: Space.md },
  brand: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
}))
