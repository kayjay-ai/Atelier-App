import { useCallback, useMemo, useRef, useState } from 'react'
import { View, Text, TouchableOpacity, StyleSheet, Linking } from 'react-native'
import { ON_ANDROID, say } from '../../lib/wording'
import { router, useFocusEffect } from 'expo-router'
import {
  fetchStoreNotifications, markAllStoreNotificationsRead, setStoreNotificationRead,
  type StoreNotification, type StoreNotificationCategory,
} from '../../lib/api'
import { useStoreUnread } from '../../lib/b2b'
import { storeLinkTarget } from '../../lib/storeLink'
import { fmtDateTime, relativeTime } from '../../lib/owner'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import { EmptyState, FilterChips, Icon, Notice, Page, PageHeader, PillButton, Skeleton, toast, type IconName, hoverProps } from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { RowMenu } from '../../components/owner/kit'

// ─── Notifications (/store/notifications) ─────────────────────────────────────
// Everything the store should know, newest first: payments, credits and the
// plan, customer folders about to be deleted, new devices, and messages from
// Atelier. Tapping an item marks it read and opens what it is about.
// The server builds the feed (backend lib/storeNotify.mjs).

const STORE_CATEGORY_META: Record<StoreNotificationCategory, { label: string; icon: IconName }> = {
  credits:   { label: 'Credits',      icon: 'credits' },
  plan:      { label: 'Plan',         icon: 'premium' },
  payments:  { label: say('Plan', 'Payments'), icon: say<IconName>('premium', 'payment') },
  customers: { label: 'Customers',    icon: 'profile' },
  devices:   { label: 'Devices',      icon: 'devices' },
  messages:  { label: 'From Atelier', icon: 'mail' },
}

// Several can be chosen at once. The most used first; the rest under More.
// "Unread" narrows whatever categories are chosen (none chosen = every category).
const FILTERS: { id: 'unread' | StoreNotificationCategory; label: string }[] = [
  { id: 'unread', label: 'Unread' },
  ...(['credits', 'plan', 'payments', 'customers', 'devices', 'messages'] as StoreNotificationCategory[])
    .filter((c) => !(ON_ANDROID && c === 'payments')) // Android: under Plan
    .map((c) => ({ id: c, label: STORE_CATEGORY_META[c].label })),
]
const PRIMARY_FILTERS = ON_ANDROID ? 3 : 4 // Unread, Credits, Plan (and Payments)

function groupOf(iso: string): string {
  const start = new Date(); start.setHours(0, 0, 0, 0)
  const t = Date.parse(iso)
  if (t >= start.getTime()) return 'Today'
  if (t >= start.getTime() - 86_400_000) return 'Yesterday'
  if (t >= start.getTime() - 6 * 86_400_000) return 'This week'
  return 'Earlier'
}

export default function StoreNotifications() {
  useTheme()
  const setUnread = useStoreUnread((s) => s.set)
  const [filters, setFilters] = useState<string[]>([])
  const [all, setAll] = useState<StoreNotification[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  const load = useCallback(async (quiet = false) => {
    const mine = ++seq.current
    if (!quiet) setAll(null)
    try {
      // The whole feed, filtered here, so filters can be combined.
      const r = await fetchStoreNotifications({ category: null, unreadOnly: false })
      if (mine !== seq.current) return
      setAll(r.items)
      setUnread(r.unread)
      setError(null)
    } catch (e: any) {
      if (mine !== seq.current) return
      setError(e?.message ?? 'Couldn’t load notifications.')
      if (!quiet) setAll([])
    }
  }, [setUnread])

  useFocusEffect(useCallback(() => {
    load()
    // New notifications show up without leaving the tab.
    const t = setInterval(() => load(true), 60_000)
    return () => clearInterval(t)
  }, [load]))

  const unreadOnly = filters.includes('unread')
  const cats = filters.filter((f) => f !== 'unread')
  const items = useMemo(
    () => all && all.filter((n) => (!unreadOnly || !n.read) && (cats.length === 0 || cats.includes(ON_ANDROID && n.category === 'payments' ? 'plan' : n.category))),
    [all, filters], // eslint-disable-line react-hooks/exhaustive-deps
  )

  const patch = (id: string, read: boolean) => setAll((prev) => (prev ?? []).map((i) => (i.id === id ? { ...i, read } : i)))

  async function setRead(n: StoreNotification, read: boolean) {
    patch(n.id, read)
    setUnread(Math.max(0, useStoreUnread.getState().count + (read ? -1 : 1)))
    try {
      await setStoreNotificationRead(n.id, read)
    } catch (e: any) {
      patch(n.id, n.read)
      toast(e?.message ?? 'Couldn’t update that notification.', { tone: 'error' })
    }
    useStoreUnread.getState().refresh()
  }

  async function readAll() {
    setAll((prev) => (prev ?? []).map((i) => ({ ...i, read: true })))
    setUnread(0)
    try {
      await markAllStoreNotificationsRead()
    } catch (e: any) {
      toast(e?.message ?? 'Couldn’t mark them as read.', { tone: 'error' })
      load(true)
    }
    useStoreUnread.getState().refresh()
  }

  /** Tapping an item marks it read and opens what it is about. */
  function open(n: StoreNotification) {
    if (!n.read) setRead(n, true)
    const to = storeLinkTarget(n.link)
    if (to?.kind === 'web') Linking.openURL(to.url).catch(() => toast('Couldn’t open that link.', { tone: 'error' }))
    else if (to?.kind === 'tab') router.navigate(to.route)
    else if (to?.kind === 'customer') router.push(`/store/customer/${to.folderId}`)
  }

  const sections = useMemo(() => {
    const out: { title: string; data: StoreNotification[] }[] = []
    for (const n of items ?? []) {
      const g = groupOf(n.createdAt)
      const last = out[out.length - 1]
      if (last?.title === g) last.data.push(n)
      else out.push({ title: g, data: [n] })
    }
    return out
  }, [items])

  const anyUnread = !!all?.some((i) => !i.read)

  return (
    <Page width="reading" gap={Space.base} footer={<LegalFooter business />}>
      <PageHeader
        title="Notifications"
        subtitle={say('Credits, your plan, customers and devices — and messages from Atelier.', 'Payments, credits, your plan, customers and devices — and messages from Atelier.')}
        actions={<PillButton label="Mark all as read" icon="check" variant="outline" size="sm" onPress={readAll} disabled={!anyUnread} />}
      />

      <FilterChips options={FILTERS} primary={PRIMARY_FILTERS} selected={filters} onChange={setFilters} />

      {error && <Notice tone="error" text={error} actionLabel="Retry" onAction={() => load()} />}

      {items === null ? (
        <View style={{ gap: Space.sm }}>
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} height={72} radius={Radius.lg} />)}
        </View>
      ) : items.length === 0 ? (
        <EmptyState
          icon="bell"
          title={filters.length === 0 ? 'No notifications yet' : unreadOnly && cats.length === 0 ? 'You’re all caught up' : 'Nothing here'}
          body={filters.length === 0
            ? say('Credit and plan reminders, customer folders about to be deleted and new devices will show up here.', 'Payments, credit and plan reminders, customer folders about to be deleted and new devices will show up here.')
            : unreadOnly && cats.length === 0 ? 'Everything has been read.' : 'No notifications match these filters.'}
          action={filters.length > 0 ? { label: 'Clear filters', onPress: () => setFilters([]) } : undefined}
        />
      ) : (
        sections.map((sec) => (
          <View key={sec.title} style={{ gap: Space.sm }}>
            <Text style={x.group}>{sec.title.toUpperCase()}</Text>
            {sec.data.map((n) => {
              const meta = STORE_CATEGORY_META[n.category] ?? STORE_CATEGORY_META.messages
              const menu = [
                ...(storeLinkTarget(n.link) ? [{ label: 'Open', icon: 'arrowRight' as const, onPress: () => open(n) }] : []),
                { label: n.read ? 'Mark as unread' : 'Mark as read', icon: 'check' as const, onPress: () => setRead(n, !n.read) },
              ]
              // The row is tappable but not a button: on the web the role makes it a
              // <button>, and the ⋯ menu inside is a <button> too (nested buttons are
              // invalid HTML). Keyboard and screen-reader users act through the menu,
              // which offers everything a tap does (Open, Mark as read).
              return (
                <TouchableOpacity
                  key={n.id} style={[x.item, !n.read && x.unread]} {...hoverProps('row')} onPress={() => open(n)} activeOpacity={0.85} focusable={false}
                  accessibilityLabel={`${n.read ? '' : 'Unread. '}${meta.label}. ${n.title}. ${n.body}`}
                >
                  <View style={[x.dot, { opacity: n.read ? 0 : 1 }]} />
                  <View style={[x.icon, n.from === 'atelier' && x.iconAtelier]}>
                    <Icon name={meta.icon} size={18} color={n.from === 'atelier' ? Colors.onSecondary : Colors.secondary} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={[x.title, !n.read && x.titleUnread]}>{n.title}</Text>
                    <Text style={x.body}>{n.body}</Text>
                    <Text style={x.meta} accessibilityLabel={fmtDateTime(n.createdAt)}>
                      {meta.label} · {relativeTime(n.createdAt)}
                    </Text>
                  </View>
                  <RowMenu items={menu} label="Notification actions" />
                </TouchableOpacity>
              )
            })}
          </View>
        ))
      )}
    </Page>
  )
}

const x = themed(() => StyleSheet.create({
  group: { ...Typography.label, marginTop: Space.sm },
  item: {
    flexDirection: 'row', alignItems: 'flex-start', gap: Space.md, padding: Space.md,
    backgroundColor: Colors.bgCard, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.borderSubtle,
  },
  unread: { borderColor: Colors.primaryLight },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: Colors.error, marginTop: 14, marginLeft: -4 },
  icon: { width: 36, height: 36, borderRadius: 18, backgroundColor: Colors.bgSubtle, alignItems: 'center', justifyContent: 'center' },
  iconAtelier: { backgroundColor: Colors.secondary },
  title: { ...Typography.bodySmall, ...Weight.medium },
  titleUnread: { ...Weight.semibold },
  body: { ...Typography.bodySmall, color: Colors.textMuted, lineHeight: 20 },
  meta: { ...Typography.caption, color: Colors.textMuted, marginTop: 2 },
}))
