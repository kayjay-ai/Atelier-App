import { Fragment, useRef, useState } from 'react'
import {
  View, Text, ScrollView, Pressable, StyleSheet, Platform, useWindowDimensions,
  type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type TextStyle,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Link, router } from 'expo-router'
import Head from 'expo-router/head'
import { Colors, Typography, Space, Radius, Layout, Weight, themed, useTheme } from '../lib/theme'
import { Tag, TextLink, Title, hoverProps, HomeLink } from '../lib/ui'
import { BrandLockup } from './BrandLockup'
import { composeEmail } from '../lib/emailChooser'
import { COMPANY, LEGAL_PATHS, PRIVACY_POLICY, type LegalBlock, type LegalDoc } from '../lib/legal'
import { LegalFooter } from './LegalFooter'

// A legal document page (/privacy, /data-protection), laid out the way large
// sites set their policies: the title and dates, a table of contents, the text
// in one comfortable reading column, then the footer.
//
//   Computer or tablet in landscape (≥ 1000 wide): the contents sit in a
//     column on the left (it stays in view while reading, on the web).
//   Tablet in portrait and phones: the contents are a card above the text.
//   Tables are a grid when the text column has room (tablets and up) and one
//     card per row on phones, where three columns would be too narrow to read.
//
// Public: no sign-in, so the links work for app-store reviewers and people
// who aren't customers.

const web = Platform.OS === 'web'
const TWO_COLUMNS = 1000
const NAV_WIDTH = 240
const TABLE_MIN = 560

// ─── Inline text: **bold**, [label](/path), emails ───────────────────────────
const TOKEN = /(\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\)|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/g

function Rich({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  useTheme()
  const parts = text.split(TOKEN).filter(Boolean)
  return (
    <Text style={style}>
      {parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return <Text key={i} style={Weight.semibold}>{part.slice(2, -2)}</Text>
        }
        const route = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
        if (route) return <Link key={i} href={route[2] as any} style={r.link}>{route[1]}</Link>
        if (/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(part)) {
          return (
            <Text key={i} style={r.link} accessibilityRole="link" accessibilityLabel={`Email ${part}`}
              onPress={() => composeEmail({ to: part, subject: 'Atelier privacy request' })}>{part}</Text>
          )
        }
        return <Fragment key={i}>{part}</Fragment>
      })}
    </Text>
  )
}

// ─── Blocks ──────────────────────────────────────────────────────────────────
function Block({ block, grid }: { block: LegalBlock; grid: boolean }) {
  useTheme()
  if (block.kind === 'p') return <Rich text={block.text} style={r.p} />
  if (block.kind === 'h') return <Text style={r.h} accessibilityRole="header">{block.text}</Text>
  if (block.kind === 'list') {
    return (
      <View style={r.list}>
        {block.items.map((item, i) => (
          <View key={i} style={r.item}>
            <View style={r.bullet} />
            <Rich text={item} style={[r.p, { flex: 1 }]} />
          </View>
        ))}
      </View>
    )
  }
  return grid ? <GridTable columns={block.columns} rows={block.rows} /> : <CardTable columns={block.columns} rows={block.rows} />
}

/** Tablets and computers: a real table. The first column names the row. */
function GridTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  useTheme()
  const flex = columns.length === 2 ? [1, 1.7] : [0.9, 1.2, 1.4]
  return (
    <View style={t.table}>
      <View style={[t.row, t.head]}>
        {columns.map((c, i) => <Text key={c} style={[t.headText, { flex: flex[i] ?? 1 }]}>{c.toUpperCase()}</Text>)}
      </View>
      {rows.map((row, ri) => (
        <View key={ri} style={[t.row, t.border]}>
          {row.map((cell, ci) => (
            <Rich key={ci} text={cell} style={[t.cell, ci === 0 && Weight.semibold, { flex: flex[ci] ?? 1 }]} />
          ))}
        </View>
      ))}
    </View>
  )
}

/** Phones: one card per row, each value under its column's name. */
function CardTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  useTheme()
  return (
    <View style={{ gap: Space.sm }}>
      {rows.map((row, ri) => (
        <View key={ri} style={t.card}>
          <Rich text={row[0]} style={t.cardTitle} />
          {row.slice(1).map((cell, ci) => (
            <View key={ci} style={{ gap: 2 }}>
              <Text style={t.cardLabel}>{columns[ci + 1].toUpperCase()}</Text>
              <Rich text={cell} style={t.cardValue} />
            </View>
          ))}
        </View>
      ))}
    </View>
  )
}

// ─── The page ────────────────────────────────────────────────────────────────
export function LegalDocument({ doc }: { doc: LegalDoc }) {
  useTheme()
  const { width } = useWindowDimensions()
  const gutter = Layout.gutter(width)
  const twoCol = width >= TWO_COLUMNS
  const textWidth = twoCol
    ? Math.min(Layout.reading, width - gutter * 2 - NAV_WIDTH - Space.xxl)
    : Math.min(Layout.reading, width - gutter * 2)
  const grid = textWidth >= TABLE_MIN

  const scroll = useRef<ScrollView>(null)
  // Where each section starts, for the contents links: the body's offset in
  // the page plus the section's offset in the body.
  const bodyTop = useRef(0)
  const sectionTop = useRef<Record<string, number>>({})
  const [active, setActive] = useState(doc.sections[0]?.id)

  const goTo = (id: string) => {
    const y = sectionTop.current[id]
    if (y == null) return
    setActive(id)
    scroll.current?.scrollTo({ y: Math.max(0, bodyTop.current + y - Space.base), animated: true })
  }

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = e.nativeEvent.contentOffset.y + 120
    let current = doc.sections[0]?.id
    for (const s of doc.sections) {
      const top = sectionTop.current[s.id]
      if (top != null && bodyTop.current + top <= y) current = s.id
    }
    if (current !== active) setActive(current)
  }

  const canGoBack = router.canGoBack()
  // The Data Protection Terms are for businesses only: they link to the Privacy
  // Policy, but the Privacy Policy (read by shoppers too) doesn't link to them.
  const business = doc.path === LEGAL_PATHS.dataProtection
  // Every other page (the Data Protection Terms, /delete-account) links back to the Privacy Policy.
  const others = doc.path === LEGAL_PATHS.privacy ? [] : [PRIVACY_POLICY]

  const contents = (
    <View style={{ gap: 2 }}>
      {doc.sections.map((s, i) => {
        const on = twoCol && s.id === active
        return (
          <Pressable key={s.id} onPress={() => goTo(s.id)} accessibilityRole="link"
            style={(st: any) => [n.item, on && n.itemOn, st.hovered && !on && n.itemHover]} {...hoverProps('own')}>
            <Text style={[n.num, on && { color: Colors.text }]}>{String(i + 1).padStart(2, '0')}</Text>
            <Text style={[n.itemText, on && n.itemTextOn]}>{s.title}</Text>
          </Pressable>
        )
      })}
    </View>
  )

  const related = (
    <View style={{ gap: Space.xs }}>
      {others.map((d) => (
        <Link key={d.path} href={d.path as any} style={n.related}>{d.linkLabel} →</Link>
      ))}
    </View>
  )

  const hero = (
    <View style={h.wrap}>
      <Text style={h.audience}>{doc.audience.toUpperCase()}</Text>
      <Title>{doc.title}</Title>
      <View style={h.meta}>
        <Tag label={`Effective ${doc.effective}`} />
        {!!doc.version && <Tag label={`Version ${doc.version}`} />}
      </View>
      <Text style={h.by}>Issued by {COMPANY.legalName}</Text>
    </View>
  )

  const body = (
    <View style={{ gap: Space.xl }}>
      {doc.intro.length > 0 && <View style={s.blocks}>{doc.intro.map((b, i) => <Block key={i} block={b} grid={grid} />)}</View>}
      {doc.sections.map((sec, i) => (
        <View key={sec.id} nativeID={sec.id} style={[s.section, i > 0 || doc.intro.length > 0 ? s.sectionRule : null]}
          onLayout={(e) => { sectionTop.current[sec.id] = e.nativeEvent.layout.y }}>
          <Title size="h2">{sec.title}</Title>
          <View style={s.blocks}>{sec.blocks.map((b, j) => <Block key={j} block={b} grid={grid} />)}</View>
        </View>
      ))}
    </View>
  )

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={s.safe}>
      <Head>
        <title>{`${doc.linkLabel} · Atelier`}</title>
        <meta name="description" content={doc.description} />
      </Head>

      <View style={[s.bar, { paddingHorizontal: gutter }]}>
        <HomeLink home="/auth" label="Open Atelier"><BrandLockup size="bar" /></HomeLink>
        <TextLink
          label={canGoBack ? 'Back' : 'Open Atelier'} icon={canGoBack ? 'back' : undefined}
          onPress={() => (canGoBack ? router.back() : router.replace('/auth'))}
        />
      </View>

      <ScrollView ref={scroll} style={{ flex: 1 }} onScroll={onScroll} scrollEventThrottle={64}
        contentContainerStyle={[s.scroll, { paddingHorizontal: gutter }]}>
        <View style={[s.frame, { maxWidth: twoCol ? NAV_WIDTH + Space.xxl + Layout.reading : Layout.reading }]}>
          {twoCol ? (
            <View style={s.columns} onLayout={(e) => { bodyTop.current = e.nativeEvent.layout.y }}>
              {/* position: sticky keeps the contents in view while reading (web). */}
              <View style={[n.side, web && ({ position: 'sticky', top: Space.lg } as any)]}>
                <Text style={n.label}>ON THIS PAGE</Text>
                {contents}
                {others.length > 0 && (
                  <>
                    <View style={n.sideRule} />
                    <Text style={n.label}>ALSO SEE</Text>
                    {related}
                  </>
                )}
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: Space.xl }}>
                {hero}
                {body}
              </View>
            </View>
          ) : (
            <View style={{ gap: Space.xl }}>
              {hero}
              <View style={n.card}>
                <Text style={n.label}>CONTENTS</Text>
                {contents}
                {others.length > 0 && (
                  <>
                    <View style={n.cardRule} />
                    {related}
                  </>
                )}
              </View>
              <View onLayout={(e) => { bodyTop.current = e.nativeEvent.layout.y }}>{body}</View>
            </View>
          )}

          <LegalFooter business={business} style={{ marginTop: Space.xxl }} />
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

// ─── Styles ──────────────────────────────────────────────────────────────────
const r = themed(() => StyleSheet.create({
  p: { ...Typography.body, lineHeight: 25, color: Colors.text },
  h: { ...Typography.h3, color: Colors.text, marginTop: Space.sm },
  link: { ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline' },
  list: { gap: Space.sm },
  item: { flexDirection: 'row', gap: Space.md, paddingLeft: Space.xs },
  bullet: { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.primary, marginTop: 10 },
}))

const t = themed(() => StyleSheet.create({
  table: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.lg, overflow: 'hidden', backgroundColor: Colors.bgCard },
  row: { flexDirection: 'row', gap: Space.base, paddingHorizontal: Space.base, paddingVertical: Space.md },
  head: { backgroundColor: Colors.bgSubtle },
  border: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle },
  headText: { ...Typography.label },
  cell: { ...Typography.bodySmall, lineHeight: 21, color: Colors.text },
  card: { backgroundColor: Colors.bgCard, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.borderSubtle, padding: Space.base, gap: Space.sm },
  cardTitle: { ...Typography.h3 },
  cardLabel: { ...Typography.label },
  cardValue: { ...Typography.bodySmall, lineHeight: 21, color: Colors.text },
}))

const h = themed(() => StyleSheet.create({
  wrap: { gap: Space.md },
  audience: { ...Typography.label, color: Colors.accentInk },
  meta: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  by: { ...Typography.bodySmall, color: Colors.textMuted },
}))

const n = themed(() => StyleSheet.create({
  side: { width: NAV_WIDTH, gap: Space.sm, alignSelf: 'flex-start', paddingTop: Space.xs },
  label: { ...Typography.label, marginBottom: Space.xs },
  item: { flexDirection: 'row', gap: Space.md, paddingVertical: Space.sm, paddingHorizontal: Space.md, borderRadius: Radius.md, alignItems: 'baseline' },
  itemOn: { backgroundColor: Colors.primarySubtle },
  itemHover: { backgroundColor: Colors.bgSubtle },
  num: { ...Typography.caption, fontVariant: ['tabular-nums'], color: Colors.textMuted },
  itemText: { ...Typography.bodySmall, flex: 1, color: Colors.textMuted },
  itemTextOn: { ...Weight.semibold, color: Colors.text },
  sideRule: { height: 1, backgroundColor: Colors.borderSubtle, marginVertical: Space.md },
  related: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary, paddingVertical: Space.xs },
  card: { backgroundColor: Colors.bgSubtle, borderRadius: Radius.lg, padding: Space.base, gap: Space.xs },
  cardRule: { height: 1, backgroundColor: Colors.border, marginVertical: Space.sm },
}))

const s = themed(() => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bg },
  bar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.md,
    paddingVertical: Space.md, borderBottomWidth: 1, borderBottomColor: Colors.borderSubtle, backgroundColor: Colors.bg,
  },
  scroll: { paddingTop: Space.xl, paddingBottom: Space.xl },
  frame: { width: '100%', alignSelf: 'center' },
  columns: { flexDirection: 'row', gap: Space.xxl, alignItems: 'flex-start' },
  section: { gap: Space.base },
  sectionRule: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle, paddingTop: Space.xl },
  blocks: { gap: Space.base },
}))

