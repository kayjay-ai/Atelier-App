import { useMemo, useState } from 'react'
import { View, Text, FlatList, Image, Pressable, ScrollView, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import { EmptyState, Icon, Initials, PillButton, SearchField, Sheet, Skeleton, hoverProps } from '../../lib/ui'
import { timeAgo, phoneMatches, SEARCH_INPUT_PROPS } from '../../lib/b2b'
import type { CustomerFolder } from '../../lib/types'

// "Which customer?" sheet (spec §2.6): folders newest first, with search, so the
// most recent walk-in is always at the top.
export function CustomerPicker({
  visible, folders, loading, onPick, onNewCustomer, onClose,
}: {
  visible: boolean
  folders: CustomerFolder[]
  loading: boolean
  onPick: (folder: CustomerFolder) => void
  onNewCustomer: () => void
  onClose: () => void
}) {
  useTheme()
  const [query, setQuery] = useState('')
  const shown = useSearch(folders, query)

  return (
    <Sheet visible={visible} title="Which customer?" onClose={onClose}>
      {loading ? (
        <View style={{ gap: Space.sm }}>{[0, 1, 2].map((i) => <Skeleton key={i} height={64} radius={Radius.md} />)}</View>
      ) : folders.length === 0 ? (
        <EmptyState icon="newCustomer" title="Create a customer first" body="Every try-on is saved into a customer’s folder."
          action={{ label: 'New customer', icon: 'newCustomer', onPress: onNewCustomer }} style={{ paddingVertical: Space.lg }} />
      ) : (
        <>
          <SearchField value={query} onChangeText={setQuery} placeholder="Search name or phone" tone="light" {...SEARCH_INPUT_PROPS} />
          <FlatList
            data={shown}
            keyExtractor={(f) => f.id}
            style={{ flexGrow: 0 }}
            ListEmptyComponent={<Text style={s.noMatch}>No customer matches “{query}”.</Text>}
            renderItem={({ item }) => (
              <Pressable
                style={(st: any) => [s.row, st.hovered && { backgroundColor: Colors.bgSubtle }]} {...hoverProps('own')} onPress={() => onPick(item)}
                accessibilityRole="button" accessibilityLabel={`Choose ${item.customerName}`}
              >
                {item.photoUrl
                  ? <Image source={{ uri: item.photoUrl }} style={s.thumb} />
                  : <View style={[s.thumb, s.thumbEmpty]}><Initials name={item.customerName} size={18} /></View>}
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={s.name} numberOfLines={1}>{item.customerName}</Text>
                  <Text style={[s.meta, !item.photoUrl && { color: Colors.warning }]}>
                    {timeAgo(item.createdAt)}{item.photoUrl ? '' : ' · no photo yet'}
                  </Text>
                </View>
                <Icon name="chevron" size={20} color={Colors.textMuted} />
              </Pressable>
            )}
          />
          <PillButton label="New customer" icon="plus" variant="outline" size="md" onPress={onNewCustomer} />
        </>
      )}
    </Sheet>
  )
}

function useSearch(folders: CustomerFolder[], query: string) {
  return useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return folders
    return folders.filter((f) => f.customerName.toLowerCase().includes(q) || phoneMatches(f.phone, q))
  }, [folders, query])
}

/** Past this many customers the inline list gets a search box. */
const SEARCH_FROM = 6
/** Up to this many, the wide layout’s box is only as tall as the list, so “New customer” stays right under it. */
export const FEW_CUSTOMERS = 4

/**
 * The customer list laid out on the page itself, in the customer slot of the
 * try-on card once a garment is up: one tap picks the customer, no sheet to
 * open first. Newest first, with search when the list is long.
 */
export function CustomerListInline({ folders, loading, onPick, onNewCustomer, disabled, fit = false, style }: {
  folders: CustomerFolder[]
  loading: boolean
  onPick: (folder: CustomerFolder) => void
  onNewCustomer: () => void
  disabled?: boolean
  /** On a phone, or with few customers: as tall as the customers in it, up to a limit where the list scrolls, instead of the picture-sized box (3:4). */
  fit?: boolean
  style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const [query, setQuery] = useState('')
  const shown = useSearch(folders, query)
  const box = [s.inline, fit ? s.inlineFit : s.inlinePicture, style]

  if (loading) {
    return (
      <View style={[box, { padding: Space.sm, gap: Space.sm }]}>
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} height={56} radius={Radius.md} />)}
      </View>
    )
  }
  if (folders.length === 0) {
    return (
      <View style={[box, s.inlineEmpty, fit && { paddingVertical: Space.lg }]}>
        <Icon name="newCustomer" size={28} color={Colors.primaryDark} />
        <Text style={s.emptyText}>No customers yet. Every try-on is saved into a customer’s folder.</Text>
        <PillButton label="New customer" icon="plus" size="sm" onPress={onNewCustomer} />
      </View>
    )
  }
  return (
    <View style={box}>
      {folders.length >= SEARCH_FROM && (
        <View style={s.inlineSearch}>
          <SearchField value={query} onChangeText={setQuery} placeholder="Search name or phone" tone="light" {...SEARCH_INPUT_PROPS} />
        </View>
      )}
      <ScrollView style={fit ? s.listFit : { flex: 1 }} contentContainerStyle={s.inlineList} nestedScrollEnabled keyboardShouldPersistTaps="handled">
        {shown.length === 0 && <Text style={s.noMatch}>No customer matches “{query}”.</Text>}
        {shown.map((item) => (
          <Pressable
            key={item.id}
            disabled={disabled}
            style={(st: any) => [s.inlineRow, st.hovered && { backgroundColor: Colors.bgSubtle }]} {...hoverProps('own')}
            onPress={() => onPick(item)}
            accessibilityRole="button" accessibilityLabel={`Choose ${item.customerName}`}
          >
            {item.photoUrl
              ? <Image source={{ uri: item.photoUrl }} style={s.inlineThumb} />
              : <View style={[s.inlineThumb, s.thumbEmpty]}><Initials name={item.customerName} size={14} /></View>}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.inlineName} numberOfLines={1}>{item.customerName}</Text>
              <Text style={[s.meta, !item.photoUrl && { color: Colors.warning }]} numberOfLines={1}>
                {timeAgo(item.createdAt)}{item.photoUrl ? '' : ' · no photo yet'}
              </Text>
            </View>
          </Pressable>
        ))}
      </ScrollView>
      <Pressable
        style={(st: any) => [s.inlineNew, st.hovered && { backgroundColor: Colors.primarySubtle }]} {...hoverProps('own')}
        onPress={onNewCustomer} accessibilityRole="button" accessibilityLabel="New customer"
      >
        <Icon name="plus" size={16} color={Colors.secondary} />
        <Text style={s.inlineNewText}>New customer</Text>
      </Pressable>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  inline: {
    width: '100%', borderRadius: Radius.lg, overflow: 'hidden',
    borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bgCard,
  },
  inlinePicture: { aspectRatio: 3 / 4 },
  inlineFit: { maxHeight: 320 },
  listFit: { flexGrow: 0, flexShrink: 1 },
  inlineEmpty: { alignItems: 'center', justifyContent: 'center', gap: Space.md, padding: Space.base },
  emptyText: { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center' },
  inlineSearch: { padding: Space.sm, paddingBottom: 0 },
  inlineList: { padding: Space.xs },
  inlineRow: {
    flexDirection: 'row', alignItems: 'center', gap: Space.sm, paddingVertical: Space.xs, paddingHorizontal: Space.sm,
    borderRadius: Radius.md,
  },
  inlineThumb: { width: 40, height: 54, borderRadius: Radius.sm, backgroundColor: Colors.bgSubtle },
  inlineName: { ...Typography.body, ...Weight.semibold, color: Colors.text },
  inlineNew: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Space.xs,
    paddingVertical: Space.md, borderTopWidth: 1, borderTopColor: Colors.borderSubtle,
  },
  inlineNewText: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingVertical: Space.sm, paddingHorizontal: Space.sm,
    borderRadius: Radius.md,
  },
  thumb: { width: 48, height: 64, borderRadius: Radius.sm, backgroundColor: Colors.bgSubtle },
  thumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  name: { ...Typography.body, ...Weight.semibold },
  meta: { ...Typography.caption },
  noMatch: { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center', paddingVertical: Space.lg },
}))
