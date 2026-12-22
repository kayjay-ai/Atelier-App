import { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, TextInput, ScrollView, TouchableOpacity, Pressable, StyleSheet, useWindowDimensions } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import {
  fetchOwnerStores, fetchOwnerSummary, pauseAllOwnerStores,
  type OwnerSortKey, type OwnerStorePage, type OwnerStoreRow, type OwnerSummary,
} from '../../../lib/api'
import { fmtDate, num, ownerErrorText, preActive, STATUS_META, useOwnerStore } from '../../../lib/owner'
import { Colors, Typography, Space, Radius, Weight, Layout, Shadow, themed, useTheme } from '../../../lib/theme'
import { Card, EmptyState, FilterChips, Icon, PageHeader, useSelectAllOnDoubleTap, type IconName, hoverProps, useFooterPin } from '../../../lib/ui'
import { LegalFooter } from '../../../components/LegalFooter'
import { DataTermsCard } from '../../../components/owner/DataTermsCard'
import { OwnerHelpButton } from '../../../components/owner/OwnerHelp'
import type { MenuItem } from '../../../components/owner/kit'

/** Every row menu starts with View details, so the drawer is reachable from the keyboard. */
const withDetails = (items: MenuItem[], open: () => void): MenuItem[] =>
  items.some((i) => i.label === 'View details') ? items : [{ label: 'View details', icon: 'info', onPress: open }, ...items]
import { Banner, Btn, Pill, RowMenu, Skeleton, StatusPill, WIDE, confirmDialog, toast } from '../../../components/owner/kit'
import { StoreDrawer, type DrawerSection } from '../../../components/owner/StoreDrawer'
import { storeMenu, storeActions } from '../../../components/owner/storeActions'

// ─── Home: summary cards + every store the owner has invited ──────────────────

type Query = { search: string; status: string[]; sort: OwnerSortKey | null; dir: 'asc' | 'desc'; page: number }
const EMPTY: Query = { search: '', status: [], sort: null, dir: 'desc', page: 1 }
const LIVE = ['active', 'low_credits']

const COLUMNS: { key: OwnerSortKey | null; label: string; flex: number; align?: 'right' }[] = [
  { key: 'name', label: 'Store', flex: 1.5 },
  { key: 'location', label: 'Location', flex: 1.1 },
  { key: 'manager', label: 'Manager email', flex: 1.6 },
  { key: 'status', label: 'Status', flex: 1.1 },
  { key: 'devices', label: 'Devices', flex: 0.7, align: 'right' },
  { key: 'package', label: 'Plan', flex: 0.9 },
  { key: 'credits', label: 'Credits used / total', flex: 1.4 },
  { key: 'lastPayment', label: 'Last payment', flex: 1 },
]
const TEXT_SORTS: OwnerSortKey[] = ['name', 'location', 'manager', 'status', 'package']
const SORT_LABEL: Record<OwnerSortKey, string> = {
  name: 'Store name', location: 'Location', manager: 'Manager email', status: 'Status', devices: 'Devices',
  package: 'Plan', credits: 'Credits used', lastPayment: 'Last payment', created: 'Newest',
}

// The status filters most owners use, then the rest under More.
const STATUS_FILTERS = [
  { id: 'attention', label: 'Needs attention', icon: 'alert' as IconName },
  ...(['active', 'low_credits', 'expired', 'invited', 'pending', 'invite_expired', 'deactivated'] as const)
    .map((s) => ({ id: s, label: STATUS_META[s].label })),
]
const PRIMARY_STATUS_FILTERS = 5 // Needs attention, Active, Low credits, Expired, Invited

function breakdown(s: OwnerSummary): string {
  const parts: [number, string][] = [
    [s.byStatus.active + s.byStatus.low_credits, 'active'],
    [s.byStatus.invited, 'invited'],
    [s.byStatus.pending, 'pending'],
    [s.byStatus.expired, 'expired'],
    [s.byStatus.invite_expired, 'invite expired'],
    [s.byStatus.deactivated, 'deactivated'],
  ]
  const shown = parts.filter(([n]) => n > 0).map(([n, l]) => `${n} ${l}`)
  return shown.length ? shown.join(' · ') : 'No stores yet'
}

function SummaryCard({ icon, label, short, value, sub, active, onPress, tone, compact }: {
  icon: IconName; label: string; value: string; sub: string; active?: boolean; onPress: () => void; tone?: 'warning'
  /** The label on a phone, where the cards sit two by two. */
  short?: string
  /** A phone: two cards a row, the note under the number. */
  compact?: boolean
}) {
  useTheme()
  return (
    <TouchableOpacity
      style={[h.card, compact && h.cardCompact, active && h.cardOn]} onPress={onPress} {...hoverProps('card')} accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}. ${sub}`} accessibilityState={{ selected: !!active }}
    >
      <View style={h.cardHead}>
        <Text style={h.cardLabel} numberOfLines={compact ? 2 : undefined}>{(compact && short ? short : label).toUpperCase()}</Text>
        <Icon name={icon} size={compact ? 16 : 18} color={tone === 'warning' ? Colors.warning : Colors.primary} />
      </View>
      {/* The number with its note beside it, not below: a short card, no blank band. */}
      <View style={[h.cardBody, compact && h.cardBodyCompact]}>
        <Text style={[h.cardValue, tone === 'warning' && { color: Colors.warning }]}>{value}</Text>
        <Text style={[h.cardSub, compact && { flex: 0 }]} numberOfLines={compact ? 3 : 2}>{sub}</Text>
      </View>
    </TouchableOpacity>
  )
}

/** "1 Dec": the start of this month in India, for "none used since…". */
const monthStart = () => {
  const ist = new Date(Date.now() + 5.5 * 3_600_000)
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

function CreditsBar({ used, total }: { used: number; total: number }) {
  useTheme()
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
  return (
    <View style={{ gap: 4 }}>
      <Text style={h.cell}>{num(used)} / {num(total)}</Text>
      <View style={h.track} accessibilityLabel={`${pct}% used`}>
        <View style={[h.fill, { width: `${pct}%` }, pct >= 90 && { backgroundColor: Colors.warning }]} />
      </View>
    </View>
  )
}

function PageArrow({ dir, disabled, onPress }: { dir: 'prev' | 'next'; disabled: boolean; onPress: () => void }) {
  useTheme()
  const label = dir === 'prev' ? 'Previous page' : 'Next page'
  return (
    <TouchableOpacity
      style={[h.pageBtn, disabled && { opacity: 0.4 }]} onPress={onPress} disabled={disabled} {...hoverProps('icon', label, 'above')}
      accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    >
      <Icon name={dir === 'prev' ? 'chevronLeft' : 'chevronRight'} size={18} color={Colors.secondary} />
    </TouchableOpacity>
  )
}

const Dash = () => {
  useTheme()
  return <Text style={h.cellMuted}>—</Text>
}

function StatusCell({ row, onResend }: { row: OwnerStoreRow; onResend: () => void }) {
  useTheme()
  return (
    <View style={{ gap: 4 }}>
      <StatusPill status={row.status} />
      {row.paused && <Pill label="Paused" tone="warning" />}
      {row.emailNotDelivered && (
        <TouchableOpacity onPress={onResend} accessibilityRole="button" {...hoverProps('link')}>
          <Text style={h.flag}>Email not delivered — Resend</Text>
        </TouchableOpacity>
      )}
    </View>
  )
}

export default function OwnerHome() {
  const footerPin = useFooterPin()
  useTheme()
  const { width } = useWindowDimensions()
  const wide = width >= WIDE
  // A phone: the four summary cards two by two.
  const compact = width < 600
  const params = useLocalSearchParams<{ store?: string; section?: string }>()
  const orgName = useOwnerStore((s) => s.me?.organization.name ?? '')
  const [query, setQuery] = useState<Query>(EMPTY)
  const [searchText, setSearchText] = useState('')
  const searchTap = useSelectAllOnDoubleTap(searchText)
  const [summary, setSummary] = useState<OwnerSummary | null>(null)
  const [page, setPage] = useState<OwnerStorePage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [drawer, setDrawer] = useState<{ id: string; section: DrawerSection | null } | null>(null)
  const seq = useRef(0)

  const load = useCallback(async (q: Query) => {
    const mine = ++seq.current
    setLoading(true)
    try {
      const [s, p] = await Promise.all([fetchOwnerSummary(), fetchOwnerStores(q)])
      if (mine !== seq.current) return
      setSummary(s); setPage(p); setError(null)
    } catch (e) {
      if (mine === seq.current) setError(ownerErrorText(e)) // the last loaded data stays on screen
    } finally {
      if (mine === seq.current) setLoading(false)
    }
  }, [])

  // On focus, and again whenever the query changes while this tab is open.
  useFocusEffect(useCallback(() => { load(query) }, [query, load]))

  // Search as you type (debounced).
  useEffect(() => {
    if (searchText === query.search) return
    const t = setTimeout(() => setQuery((q) => ({ ...q, search: searchText, page: 1 })), 300)
    return () => clearTimeout(t)
  }, [searchText, query.search])

  // From a notification: /owner/home?store=ID&section=credits
  useEffect(() => {
    if (!params.store) return
    const section = ['devices', 'credits', 'payments'].includes(params.section ?? '') ? params.section as DrawerSection : null
    setDrawer({ id: params.store, section })
    router.setParams({ store: undefined, section: undefined })
  }, [params.store, params.section])

  const reload = () => load(query)

  // Pause all / Resume all: the whole organization at once (store-plan-controls.sql).
  const [pausingAll, setPausingAll] = useState(false)
  const pausable = summary?.pausableStores ?? 0
  const pausedCount = summary?.pausedStores ?? 0
  const pauseAll = async (pause: boolean) => {
    if (pause && !await confirmDialog({
      title: `Pause all ${num(pausable - pausedCount)} running stores?`,
      body: 'Your stores can’t spend their plan credits until you resume them. Top-up credits can still be used. Pausing doesn’t stop billing cycles: plan credits still expire at the end of each store’s cycle.',
      confirmLabel: 'Pause all stores',
    })) return
    setPausingAll(true)
    try {
      const r = await pauseAllOwnerStores(pause)
      const verb = pause ? 'paused' : 'resumed'
      if (r.failed.length) toast(`${num(r.changed)} stores ${verb}. Couldn’t change: ${r.failed.join(', ')}.`, { tone: 'error' })
      else toast(r.changed ? `${num(r.changed)} ${r.changed === 1 ? 'store' : 'stores'} ${verb}.` : `All stores were already ${verb}.`)
    } catch (e) {
      toast(ownerErrorText(e), { tone: 'error' })
    } finally {
      setPausingAll(false)
      reload()
    }
  }
  const set = (patch: Partial<Query>) => setQuery((q) => ({ ...q, page: 1, ...patch }))
  const clearAll = () => { setSearchText(''); setQuery(EMPTY) }
  const sortBy = (key: OwnerSortKey) => {
    if (query.sort === key) set({ dir: query.dir === 'asc' ? 'desc' : 'asc' })
    else set({ sort: key, dir: TEXT_SORTS.includes(key) ? 'asc' : 'desc' })
  }
  const filtered = !!(query.search || query.status.length)
  const onlyStatus = (...wanted: string[]) =>
    query.status.length === wanted.length && wanted.every((s) => query.status.includes(s))
  const selectedCard: 'all' | 'devices' | 'credits' | 'attention' | null =
    query.search ? null
      : !query.status.length && !query.sort ? 'all'
        : !query.sort && onlyStatus(...LIVE) ? 'devices'
          : query.sort === 'credits' && !query.status.length ? 'credits'
            : !query.sort && onlyStatus('attention') ? 'attention'
              : null
  const showCard = (patch: Partial<Query>) => { setSearchText(''); setQuery({ ...EMPTY, ...patch }) }
  const firstLoad = loading && !page
  const noStores = summary?.totalStores === 0 && !filtered

  const sortItems = [
    { label: 'Needs attention first', onPress: () => set({ sort: null, dir: 'desc' }) },
    ...(['name', 'status', 'credits', 'devices', 'lastPayment', 'created'] as OwnerSortKey[]).map((k) => ({
      label: SORT_LABEL[k], onPress: () => set({ sort: k, dir: TEXT_SORTS.includes(k) ? 'asc' : 'desc' }),
    })),
  ]

  return (
    <View style={{ flex: 1, backgroundColor: Colors.bg }}>
      <ScrollView contentContainerStyle={[h.page, wide && h.pageWide]} keyboardShouldPersistTaps="handled">
        <PageHeader
          title="Home"
          subtitle={orgName ? `Every ${orgName} store: status, devices, credits and payments.` : 'Status, devices, credits and payments for every store.'}
          actions={(
            <View style={h.headerActions}>
              {pausedCount > 0 && <Btn kind="secondary" label="Resume all stores" disabled={pausingAll} onPress={() => pauseAll(false)} />}
              {pausable > pausedCount && <Btn kind="secondary" label="Pause all stores" disabled={pausingAll} onPress={() => pauseAll(true)} />}
              <Btn icon="storePlus" label="Add store" onPress={() => router.navigate('/owner/add-store')} />
              <OwnerHelpButton />
            </View>
          )}
        />

        {error && <Banner text={error} actionLabel="Retry" onAction={reload} />}

        {/* Until the organization accepts the Customer Data Protection Terms */}
        <DataTermsCard compact />

        {/* Summary cards */}
        <View style={[h.cards, wide && { flexWrap: 'nowrap' }]}>
          {!summary ? Array.from({ length: 4 }, (_, i) => (
            <View key={i} style={[h.card, compact && h.cardCompact, { gap: Space.sm }]}>
              <Skeleton width="50%" height={10} /><Skeleton width="70%" height={22} />
            </View>
          )) : (
            <>
              <SummaryCard compact={compact} icon="company" label="Total stores" short="Stores" value={num(summary.totalStores)} sub={breakdown(summary)}
                active={selectedCard === 'all'} onPress={clearAll} />
              <SummaryCard compact={compact} icon="devices" label="Connected devices" short="Devices" value={num(summary.connectedDevices)} sub="Across active stores"
                active={selectedCard === 'devices'} onPress={() => showCard({ status: LIVE })} />
              {/* The share is of what the stores had this month: used, plus what's left (trial credits too). */}
              <SummaryCard compact={compact} icon="credits" label="Credits used this month" short="Credits used" value={num(summary.creditsUsedThisMonth)}
                sub={summary.creditsUsedThisMonth > 0
                  ? `Since ${monthStart()}: ${summary.creditsUsedPct}% of your stores’ credits`
                  : `None used yet since ${monthStart()}`}
                active={selectedCard === 'credits'}
                onPress={() => showCard({ sort: 'credits', dir: 'desc' })} />
              <SummaryCard compact={compact} icon="alert" label="Needs attention" short="Attention" value={num(summary.needsAttention)}
                sub="Low credits, expired invites or overdue renewals" tone={summary.needsAttention > 0 ? 'warning' : undefined}
                active={selectedCard === 'attention'} onPress={() => showCard({ status: ['attention'] })} />
            </>
          )}
        </View>

        {noStores ? (
          <Card>
            <EmptyState icon="storePlus" title="Your first store is one invite away"
              body="Add a store and invite its manager. It shows up here straight away, with its devices, credits and payments."
              action={{ label: 'Add your first store', icon: 'storePlus', onPress: () => router.navigate('/owner/add-store') }} />
          </Card>
        ) : (
          <View style={h.tableCard}>
            {/* Toolbar: search, status filter, sort */}
            <View style={h.toolbar}>
              <View style={h.search}>
                <Icon name="search" size={18} color={Colors.textMuted} />
                <TextInput
                  value={searchText} onChangeText={setSearchText} placeholder="Search by store, location or manager email" {...searchTap}
                  placeholderTextColor={Colors.textFaint} style={h.searchInput} accessibilityLabel="Search stores"
                  autoCapitalize="none" autoCorrect={false}
                />
                {!!searchText && (
                  <TouchableOpacity onPress={() => setSearchText('')} accessibilityLabel="Clear search" hitSlop={8} {...hoverProps('icon')}>
                    <Icon name="close" size={16} color={Colors.textMuted} />
                  </TouchableOpacity>
                )}
              </View>
              {!wide && <RowMenu items={sortItems} label="Sort stores" triggerLabel={`Sort: ${query.sort ? SORT_LABEL[query.sort] : 'Needs attention'}`} />}
            </View>
            <FilterChips
              options={STATUS_FILTERS} primary={PRIMARY_STATUS_FILTERS} allLabel="All stores"
              selected={query.status} onChange={(status) => set({ status })} style={h.chips}
            />

            <Text style={h.count}>
              {page ? `${num(page.total)} store${page.total === 1 ? '' : 's'}${filtered ? ' match' : ''}` : ' '}
            </Text>

            {firstLoad ? (
              <View style={{ gap: Space.md, padding: Space.base }}>
                {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={wide ? 22 : 86} />)}
              </View>
            ) : page && page.stores.length === 0 ? (
              <EmptyState icon="filter" title="No stores match these filters" body="Try another status, or clear the search."
                secondary={{ label: 'Clear filters', onPress: clearAll }} />
            ) : page && wide ? (
              <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={{ flexGrow: 1 }}>
                <View style={{ minWidth: 880, flex: 1 }}>
                  <View style={[h.tr, h.thead]}>
                    {COLUMNS.map((c) => {
                      const on = c.key !== null && query.sort === c.key
                      return (
                        <TouchableOpacity
                          key={c.label} style={[h.th, { flex: c.flex }]} {...hoverProps('link')} disabled={!c.key} onPress={() => c.key && sortBy(c.key)}
                          accessibilityRole="button" accessibilityLabel={`Sort by ${c.label}`}
                        >
                          <Text style={[h.thText, on && { color: Colors.secondary }, c.align === 'right' && h.thRight]}>{c.label.toUpperCase()}</Text>
                          {on && <Icon name={query.dir === 'asc' ? 'arrowUp' : 'arrowDown'} size={12} color={Colors.secondary} />}
                        </TouchableOpacity>
                      )
                    })}
                    <View style={{ width: 40 }} />
                  </View>
                  {page.stores.map((r) => {
                    const early = preActive(r.status)
                    const open = () => setDrawer({ id: r.id, section: null })
                    return (
                      <Pressable key={r.id} style={(st: any) => [h.tr, st.hovered && h.trHover, loading && { opacity: 0.6 }]} {...hoverProps('own')} onPress={open} focusable={false}>
                        <View style={[h.td, { flex: 1.5 }]}>
                          <TouchableOpacity onPress={open} accessibilityRole="button" {...hoverProps('link')} accessibilityLabel={`${r.name}, ${STATUS_META[r.status].label}. Open details`}>
                            <Text style={h.cellStrong} numberOfLines={1}>{r.name}</Text>
                          </TouchableOpacity>
                          <Text style={h.cellMuted}>{r.id}</Text>
                        </View>
                        <View style={[h.td, { flex: 1.1 }]}><Text style={h.cell} numberOfLines={2}>{r.location || '—'}</Text></View>
                        <View style={[h.td, { flex: 1.6 }]}><Text style={h.cell} numberOfLines={1}>{r.managerEmail || '—'}</Text></View>
                        <View style={[h.td, { flex: 1.1 }]}><StatusCell row={r} onResend={() => storeActions.resend(r, reload)} /></View>
                        <View style={[h.td, h.tdRight, { flex: 0.7 }]}>{early ? <Dash /> : <Text style={h.cell}>{num(r.devices)}</Text>}</View>
                        <View style={[h.td, { flex: 0.9 }]}>{early || !r.packageName ? <Dash /> : <Text style={h.cell}>{r.packageName}</Text>}</View>
                        <View style={[h.td, { flex: 1.4 }]}>{early || !r.packageName ? <Dash /> : <CreditsBar used={r.creditsUsed} total={r.creditsTotal} />}</View>
                        <View style={[h.td, { flex: 1 }]}>{early || !r.lastPaymentAt ? <Dash /> : <Text style={h.cell}>{fmtDate(r.lastPaymentAt)}</Text>}</View>
                        <View style={{ width: 40, alignItems: 'center' }}>
                          <RowMenu items={withDetails(storeMenu(r, { reload, open }), open)} label={`Actions for ${r.name}`} />
                        </View>
                      </Pressable>
                    )
                  })}
                </View>
              </ScrollView>
            ) : page ? (
              <View style={{ gap: Space.sm, padding: Space.sm }}>
                {page.stores.map((r) => {
                  const early = preActive(r.status)
                  const open = () => setDrawer({ id: r.id, section: null })
                  return (
                    <Pressable key={r.id} style={[h.mCard, loading && { opacity: 0.6 }]} onPress={open} focusable={false}>
                      <View style={h.mHead}>
                        <TouchableOpacity style={{ flex: 1 }} onPress={open} accessibilityRole="button" accessibilityLabel={`${r.name}, ${STATUS_META[r.status].label}. Open details`}>
                          <Text style={h.mName} numberOfLines={1}>{r.name}</Text>
                          <Text style={h.cellMuted} numberOfLines={1}>{r.location || '—'}</Text>
                        </TouchableOpacity>
                        <RowMenu items={withDetails(storeMenu(r, { reload, open }), open)} label={`Actions for ${r.name}`} />
                      </View>
                      <StatusCell row={r} onResend={() => storeActions.resend(r, reload)} />
                      <Text style={h.cellMuted} numberOfLines={1}>{r.managerEmail}</Text>
                      <View style={h.mStats}>
                        <View style={h.mStat}><Text style={h.mLabel}>DEVICES</Text><Text style={h.cell}>{early ? '—' : num(r.devices)}</Text></View>
                        <View style={h.mStat}><Text style={h.mLabel}>PLAN</Text><Text style={h.cell} numberOfLines={1}>{early || !r.packageName ? '—' : r.packageName}</Text></View>
                        <View style={h.mStat}><Text style={h.mLabel}>LAST PAYMENT</Text><Text style={h.cell}>{early || !r.lastPaymentAt ? '—' : fmtDate(r.lastPaymentAt)}</Text></View>
                      </View>
                      {!early && !!r.packageName && <CreditsBar used={r.creditsUsed} total={r.creditsTotal} />}
                    </Pressable>
                  )
                })}
              </View>
            ) : null}

            {/* Pages only when there's more than one. */}
            {page && page.pages > 1 && (
              <View style={h.pager}>
                <Text style={h.cellMuted}>
                  Showing {num((page.page - 1) * page.pageSize + 1)}–{num(Math.min(page.page * page.pageSize, page.total))} of {num(page.total)}
                </Text>
                <View style={h.pageNav}>
                  <PageArrow dir="prev" disabled={page.page <= 1} onPress={() => setQuery((q) => ({ ...q, page: q.page - 1 }))} />
                  <Text style={h.pageOf}>{num(page.page)} / {num(page.pages)}</Text>
                  <PageArrow dir="next" disabled={page.page >= page.pages} onPress={() => setQuery((q) => ({ ...q, page: q.page + 1 }))} />
                </View>
              </View>
            )}
          </View>
        )}
        <LegalFooter business style={[h.footer, footerPin]} />
      </ScrollView>

      <StoreDrawer storeId={drawer?.id ?? null} section={drawer?.section} onClose={() => setDrawer(null)} onChanged={reload} />
    </View>
  )
}

const h = themed(() => StyleSheet.create({
  headerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm, justifyContent: 'flex-end', alignItems: 'center' },
  page: { flexGrow: 1, padding: Space.base, paddingTop: Space.lg, gap: Space.base, paddingBottom: Space.lg },
  footer: { paddingTop: Space.xl },
  pageWide: { padding: Space.xl, maxWidth: Layout.wide + 64, width: '100%', alignSelf: 'center', gap: Space.lg },

  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.md },
  card: {
    flexGrow: 1, flexBasis: 200, minWidth: 180, backgroundColor: Colors.bgCard, borderRadius: Radius.lg,
    paddingHorizontal: Space.base, paddingVertical: Space.md,
    borderWidth: 1.5, borderColor: Colors.borderSubtle, gap: Space.xs,
  },
  // Two a row: half the row less half the gap.
  cardCompact: { flexBasis: '46%', minWidth: 0, paddingHorizontal: Space.md, paddingVertical: Space.sm + 2 },
  cardOn: { borderColor: Colors.secondary, ...Shadow.card },
  cardHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Space.sm },
  cardLabel: { ...Typography.label, flex: 1 },
  cardBody: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  cardValue: { ...Typography.numeral, fontSize: 28, lineHeight: 32 },
  cardSub: { ...Typography.caption, flex: 1, minWidth: 0 },
  cardBodyCompact: { flexDirection: 'column', alignItems: 'flex-start', gap: 0 },

  tableCard: { backgroundColor: Colors.bgCard, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.borderSubtle, overflow: 'hidden' },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: Space.sm, padding: Space.base, paddingBottom: Space.sm, flexWrap: 'wrap' },
  search: {
    flex: 1, minWidth: 220, flexDirection: 'row', alignItems: 'center', gap: Space.sm, backgroundColor: Colors.bg,
    borderRadius: Radius.full, paddingHorizontal: Space.base, borderWidth: 1.5, borderColor: Colors.border,
  },
  searchInput: { flex: 1, paddingVertical: 10, ...Typography.bodySmall, color: Colors.text },
  chips: { paddingHorizontal: Space.base, paddingBottom: Space.sm, flexGrow: 0 },
  count: { ...Typography.bodySmall, ...Weight.medium, color: Colors.textMuted, paddingHorizontal: Space.base, paddingBottom: Space.sm },

  tr: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: Space.lg, paddingVertical: Space.md, borderTopWidth: 1, borderTopColor: Colors.borderSubtle, gap: Space.sm },
  trHover: { backgroundColor: Colors.bg },
  thead: { paddingVertical: Space.sm, backgroundColor: Colors.bgSubtle },
  th: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  // A number column set to the right keeps a gap before the next column's words.
  thRight: { textAlign: 'right', flex: 1, paddingRight: Space.lg },
  tdRight: { alignItems: 'flex-end', paddingRight: Space.lg },
  thText: { ...Typography.label, fontSize: 12, lineHeight: 16, color: Colors.text },
  td: { justifyContent: 'center' },
  cell: { ...Typography.bodySmall },
  cellStrong: { ...Typography.bodySmall, ...Weight.semibold },
  mName: { ...Typography.h3 },
  cellMuted: { ...Typography.caption, color: Colors.textMuted },
  flag: { ...Typography.caption, ...Weight.semibold, color: Colors.error, textDecorationLine: 'underline' },
  track: { height: 4, borderRadius: 2, backgroundColor: Colors.secondarySubtle, overflow: 'hidden', maxWidth: 140 },
  fill: { height: 4, backgroundColor: Colors.secondary, borderRadius: 2 },

  mCard: { borderWidth: 1, borderColor: Colors.borderSubtle, borderRadius: Radius.lg, padding: Space.base, gap: Space.sm, backgroundColor: Colors.bgCard },
  mHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Space.sm },
  mStats: { flexDirection: 'row', gap: Space.md },
  mStat: { flex: 1, gap: 2 },
  mLabel: { ...Typography.label },

  pageNav: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  pageOf: { ...Typography.caption, minWidth: 44, textAlign: 'center' },
  pageBtn: {
    width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bgCard,
  },
  pager: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: Space.sm,
    padding: Space.base, borderTopWidth: 1, borderTopColor: Colors.borderSubtle,
  },
  empty: { alignItems: 'center', padding: Space.xl, gap: Space.xs, backgroundColor: Colors.bgCard, borderRadius: Radius.lg },
  emptyTitle: { ...Typography.h3, textAlign: 'center', marginTop: Space.sm },
  emptyText: { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center', maxWidth: 420 },
}))
