import { useCallback, useMemo, useRef, useState } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import {
  fetchStoreNotifications, markAllStoreNotificationsRead, setStoreNotificationRead,
  type StoreNotification, type StoreNotificationCategory,
} from '../../lib/api'
import { useStoreUnread } from '../../lib/b2b'
import { fmtDateTime, relativeTime } from '../../lib/owner'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import { Chip, EmptyState, Icon, Notice, Page, PageHeader, PillButton, Skeleton, toast, type IconName, hoverProps } from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { RowMenu } from '../../components/owner/kit'

// ─── Notifications (/store/notifications) ─────────────────────────────────────
// Everything the store should know, newest first: payments, credits and the
// plan, customer folders about to be deleted, new devices, and messages from
// Atelier. Tapping an item marks it read and opens what it is about.
// The server builds the feed (backend lib/storeNotify.mjs).

type Filter = 'all' | 'unread' | StoreNotificationCategory

const STORE_CATEGORY_META: Record<StoreNotificationCategory, { label: string; icon: IconName }> = {
  credits:   { label: 'Credits',      icon: 'credits' },
  plan:      { label: 'Plan',         icon: 'premium' },
  payments:  { label: 'Payments',     icon: 'payment' },
  customers: { label: 'Customers',    icon: 'profile' },
  devices:   { label: 'Devices',      icon: 'devices' },
  messages:  { label: 'From Atelier', icon: 'mail' },
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  ...(Object.keys(STORE_CATEGORY_META) as StoreNotificationCategory[]).map((c) => ({ id: c, label: STORE_CATEGORY_META[c].label })),
]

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
  const [filter, setFilter] = useState<Filter>('all')
  const [items, setItems] = useState<StoreNotification[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  const load = useCallback(async (quiet = false) => {
    const mine = ++seq.current
    if (!quiet) setItems(null)
    try {
      const r = await fetchStoreNotifications({
        category: filter === 'all' || filter === 'unread' ? null : filter, unreadOnly: filter === 'unread',
      })
      if (mine !== seq.current) return
      setItems(r.items)
      setUnread(r.unread)
      setError(null)
    } catch (e: any) {
      if (mine !== seq.current) return
      setError(e?.message ?? 'Couldn’t load notifications.')
      if (!quiet) setItems([])
    }
  }, [filter, setUnread])

  useFocusEffect(useCallback(() => {
    load()
    // New notifications show up without leaving the tab.
    const t = setInterval(() => load(true), 60_000)
    return () => clearInterval(t)
  }, [load]))

  const patch = (id: string, read: boolean) => setItems((prev) => (prev ?? []).map((i) => (i.id === id ? { ...i, read } : i)))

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
    setItems((prev) => (prev ?? []).map((i) => ({ ...i, read: true })))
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
    const l = n.link
    if (l?.screen === 'plan') router.navigate('/store/plan')
    else if (l?.screen === 'customers') router.navigate('/store/customers')
    else if (l?.screen === 'customer' && l.folderId) router.push(`/store/customer/${l.folderId}`)
    else if (l?.screen === 'company') router.navigate('/store/company')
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

  const anyUnread = !!items?.some((i) => !i.read)

  return (
    <Page width="reading" gap={Space.base} footer={<LegalFooter business />}>
      <PageHeader
        title="Notifications"
        subtitle="Payments, credits, your plan, customers and devices — and messages from Atelier."
        actions={<PillButton label="Mark all as read" icon="check" variant="outline" size="sm" onPress={readAll} disabled={!anyUnread} />}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: Space.sm }}>
        {FILTERS.map((f) => <Chip key={f.id} label={f.label} selected={filter === f.id} onPress={() => setFilter(f.id)} />)}
      </ScrollView>

      {error && <Notice tone="error" text={error} actionLabel="Retry" onAction={() => load()} />}

      {items === null ? (
        <View style={{ gap: Space.sm }}>
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} height={72} radius={Radius.lg} />)}
        </View>
      ) : items.length === 0 ? (
        <EmptyState
          icon="bell"
          title={filter === 'all' ? 'You’re all caught up' : 'Nothing here'}
          body={filter === 'all'
            ? 'Payments, credit and plan reminders, customer folders about to be deleted and new devices will show up here.'
            : 'No notifications for this filter.'}
        />
      ) : (
        sections.map((sec) => (
          <View key={sec.title} style={{ gap: Space.sm }}>
            <Text style={x.group}>{sec.title.toUpperCase()}</Text>
            {sec.data.map((n) => {
              const meta = STORE_CATEGORY_META[n.category] ?? STORE_CATEGORY_META.messages
              const menu = [
                ...(n.link ? [{ label: 'Open', icon: 'arrowRight' as const, onPress: () => open(n) }] : []),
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
