import { useEffect, type ComponentProps } from 'react'
import { View, Text, TouchableOpacity, Pressable, Image, StyleSheet, AppState } from 'react-native'
import { Redirect, usePathname, router } from 'expo-router'
import { Tabs } from 'expo-router/js-tabs'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { auth } from '../../../lib/auth'
import { signOutOwner, useOwnerStore } from '../../../lib/owner'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../../lib/theme'
import { AppTabBar, Badge, Icon, Initials, Loading, useDesktopLayout, type IconName, hoverProps, HomeLink, confirmDialog, confirmLeave } from '../../../lib/ui'
import { Banner, WIDE } from '../../../components/owner/kit'
import { BrandLockup } from '../../../components/BrandLockup'

// ─── Owner portal shell (/owner/home, /add-store, /notifications, /profile) ───
// Desktop: left sidebar with the four tabs, the organization at the top and the
// owner + Log out at the bottom. Mobile: bottom tab bar (Log out is in Profile).
// The Notifications badge (unread, "9+" above nine) updates every 60 seconds.
// No owner session → /owner/login, then back to the page that was asked for.

type BottomTabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0]

const TABS: { name: string; title: string; short?: string; icon: IconName }[] = [
  { name: 'home', title: 'Home', icon: 'home' },
  { name: 'add-store', title: 'Add Store', short: 'Add Store', icon: 'storePlus' },
  { name: 'notifications', title: 'Notifications', icon: 'bell' },
  { name: 'profile', title: 'Profile', icon: 'profile' },
]

const initials = (name: string, email: string) =>
  (name.trim() ? name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('') : email[0] ?? '?').toUpperCase()

function Sidebar({ state, navigation }: BottomTabBarProps) {
  useTheme()
  const me = useOwnerStore((s) => s.me)
  const unread = useOwnerStore((s) => s.unread)
  if (!me) return null
  return (
    <SafeAreaView edges={['top', 'bottom', 'left']} style={n.side}>
      <View style={n.brand}>
        <HomeLink home="/owner/home" label="Owner portal home">
          <View style={{ gap: Space.sm }}>
            <BrandLockup size="xs" />
            <Text style={n.portal}>OWNER PORTAL</Text>
          </View>
        </HomeLink>
      </View>
      <View style={n.org}>
        {me.organization.logoUrl
          ? <Image source={{ uri: me.organization.logoUrl }} style={n.logo} resizeMode="contain" accessibilityIgnoresInvertColors />
          : <View style={[n.logo, n.logoEmpty]}><Initials name={me.organization.name} size={18} tone="light" /></View>}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={n.orgName} numberOfLines={2}>{me.organization.name}</Text>
          <Text style={n.orgSub}>Store code {me.organization.code}</Text>
        </View>
      </View>
      <View style={{ gap: 2, flex: 1 }} accessibilityRole="tablist">
        {state.routes.map((route, i) => {
          const tab = TABS.find((t) => t.name === route.name)
          if (!tab) return null
          const on = state.index === i
          return (
            <Pressable
              key={route.key} onPress={async () => { if (!on && await confirmLeave()) navigation.navigate(route.name) }}
              style={(st: any) => [n.item, on ? n.itemOn : st.hovered && n.itemHover]} {...hoverProps('own')}
              accessibilityRole="tab" accessibilityState={{ selected: on }}
            >
              <Icon name={tab.icon} size={20} color={on ? Colors.onSecondary : Colors.primaryDark} />
              <Text style={[n.itemText, on && { color: Colors.onSecondary }]}>{tab.title}</Text>
              {tab.name === 'notifications' && <Badge n={unread} inline />}
            </Pressable>
          )
        })}
      </View>
      <View style={n.me}>
        {me.organization.logoUrl
          ? <Image source={{ uri: me.organization.logoUrl }} style={[n.avatar, n.avatarLogo]} resizeMode="contain" accessibilityIgnoresInvertColors />
          : <View style={n.avatar}><Text style={n.avatarText}>{initials(me.owner.name, me.owner.email)}</Text></View>}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={n.meName} numberOfLines={1}>{me.owner.name || 'Owner'}</Text>
          <Text style={n.meEmail} numberOfLines={1}>{me.owner.email}</Text>
        </View>
        <TouchableOpacity
          style={n.logout} accessibilityRole="button" {...hoverProps('ghost', 'Log out', 'above')} accessibilityLabel="Log out" hitSlop={8}
          onPress={async () => {
            if (!(await confirmDialog({ title: 'Log out?', body: 'You’ll need to sign in again to manage your stores.', confirmLabel: 'Log out', caution: true }))) return
            await signOutOwner(); router.replace('/owner/login')
          }}
        >
          <Icon name="logout" size={18} color={Colors.textMuted} />
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  )
}

function BottomBar(props: BottomTabBarProps) {
  useTheme()
  const unread = useOwnerStore((s) => s.unread)
  const insets = useSafeAreaInsets()
  return (
    <AppTabBar
      state={props.state} navigation={props.navigation as any} desktop={false} insetBottom={insets.bottom}
      items={TABS.map((t) => ({ ...t, short: t.short }))} badges={{ notifications: unread }}
    />
  )
}

export default function OwnerPortalLayout() {
  useTheme()
  // Sidebar on a computer's browser; the bottom bar on phones and tablets.
  const wide = useDesktopLayout(WIDE)
  const pathname = usePathname()
  const status = useOwnerStore((s) => s.status)
  const error = useOwnerStore((s) => s.error)

  useEffect(() => {
    useOwnerStore.getState().load()
    const { data: { subscription } } = auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') useOwnerStore.getState().clear()
    })
    // The unread badge: every 60 seconds, and when the app comes back to the front.
    const timer = setInterval(() => useOwnerStore.getState().refreshUnread(), 60_000)
    const app = AppState.addEventListener('change', (st) => { if (st === 'active') useOwnerStore.getState().refreshUnread() })
    return () => { subscription.unsubscribe(); clearInterval(timer); app.remove() }
  }, [])

  if (status === 'signed_out') {
    return <Redirect href={{ pathname: '/owner/login', params: { next: pathname } }} />
  }
  if (status === 'idle' || status === 'loading') {
    return <Loading label="Opening your stores…" />
  }
  if (status === 'error') {
    return (
      <View style={[n.center, { padding: Space.lg }]}>
        <View style={{ width: '100%', maxWidth: 440 }}>
          <Banner tone="error" text={error ?? 'Couldn’t load your account.'} actionLabel="Retry" onAction={() => useOwnerStore.getState().load()} />
        </View>
      </View>
    )
  }

  // Phones and tablets: keep the pages below the status bar (the sidebar keeps its own).
  return (
    <SafeAreaView edges={wide ? [] : ['top']} style={{ flex: 1, backgroundColor: Colors.bg }}>
      <Tabs
        tabBar={(props) => (wide ? <Sidebar {...props} /> : <BottomBar {...props} />)}
        screenOptions={{ headerShown: false, tabBarPosition: wide ? 'left' : 'bottom' }}
      >
        {TABS.map((t) => <Tabs.Screen key={t.name} name={t.name} options={{ title: t.title }} />)}
      </Tabs>
    </SafeAreaView>
  )
}

const n = themed(() => StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bg },
  side: {
    width: 272, backgroundColor: Colors.bgCard, borderRightWidth: 1, borderRightColor: Colors.borderSubtle,
    paddingHorizontal: Space.base, paddingVertical: Space.lg,
  },
  brand: { paddingHorizontal: Space.sm, marginBottom: Space.lg },
  portal: { ...Typography.label, color: Colors.textMuted },
  org: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, marginBottom: Space.lg,
    padding: Space.md, borderRadius: Radius.lg, backgroundColor: Colors.bgSubtle,
  },
  logo: { width: 40, height: 40, borderRadius: Radius.md },
  logoEmpty: { backgroundColor: Colors.secondary, alignItems: 'center', justifyContent: 'center' },
  orgName: { ...Typography.bodySmall, ...Weight.semibold, fontSize: 14 },
  orgSub: { ...Typography.caption },
  item: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.md, minHeight: 44, borderRadius: Radius.full },
  itemOn: { backgroundColor: Colors.secondary },
  itemHover: { backgroundColor: Colors.bgSubtle },
  itemText: { ...Typography.bodySmall, ...Weight.semibold, fontSize: 14, color: Colors.text },
  me: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingTop: Space.base, borderTopWidth: 1, borderTopColor: Colors.borderSubtle },
  avatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: Colors.primarySubtle, alignItems: 'center', justifyContent: 'center' },
  avatarText: { ...Typography.caption, ...Weight.semibold, color: Colors.secondary },
  avatarLogo: { backgroundColor: Colors.bg },
  meName: { ...Typography.bodySmall, ...Weight.semibold },
  meEmail: { ...Typography.caption },
  logout: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
}))
