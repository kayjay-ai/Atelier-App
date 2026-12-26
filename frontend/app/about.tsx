import { useEffect, useState } from 'react'
import { View, Text, Image, ScrollView, StyleSheet, useWindowDimensions } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Link, router } from 'expo-router'
import Head from 'expo-router/head'
import { Colors, Typography, Space, Radius, Layout, Weight, themed, useTheme } from '../lib/theme'
import { Card, HomeLink, Icon, PillButton, Title, FOOTER_PIN, noWidow, type IconName } from '../lib/ui'
import { BrandLockup } from '../components/BrandLockup'
import { IconDisc } from '../components/CardArt'
import { LegalFooter } from '../components/LegalFooter'
import { COMPANY, LEGAL_PATHS } from '../lib/legal'

// /about: what NexoQuasar Atelier is, for people who aren't signed in. It is the
// "application home page" in Google Auth Platform → Branding, and Google checks
// it before it shows our name on "Continue with Google". Keep:
//   • APP_NAME the same as the app name typed there;
//   • the page public and more than a sign-in form;
//   • a plain link to the privacy policy, and what we take from Google.
const APP_NAME = 'NexoQuasar Atelier'
const SUMMARY = `${APP_NAME} is a virtual try-on and style app. Add your photo and a picture of a piece of clothing, and see it on you before you buy it.`

const STEPS = [
  { src: require('../assets/onboarding/you.jpg'),     label: 'You',          hint: 'Your photo' },
  { src: require('../assets/onboarding/piece.jpg'),   label: 'A piece',      hint: 'Something you love' },
  { src: require('../assets/onboarding/fitting.jpg'), label: 'Your fitting', hint: 'Virtually on you' },
]

const FEATURES: { icon: IconName; title: string; body: string }[] = [
  { icon: 'tryOn',  title: 'Try it on',         body: 'Add a photo, a screenshot or a shop link of a piece, and see a preview of it on your own photo.' },
  { icon: 'size',   title: 'Find my size',      body: 'A size suggestion from the measurements you enter and how you like your clothes to fit.' },
  { icon: 'help',   title: 'Should I buy it?',  body: 'A second opinion on how a piece fits and suits you.' },
  { icon: 'style',  title: 'Your Style report', body: 'Colours, cuts and looks that suit you, read from your photo.' },
]

export default function AboutScreen() {
  useTheme()
  // The page is built before anyone's screen width is known (0 there). The first
  // drawing in the browser must match it, or React keeps the narrow layout on a
  // computer; the real width follows right after.
  const [drawn, setDrawn] = useState(false)
  useEffect(() => { setDrawn(true) }, [])
  const screen = useWindowDimensions().width
  const width = drawn ? screen : 0
  const wide = width >= 820
  const open = () => router.push('/auth')

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={s.safe}>
      <Head>
        <title>{APP_NAME}</title>
        <meta name="description" content={SUMMARY} />
      </Head>

      <View style={[s.bar, { paddingHorizontal: Layout.gutter(width) }]}>
        <HomeLink home="/about" label={APP_NAME}><BrandLockup size="bar" /></HomeLink>
        <PillButton label="Sign in" size="sm" variant="outline" onPress={open} />
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={[s.scroll, { paddingHorizontal: Layout.gutter(width) }]}>
        <View style={s.frame}>
          <View style={[s.hero, wide && s.heroWide]}>
            <View style={[s.words, wide && { flex: 1 }]}>
              <Title>{APP_NAME}</Title>
              <Text style={s.lead}>{noWidow(SUMMARY)}</Text>
              <PillButton label="Open Atelier" trailingIcon="arrowRight" onPress={open} style={s.open} />
            </View>
            <View style={[s.steps, wide && { flex: 1.1 }]}>
              {STEPS.map((p, i) => (
                <View key={p.label} style={s.step}>
                  <View style={s.pic}>
                    <Image source={p.src} style={s.picFill} resizeMode="cover" accessibilityIgnoresInvertColors />
                  </View>
                  <Text style={s.stepLabel}>{p.label}</Text>
                  <Text style={s.stepHint}>{p.hint}</Text>
                  {i < STEPS.length - 1 && <View style={s.arrow}><Icon name="chevron" size={14} color={Colors.primary} /></View>}
                </View>
              ))}
            </View>
          </View>

          <View style={s.section}>
            <Title size="h2">What you can do</Title>
            <View style={s.grid}>
              {FEATURES.map((f) => (
                <Card key={f.title} style={[s.feature, { flexBasis: width >= 640 ? '46%' : '100%' }]}>
                  <IconDisc icon={f.icon} tone="tint" />
                  <View style={s.featureWords}>
                    <Text style={s.featureTitle}>{f.title}</Text>
                    <Text style={s.body}>{noWidow(f.body)}</Text>
                  </View>
                </Card>
              ))}
            </View>
            <Text style={s.body}>{noWidow('Clothing stores use Atelier too: staff can show customers a piece on them in the store.')}</Text>
          </View>

          <Card variant="sunken">
            <Title size="h2">Your Google account and your data</Title>
            <Text style={s.body}>
              You can sign in with an email address and password, or with Google. If you choose Google, it shares your
              name and email address with us. We use them only to create your Atelier account and sign you in to it. We
              don’t receive your Google password.
            </Text>
            <Text style={s.body}>
              Your photos are kept in private storage and are used only for the features you ask for. We don’t sell your
              personal data. You can delete your photos or your whole account at any time.
            </Text>
            <Text style={s.body}>
              Read our <Link href={LEGAL_PATHS.privacy} style={s.link}>Privacy Policy</Link> or see how to{' '}
              <Link href="/delete-account" style={s.link}>delete your account</Link>.
            </Text>
          </Card>

          <Text style={s.by}>{APP_NAME} is made by {COMPANY.legalName}, {COMPANY.address}.</Text>
        </View>

        <View style={[s.footer, FOOTER_PIN]}><LegalFooter /></View>
      </ScrollView>
    </SafeAreaView>
  )
}

const s = themed(() => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bg },
  bar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.md,
    paddingVertical: Space.md, borderBottomWidth: 1, borderBottomColor: Colors.borderSubtle, backgroundColor: Colors.bg,
  },
  scroll: { flexGrow: 1, paddingTop: Space.xl, paddingBottom: Space.lg },
  frame: { width: '100%', maxWidth: Layout.app, alignSelf: 'center', gap: Space.xxl },
  footer: { width: '100%', maxWidth: Layout.app, alignSelf: 'center', paddingTop: Space.xxl },

  hero: { gap: Space.xl },
  heroWide: { flexDirection: 'row', alignItems: 'center', gap: Space.xxl },
  words: { gap: Space.base },
  lead: { ...Typography.body, fontSize: 17, lineHeight: 26, color: Colors.textMuted },
  open: { alignSelf: 'flex-start', marginTop: Space.sm },

  steps: { flexDirection: 'row', gap: Space.lg },
  step: { flex: 1, alignItems: 'center', gap: 2 },
  pic: { width: '100%', aspectRatio: 3 / 4, borderRadius: Radius.md, overflow: 'hidden', backgroundColor: Colors.border, marginBottom: Space.xs },
  picFill: { width: '100%', height: '100%' },
  stepLabel: { ...Typography.bodySmall, ...Weight.semibold, textAlign: 'center' },
  stepHint: { ...Typography.caption, textAlign: 'center' },
  // In the gap to the next picture, level with the pictures' middle.
  arrow: { position: 'absolute', right: -Space.lg, top: 0, bottom: 44, width: Space.lg, alignItems: 'center', justifyContent: 'center' },

  section: { gap: Space.base },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.md },
  feature: { flexGrow: 1, flexDirection: 'row', alignItems: 'flex-start' },
  featureWords: { flex: 1, gap: Space.xs },
  featureTitle: { ...Typography.h3 },
  body: { ...Typography.body },
  link: { ...Weight.semibold, color: Colors.accentText, textDecorationLine: 'underline' },
  by: { ...Typography.bodySmall, color: Colors.textMuted },
}))
