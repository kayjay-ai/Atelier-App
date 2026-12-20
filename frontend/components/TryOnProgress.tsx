import { useEffect, useRef, useState, type ReactNode } from 'react'
import { View, Text, Animated, Easing, StyleSheet, Platform, type StyleProp, type ViewStyle } from 'react-native'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../lib/theme'
import { Icon, useReducedMotion } from '../lib/ui'

// What shows while a try-on is drawn (15–30 seconds), for the shopper and in
// the store: in the picture's own frame, a hanger swings gently on its hook,
// a light passes over the frame and three dots keep time under the words.
// Everything stands still for anyone who asked their device for less motion.

const native = Platform.OS !== 'web'

export function TryOnProgress({ caption, children, style }: {
  /** One line under the hanger (e.g. the rotating "Setting the light…"). */
  caption?: string
  /** Or your own line(s) instead. */
  children?: ReactNode
  style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const reduced = useReducedMotion()
  const swing = useRef(new Animated.Value(0)).current
  const sweep = useRef(new Animated.Value(0)).current
  const beat = useRef(new Animated.Value(0)).current
  const [height, setHeight] = useState(0)

  useEffect(() => {
    if (reduced) return
    const loops = [
      Animated.loop(Animated.sequence([
        Animated.timing(swing, { toValue: 1, duration: 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: native }),
        Animated.timing(swing, { toValue: -1, duration: 1400, easing: Easing.inOut(Easing.sin), useNativeDriver: native }),
      ])),
      Animated.loop(Animated.timing(sweep, { toValue: 1, duration: 2600, easing: Easing.inOut(Easing.quad), useNativeDriver: native })),
      Animated.loop(Animated.timing(beat, { toValue: 1, duration: 1200, easing: Easing.linear, useNativeDriver: native })),
    ]
    loops.forEach((l) => l.start())
    return () => loops.forEach((l) => l.stop())
  }, [reduced, swing, sweep, beat])

  // The hanger turns about its hook, not its middle: shift up, turn, shift back.
  const HOOK = 22
  const rotate = swing.interpolate({ inputRange: [-1, 1], outputRange: ['-9deg', '9deg'] })
  const sweepY = sweep.interpolate({ inputRange: [0, 1], outputRange: [-0.3 * height, height] })
  const dot = (i: number) => beat.interpolate({
    inputRange: [0, 0.2 + i * 0.2, 0.4 + i * 0.2, 1],
    outputRange: [0.3, 1, 0.3, 0.3],
    extrapolate: 'clamp',
  })

  return (
    <View style={[s.frame, style]} onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
      accessibilityRole="progressbar" accessibilityLabel="Creating the try-on">
      {!reduced && height > 0 && (
        <Animated.View pointerEvents="none" style={[s.sweep, { height: height * 0.3, transform: [{ translateY: sweepY }] }]} />
      )}
      <Animated.View style={{ transform: [{ translateY: -HOOK }, { rotate }, { translateY: HOOK }] }}>
        <View style={s.hangerRing}><Icon name="style" size={56} color={Colors.primaryDark} /></View>
      </Animated.View>
      <View style={s.words} accessibilityLiveRegion="polite">
        {children ?? (!!caption && <Text style={s.caption}>{caption}</Text>)}
        <View style={s.dots}>
          {[0, 1, 2].map((i) => (
            <Animated.View key={i} style={[s.dot, { opacity: reduced ? 0.6 : dot(i) }]} />
          ))}
        </View>
      </View>
    </View>
  )
}

/** When a try-on did not come through: what happened, that no credit was
 *  used, and what usually helps, instead of one bare line. */
export function TryOnFailed({ message, retryIn = 0, who = 'you', style }: {
  message?: string | null
  /** Seconds until the try-on can be asked again (0 = now). */
  retryIn?: number
  who?: 'you' | 'customer'
  style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const said = message?.trim() || 'The try-on couldn’t be created this time.'
  const noCredit = /no credit/i.test(said) ? null : 'No credit was used.'
  const photo = who === 'you' ? 'Your photo' : 'The customer’s photo'
  const tips = [
    `${photo} shows one person, head to feet, in good light.`,
    'The garment is clear, on its own and not cut off.',
    retryIn > 0 ? `You can try again in ${retryIn}s.` : 'Then try again: a second attempt often works.',
  ]
  return (
    <View style={[f.card, style]} accessibilityRole="alert">
      <View style={f.head}>
        <Icon name="alert" size={18} color={Colors.warning} />
        <Text style={f.title}>The try-on didn’t come through</Text>
      </View>
      <Text style={f.body}>{noCredit ? `${said} ${noCredit}` : said}</Text>
      <Text style={f.label}>WHAT USUALLY HELPS</Text>
      {tips.map((t) => (
        <View key={t} style={f.tip}>
          <Text style={f.bullet}>•</Text>
          <Text style={f.tipText}>{t}</Text>
        </View>
      ))}
    </View>
  )
}

const f = themed(() => StyleSheet.create({
  card: {
    gap: Space.xs, padding: Space.md, borderRadius: Radius.md,
    backgroundColor: Colors.warningBg, borderWidth: 1, borderColor: Colors.warningLine,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  title: { ...Typography.body, ...Weight.semibold, color: Colors.text, flexShrink: 1 },
  body: { ...Typography.bodySmall, color: Colors.text },
  label: { ...Typography.label, color: Colors.textMuted, marginTop: Space.xs },
  tip: { flexDirection: 'row', gap: Space.sm },
  bullet: { ...Typography.bodySmall, color: Colors.textMuted },
  tipText: { ...Typography.bodySmall, color: Colors.text, flexShrink: 1 },
}))

const s = themed(() => StyleSheet.create({
  frame: {
    width: '100%', aspectRatio: 3 / 4, borderRadius: Radius.lg, overflow: 'hidden',
    backgroundColor: Colors.bgSubtle, alignItems: 'center', justifyContent: 'center', gap: Space.lg, padding: Space.lg,
  },
  // A soft band of light passing down the frame.
  sweep: { position: 'absolute', top: 0, left: 0, right: 0, backgroundColor: Colors.primarySubtle, opacity: 0.75 },
  hangerRing: {
    width: 112, height: 112, borderRadius: 56, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.bgCard, borderWidth: 1, borderColor: Colors.border,
  },
  words: { alignItems: 'center', gap: Space.sm, maxWidth: 360 },
  caption: { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center' },
  dots: { flexDirection: 'row', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: Colors.primaryDark },
}))
