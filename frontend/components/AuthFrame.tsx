import { ReactNode, useEffect, useRef } from 'react'
import {
  View, Text, ScrollView, KeyboardAvoidingView, Platform, StyleSheet, Animated, Easing, useWindowDimensions,
} from 'react-native'
import { say } from '../lib/wording'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Colors, Typography, Space, Layout, themed, useTheme } from '../lib/theme'
import { Title, noWidow, useDesktopLayout } from '../lib/ui'
import { LegalFooter } from './LegalFooter'
import { BrandLockup } from './BrandLockup'
import { ThemeButton } from './AppearanceCard'
import { AuthStage } from './AuthStage'
import { DotGrid } from './CardArt'

// The frame of every sign-in page (sign in, owner sign-in /
// activation / reset, store invite). Phones and tablets (the apps, and any
// touch browser, iPads included): only the sign-in itself — the company
// lockup and the light / dark button over one centred column, no drawing.
// A computer's browser from Layout.desktop wide (useDesktopLayout): split in two —
// the lockup on the left, the form on the right. For shoppers the left half
// has a light dot grid, a moving line drawing (AuthStage) and a line of text;
// owners keep the drawing and the line; a store's is plain white with the logo
// only. The light / dark button sits at the top right in both. The legal links
// sit under the form, at the bottom of the page.

const STAGE = {
  personal: {
    title: 'See it on you',
    line: 'Virtual try-on, size guidance and a second opinion on any piece you find.',
  },
  company: null,
  owner: {
    title: 'Every store, one view',
    line: say('Invite your stores, share credits, and follow devices and try-ons in one place.', 'Invite your stores, share credits, and follow devices, try-ons and payments in one place.'),
  },
} as const

/** The stage's words, faded in again when they change. */
function StageCopy({ title, line, dark }: { title: string; line: string; dark: boolean }) {
  const v = useRef(new Animated.Value(0)).current
  useEffect(() => {
    v.setValue(0)
    Animated.timing(v, { toValue: 1, duration: 600, easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== 'web' }).start()
  }, [title, v])
  return (
    <Animated.View style={[s.stageCopy, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}>
      <Title tone={dark ? 'light' : 'dark'}>{title}</Title>
      <Text style={[s.stageLine, { color: dark ? Colors.textOnDarkMuted : Colors.text }]}>{noWidow(line)}</Text>
    </Animated.View>
  )
}

export function AuthFrame({ title, subtitle, children, top, audience = 'personal' }: {
  title?: string; subtitle?: string; children: ReactNode; top?: ReactNode; audience?: keyof typeof STAGE
}) {
  const { dark } = useTheme()
  const { width, height } = useWindowDimensions()
  const desktop = useDesktopLayout()
  const gutter = Layout.gutter(width)

  const form = (
    <View style={[s.column, desktop && s.columnCentred]}>
      {!desktop && (
        <View style={s.brand}>
          <BrandLockup size="sm" />
          <ThemeButton />
        </View>
      )}
      {top}
      {!!title && <Title size="h1" style={s.title}>{title}</Title>}
      {!!subtitle && <Text style={s.subtitle}>{noWidow(subtitle)}</Text>}
      {children}
    </View>
  )

  const scroller = (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        contentContainerStyle={[s.scroll, { paddingHorizontal: gutter }, desktop && { minHeight: height }]}
        keyboardShouldPersistTaps="handled"
      >
        {form}
        <View style={[s.footer, !desktop && s.footerPushed]}><LegalFooter compact business={audience !== 'personal'} /></View>
      </ScrollView>
    </KeyboardAvoidingView>
  )

  if (!desktop) return <SafeAreaView style={s.safe}>{scroller}</SafeAreaView>

  const stage = STAGE[audience]
  // The form's half (s.formSide) and the empty band between its edge and the
  // centred form: the drawing's notes may reach into it.
  const formSide = Math.max(FORM_SIDE_MIN, width / 2)
  const overhang = Math.max(0, (formSide - Math.min(FORM_W, formSide - gutter * 2)) / 2 - 56)
  return (
    <View style={s.split}>
      <View style={s.stage}>
        {audience === 'personal' && <DotGrid gap={12} />}
        {audience !== 'company' && <AuthStage audience={audience} overhang={overhang} />}
        <View style={s.stageInner} pointerEvents="box-none">
          <BrandLockup tone={dark ? 'light' : 'ink'} />
          {stage && <StageCopy title={stage.title} line={stage.line} dark={dark} />}
        </View>
      </View>
      <View style={s.formSide}>
        {scroller}
        <ThemeButton style={s.themeButton} />
      </View>
    </View>
  )
}

const FORM_W = 420
const FORM_SIDE_MIN = 460

const s = themed(() => StyleSheet.create({
  safe:   { flex: 1, backgroundColor: Colors.bg },
  scroll: { flexGrow: 1, paddingTop: Space.xl, paddingBottom: Space.lg },
  column: { width: '100%', maxWidth: FORM_W, alignSelf: 'center' },
  // Computers: the form centred in the window, the footer at its bottom edge.
  columnCentred: { marginVertical: 'auto' },
  footer: { width: '100%', maxWidth: 420, alignSelf: 'center', paddingTop: Space.xxl },
  // Phones and tablets: the form starts at the top, the footer is pushed to the bottom.
  footerPushed: { marginTop: 'auto' },
  brand:  { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: Space.base, marginBottom: Space.xl },
  title:  { marginTop: Space.lg, marginBottom: Space.sm },
  subtitle: { ...Typography.body, color: Colors.textMuted, marginBottom: Space.xs },

  split: { flex: 1, flexDirection: 'row', backgroundColor: Colors.bg },
  // The light that follows the mouse may spill over the middle. Half the window
  // at any width, so on big screens the drawing grows towards the middle.
  stage: { flex: 1, overflow: 'visible', zIndex: 0 },
  stageInner: { flex: 1, justifyContent: 'space-between', padding: Space.xxl },
  stageCopy: { gap: Space.base, maxWidth: 460 },
  stageLine: { ...Typography.body },
  formSide: { flex: 1, minWidth: FORM_SIDE_MIN, zIndex: 1 },
  themeButton: { position: 'absolute', top: Space.lg, right: Space.lg },
}))
