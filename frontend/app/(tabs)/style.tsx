import { useState, useRef, useEffect, type ReactNode } from 'react'
import { View, Text, ScrollView, StyleSheet, Animated, Easing, Platform, useWindowDimensions } from 'react-native'
import { useRouter } from 'expo-router'
import { useProfileStore, photoKeyOf } from '../../lib/store'
import { fetchColorAnalysis, fetchStyleAnalysis } from '../../lib/api'
import { auth } from '../../lib/auth'
import { upsertProfile } from '../../lib/cloud'
import { imageToDataUri } from '../../lib/dataUri'
import { isFallback, isRetryable } from '../../lib/aiOutcome'
import { Colors, Typography, Space, Radius, Layout, Weight, Shadow, themed, useTheme } from '../../lib/theme'
import { EmptyState, Icon, Notice, PageHeader, PillButton, Title, FOOTER_PIN, useReducedMotion } from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { DotGrid, IconDisc, MistCard } from '../../components/CardArt'
import { ReportResult } from '../../components/ReportResult'
import { StyleProgress } from '../../components/StyleProgress'
import { swatchHex } from '../../lib/swatch'
import type { ColorSwatch, StyleReport } from '../../lib/types'

// Style tab (spec §3.4): one "Reveal my style" button on a cocoa band that runs
// across the page → a saved report read from the profile photo: the colour
// season on the band, colours to wear more of / skip (with why), then fits and
// silhouettes to wear / avoid, necklines, lengths and patterns, archetype +
// 3 outfit ideas, then up to 4 picks from the Atelier catalog (real products
// only: the server checks them). "Refresh my style" reruns it (e.g. after a new photo).

// The rings behind the button breathe slowly — the one ambient motion in the
// app, and still for anyone who asked their device for less motion.
function useBreathingShimmer() {
  const reduced = useReducedMotion()
  const anim = useRef(new Animated.Value(0.5)).current
  useEffect(() => {
    if (reduced) return
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: 3800, easing: Easing.inOut(Easing.sin), useNativeDriver: Platform.OS !== 'web' }),
        Animated.timing(anim, { toValue: 0, duration: 3800, easing: Easing.inOut(Easing.sin), useNativeDriver: Platform.OS !== 'web' }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [anim, reduced])
  return anim
}

/** Cards of equal width, `of` to a row. A short last row keeps the same card width. */
function TileRows({ of, items, children }: { of: number; items: ColorSwatch[]; children: (c: ColorSwatch) => ReactNode }) {
  const rows = Array.from({ length: Math.ceil(items.length / of) }, (_, r) => items.slice(r * of, r * of + of))
  return (
    <View style={{ gap: Space.sm }}>
      {rows.map((row, r) => (
        <View key={r} style={s.tiles}>
          {row.map((c) => <View key={c.name} style={{ flex: 1, minWidth: 0 }}>{children(c)}</View>)}
          {Array.from({ length: of - row.length }, (_, i) => <View key={`gap${i}`} style={{ flex: 1 }} />)}
        </View>
      ))}
    </View>
  )
}

/** Colours as tile cards (a block of the colour, its name, why it suits), three to a row on every screen. */
function ColourTiles({ colors }: { colors: ColorSwatch[] }) {
  useTheme()
  return (
    <TileRows of={3} items={shownColours(colors)}>
      {(c) => (
        <View style={s.tile} accessible accessibilityLabel={`${c.name}${c.why ? `. ${c.why}` : ''}`}>
          <View style={[s.tileBlock, { backgroundColor: swatchHex(c.hex) }]} />
          <Text style={s.tileName}>{c.name}</Text>
          {!!c.why && <Text style={s.tileWhy}>{c.why}</Text>}
        </View>
      )}
    </TileRows>
  )
}

/** A palette as chips: a dot and the name. A colour that says why has it written under the chips. */
function ColourChips({ colors }: { colors: ColorSwatch[] }) {
  useTheme()
  const list = shownColours(colors)
  return (
    <View style={{ gap: Space.sm }}>
      <View style={s.chips}>
        {list.map((c) => (
          <View key={c.name} style={s.chip}>
            <View style={[s.chipDot, { backgroundColor: swatchHex(c.hex) }]} />
            <Text style={s.chipName}>{c.name}</Text>
          </View>
        ))}
      </View>
      {list.filter((c) => c.why).map((c) => (
        <Text key={c.name} style={s.tileWhy}><Text style={s.chipName}>{c.name}</Text>  {c.why}</Text>
      ))}
    </View>
  )
}

/** Colours to leave out: small cards, two to a row, each swatch crossed off with an X. */
function SkipCards({ colors }: { colors: ColorSwatch[] }) {
  useTheme()
  return (
    <TileRows of={2} items={shownColours(colors)}>
      {(c) => (
        <View style={s.skip} accessible accessibilityLabel={`${c.name}${c.why ? `. ${c.why}` : ''}`}>
          <View style={[s.skipBlock, { backgroundColor: swatchHex(c.hex) }]}>
            <View style={s.skipX}><Icon name="close" size={12} color={Colors.text} /></View>
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={s.tileName}>{c.name}</Text>
            {!!c.why && <Text style={s.tileWhy}>{c.why}</Text>}
          </View>
        </View>
      )}
    </TileRows>
  )
}

/** A heading with its icon in a small circle (Wear more of these / Skip these). */
function GroupHead({ icon, tone, children }: { icon: 'check' | 'close'; tone: 'tint' | 'mist'; children: string }) {
  useTheme()
  return (
    <View style={s.groupHead}>
      <IconDisc icon={icon} tone={tone} size={28} />
      <Text style={s.groupTitle} accessibilityRole="header">{children}</Text>
    </View>
  )
}

function Bullets({ items }: { items?: string[] }) {
  useTheme()
  if (!items?.length) return null
  return (
    <View style={s.bulletList}>
      {items.map((it, i) => (
        <View key={i} style={s.bulletRow}>
          <View style={s.bulletDot} />
          <Text style={s.body}>{it}</Text>
        </View>
      ))}
    </View>
  )
}

/** One white report card: a small label, then an optional display heading. */
function ReportCard({ label, heading, children }: { label: string; heading?: string; children: React.ReactNode }) {
  useTheme()
  return (
    <View style={s.card}>
      <View style={{ gap: Space.xs }}>
        <Text style={s.cardLabel}>{label}</Text>
        {!!heading && <Title size="h2">{heading}</Title>}
      </View>
      {children}
    </View>
  )
}

/** The colours whose value can be drawn. */
const shownColours = (colors?: ColorSwatch[]) => (colors ?? []).filter((c) => swatchHex(c?.hex))

const LOADING_LINES = ['Reading your colouring…', 'Studying your proportions…', 'Building your palette…', 'Styling three looks…']

export default function StyleScreen() {
  useTheme()
  const { width } = useWindowDimensions()
  const gutter = Layout.gutter(width)
  const wide = width >= 900
  const profile = useProfileStore()
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [line, setLine] = useState(0)

  const breathe = useBreathingShimmer()
  const ringOpacity = breathe.interpolate({ inputRange: [0, 1], outputRange: [0.12, 0.30] })
  const ringScale   = breathe.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1.03] })

  useEffect(() => {
    if (!loading) { setLine(0); return }
    const t = setInterval(() => setLine((i) => (i + 1) % LOADING_LINES.length), 2400)
    return () => clearInterval(t)
  }, [loading])

  const report = profile.styleReport
  const hasPhoto = !!profile.photoUri
  // The report was read from another photo than the one on the profile now.
  const currentKey = photoKeyOf(profile.photoUri)
  const photoChanged = !!report?.photoKey && !!currentKey && report.photoKey !== currentKey

  const readPhoto = () => imageToDataUri(profile.photoUri!)

  async function styleMe() {
    if (!hasPhoto || loading) return
    setLoading(true)
    setError(null)
    try {
      const photoBase64 = await readPhoto()
      const [color, style] = await Promise.all([
        fetchColorAnalysis(photoBase64),
        fetchStyleAnalysis({ photoBase64, measurements: profile.measurements ?? undefined }),
      ])
      // A stand-in report (stylist unavailable) is never saved as the user's style.
      if (isFallback(color) || isFallback(style)) {
        setError(isRetryable(color) || isRetryable(style)
          ? 'The stylist is busy — please try again in a moment.'
          : 'Style analysis isn’t available right now — please try again later.')
        return
      }
      const next: StyleReport = { color, style, createdAt: new Date().toISOString(), photoKey: photoKeyOf(photoBase64) ?? undefined }
      profile.setStyleReport(next)
      const { data } = await auth.getSession()
      const user = data.session?.user
      if (user) {
        upsertProfile(user.id, user.email ?? '', { styleReport: next, colorAnalysis: color })
          .catch((e) => console.warn('[Atelier] style report save failed:', e))
      }
    } catch (e: any) {
      setError(e?.message ?? 'The analysis failed — please try again.')
    } finally {
      setLoading(false)
    }
  }

  const style = report?.style
  const color = report?.color
  const narrativeLines = style?.narrative?.split('\n').filter(Boolean) ?? []
  const hasDetails = !!(style && (style.necklines?.length || style.lengths?.length || style.patterns?.length))

  // The dots on the band: the first five colours to wear.
  const dots = [...shownColours(color?.flatteringColors), ...(style?.palettes ?? []).flatMap((p) => shownColours(p.colors))]
    .filter((c, i, all) => all.findIndex((x) => swatchHex(x.hex) === swatchHex(c.hex)) === i).slice(0, 5)
  const column = { width: '100%' as const, maxWidth: Layout.app + gutter * 2, alignSelf: 'center' as const, paddingHorizontal: gutter }

  const paragraph = !!color?.narrative && <MistCard><Text style={s.text}>{color.narrative}</Text></MistCard>
  const wear = color && (
    <View style={s.group}>
      <GroupHead icon="check" tone="tint">Wear more of these</GroupHead>
      <Text style={s.subLabel} accessibilityRole="header">Your palette</Text>
      <ColourTiles colors={color.flatteringColors} />
      {(style?.palettes ?? []).map((p) => (
        <View key={p.name} style={{ gap: Space.sm }}>
          <Text style={s.subLabel} accessibilityRole="header">{p.name}</Text>
          <ColourChips colors={p.colors} />
        </View>
      ))}
    </View>
  )
  const skip = !!color?.avoid?.length && (
    <View style={s.group}>
      <GroupHead icon="close" tone="mist">Skip these</GroupHead>
      <SkipCards colors={color.avoid} />
    </View>
  )

  return (
    <ScrollView style={{ flex: 1, backgroundColor: Colors.bg }} contentContainerStyle={{ flexGrow: 1, paddingBottom: Space.lg }}>
      <View style={[column, { paddingTop: Space.base, paddingBottom: Space.lg }]}>
        <PageHeader title="Reveal your style" subtitle="Colours, cuts and looks that suit you — read from your photo." />
      </View>

      {/* ── The cocoa band, edge to edge ── */}
      <View style={s.band}>
        <DotGrid color={Colors.dotOnDark} />
        <View style={[column, s.bandInner]}>
          {!hasPhoto ? (
            <EmptyState
              tone="dark" icon="profile" title="Add your photo first"
              body="Your Style report reads your colouring and proportions from a full-length photo."
              action={{ label: 'Add your photo', icon: 'takePhoto', onPress: () => router.navigate('/(tabs)/profile') }}
              style={{ minHeight: 380, justifyContent: 'center' }}
            />
          ) : loading ? (
            <StyleProgress lines={LOADING_LINES} step={line} style={!report && s.heroSize} />
          ) : !report ? (
            <View style={[s.hero, s.heroSize]}>
              <Animated.View style={[s.rings, { transform: [{ scale: ringScale }], pointerEvents: 'none' }]}>
                <Animated.View style={[s.ring, s.ring1, { opacity: ringOpacity }]} />
                <Animated.View style={[s.ring, s.ring2, { opacity: ringOpacity }]} />
                <Animated.View style={[s.ring, s.ring3, { opacity: ringOpacity }]} />
                <Animated.View style={[s.ring, s.ring4, { opacity: ringOpacity }]} />
              </Animated.View>
              <View style={s.btnBlock}>
                <Icon name="star" size={24} color={Colors.textOnDark} style={s.sparkTR} />
                <Icon name="star" size={18} color={Colors.textOnDark} style={s.sparkBL} />
                <PillButton label="Reveal my style" icon="style" variant="brand" size="lg" onPress={styleMe} style={s.revealBtn} />
              </View>
              {error && <Notice tone="error" text={error} style={s.notice} />}
            </View>
          ) : (
            <View style={s.season}>
              <View style={[s.seasonRow, wide && s.seasonRowWide]}>
                {color && (
                  <View style={{ gap: Space.sm, flexShrink: 1 }}>
                    <Text style={s.bandLabel}>YOUR COLOUR SEASON</Text>
                    <Text style={[s.seasonName, wide && s.seasonNameWide]} accessibilityRole="header">{color.season}</Text>
                    <View style={s.undertone}><Text style={s.undertoneText}>{color.undertone} undertone</Text></View>
                  </View>
                )}
                {dots.length > 0 && (
                  <View style={s.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    {dots.map((c, i) => <View key={c.name} style={[s.dot, { backgroundColor: swatchHex(c.hex), marginLeft: i ? -10 : 0 }]} />)}
                  </View>
                )}
              </View>
              {photoChanged && (
                <Notice tone="info" title="Refresh your Style report?"
                  text="Your photo has changed since this report was made. Refresh it to see what suits you in the new photo."
                  style={s.notice0} />
              )}
              <View style={[s.refresh, wide && s.refreshWide]}>
                <PillButton label="Refresh my style" icon="style" variant="brand" size="md" onPress={styleMe} />
                <Text style={s.reportDate}>
                  Free · doesn’t use credits · From {new Date(report.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                </Text>
              </View>
              {error && <Notice tone="error" text={error} />}
            </View>
          )}
        </View>
      </View>

      <View style={[column, { gap: Space.lg, paddingTop: Space.lg }]}>
      {color && (
        <View style={{ gap: Space.base }}>
          {wide ? (
            <View style={s.report}>
              <View style={{ flex: 1.35, minWidth: 0 }}>{wear}</View>
              <View style={{ flex: 1, minWidth: 0, gap: Space.lg }}>{paragraph}{skip}</View>
            </View>
          ) : <View style={{ gap: Space.lg }}>{paragraph}{wear}{skip}</View>}
          <ReportResult feature="color" />
        </View>
      )}

      {style && (
        <ReportCard label="STYLE GUIDE" heading={style.archetype}>
          {narrativeLines.map((l, i) => {
            const dash = l.indexOf(' — ')
            return (
              <View key={i} style={{ gap: 2 }}>
                {dash > -1 && <Text style={s.narrativeLabel}>{l.slice(0, dash)}</Text>}
                <Text style={s.body}>{dash > -1 ? l.slice(dash + 3) : l}</Text>
              </View>
            )
          })}
          <View style={s.divider} />
          <View style={s.twoCol}>
            <View style={s.col}>
              <Text style={s.sectionLabel}>WEAR</Text>
              <Bullets items={style.silhouettes} />
            </View>
            {!!style.silhouettesToAvoid?.length && (
              <View style={s.col}>
                <Text style={s.sectionLabel}>BEST AVOIDED</Text>
                <Bullets items={style.silhouettesToAvoid} />
              </View>
            )}
          </View>
          {hasDetails && (
            <>
              <View style={s.divider} />
              <View style={s.twoCol}>
                {!!style.necklines?.length && <View style={s.col}><Text style={s.sectionLabel}>NECKLINES</Text><Bullets items={style.necklines} /></View>}
                {!!style.lengths?.length && <View style={s.col}><Text style={s.sectionLabel}>LENGTHS</Text><Bullets items={style.lengths} /></View>}
                {!!style.patterns?.length && <View style={s.col}><Text style={s.sectionLabel}>PATTERNS</Text><Bullets items={style.patterns} /></View>}
              </View>
            </>
          )}
          <ReportResult feature="style" />
        </ReportCard>
      )}

      {!!style?.outfits?.length && (
        <ReportCard label="THREE LOOKS FOR YOU">
          <View style={s.outfitGrid}>
            {style.outfits.slice(0, 3).map((o, i) => (
              <View key={i} style={s.outfit}>
                <Title size="h2">{o.name}</Title>
                <Text style={s.bodySmall}>{o.pieces}</Text>
              </View>
            ))}
          </View>
        </ReportCard>
      )}

      {!!style?.picks?.length && (
        <ReportCard label="PICKED FOR YOU" heading="From the Atelier collection">
          <View style={s.outfitGrid}>
            {style.picks.map((p) => (
              <View key={p.id} style={s.outfit} accessible
                accessibilityLabel={`${p.name}, ${p.category}${p.color ? `, in ${p.color}` : ''}${p.why ? `. ${p.why}` : ''}`}>
                <Text style={s.pickMeta}>{p.category}{p.color ? ` · ${p.color}` : ''}</Text>
                <Text style={s.pickName}>{p.name}</Text>
                {!!p.why && <Text style={s.bodySmall}>{p.why}</Text>}
              </View>
            ))}
          </View>
        </ReportCard>
      )}
      </View>
      <View style={[column, s.footer, FOOTER_PIN]}><LegalFooter links={false} /></View>
    </ScrollView>
  )
}

const s = themed(() => StyleSheet.create({
  footer: { paddingTop: Space.xl },
  band: { backgroundColor: Colors.bgDark, overflow: 'hidden' },
  bandInner: { paddingVertical: Space.lg },
  season: { gap: Space.lg },
  seasonRow: { gap: Space.lg },
  seasonRowWide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  bandLabel: { ...Typography.label, color: Colors.textOnDarkMuted },
  seasonName: { ...Typography.h1, fontSize: 40, lineHeight: 47, letterSpacing: -0.6, color: Colors.textOnDark },
  seasonNameWide: { fontSize: 46, lineHeight: 54 },
  undertone: { alignSelf: 'flex-start', paddingHorizontal: Space.md, paddingVertical: 5, borderRadius: Radius.full, backgroundColor: 'rgba(255,255,255,0.14)' },
  undertoneText: { ...Typography.bodySmall, color: Colors.textOnDark, textTransform: 'capitalize' },
  dots: { flexDirection: 'row' },
  // The ring is the band's own colour, so each circle cuts into the one before it.
  dot: { width: 52, height: 52, borderRadius: 26, borderWidth: 3, borderColor: Colors.bgDark },
  refresh: { alignItems: 'flex-start', gap: Space.md },
  refreshWide: { flexDirection: 'row', alignItems: 'center' },

  heroSize: { minHeight: 440 },
  hero:  { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  rings: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  ring:  { position: 'absolute', borderWidth: 1.5, borderColor: Colors.primary, borderRadius: 9999 },
  ring1: { width: 200, height: 200 },
  ring2: { width: 290, height: 290, opacity: 0.8 },
  ring3: { width: 380, height: 380, opacity: 0.6 },
  ring4: { width: 470, height: 470, opacity: 0.4 },
  btnBlock:  { position: 'relative', alignItems: 'center' },
  revealBtn: { minWidth: 260, ...Shadow.pop },
  sparkTR:   { position: 'absolute', top: -26, right: -20 },
  sparkBL:   { position: 'absolute', bottom: -22, left: -18 },
  notice:      { marginTop: Space.lg, alignSelf: 'stretch' },
  notice0:     { alignSelf: 'stretch' },

  reportDate: { ...Typography.caption, color: Colors.textOnDarkMuted },

  card:      { backgroundColor: Colors.bgCard, borderRadius: Radius.xl, borderWidth: 1, borderColor: Colors.border, padding: Space.lg, gap: Space.base },
  cardLabel: { ...Typography.label, color: Colors.text },
  text:      { ...Typography.body },
  body:      { ...Typography.body, flex: 1 },
  bodySmall: { ...Typography.bodySmall, color: Colors.textMuted },
  sectionLabel:   { ...Typography.label, fontSize: 13, lineHeight: 18, letterSpacing: 1.4, color: Colors.text, marginTop: Space.sm },
  report:     { flexDirection: 'row', alignItems: 'flex-start', gap: Space.lg },
  group:      { gap: Space.md },
  groupHead:  { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  groupTitle: { ...Typography.h3, fontSize: 18 },
  subLabel:   { ...Typography.body, ...Weight.semibold, color: Colors.textMuted, textTransform: 'capitalize' },
  narrativeLabel: { ...Typography.label, color: Colors.accentInk },
  divider:   { height: 1.5, backgroundColor: Colors.primary, opacity: 0.6, marginVertical: Space.xs },

  tiles:     { flexDirection: 'row', gap: Space.sm },
  tile:      { flexGrow: 1, gap: 6, padding: 7, paddingBottom: Space.md, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bgCard },
  tileBlock: { height: 72, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.dot, marginBottom: 2 },
  tileName:  { ...Typography.bodySmall, ...Weight.semibold, lineHeight: 18, paddingHorizontal: 3 },
  tileWhy:   { ...Typography.caption, paddingHorizontal: 3 },
  chips:     { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  chip:      { flexDirection: 'row', alignItems: 'center', gap: Space.sm, minHeight: 38, paddingLeft: Space.sm, paddingRight: 14, borderRadius: Radius.full, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bgCard },
  chipDot:   { width: 22, height: 22, borderRadius: 11, borderWidth: 1, borderColor: Colors.dot },
  chipName:  { ...Typography.bodySmall, ...Weight.semibold },
  skip:      { flexGrow: 1, flexDirection: 'row', gap: Space.md, padding: Space.md, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bgCard },
  skipBlock: { width: 40, height: 40, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.dot },
  skipX: {
    position: 'absolute', top: -7, right: -9, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.bgCard, borderWidth: 1, borderColor: Colors.text,
  },

  bulletList: { gap: Space.sm },
  bulletRow:  { flexDirection: 'row', alignItems: 'flex-start', gap: Space.md },
  bulletDot:  { width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.primary, marginTop: 9 },

  twoCol: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.lg },
  col:    { flexBasis: 220, flexGrow: 1, flexShrink: 1, minWidth: 0, gap: Space.sm },

  outfitGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.md },
  outfit:     { flexBasis: 180, flexGrow: 1, backgroundColor: Colors.bgSubtle, borderRadius: Radius.lg, padding: Space.base, gap: Space.xs },
  pickMeta:   { ...Typography.label, color: Colors.accentInk },
  pickName:   { ...Typography.h3, color: Colors.text },
}))
