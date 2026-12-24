import { useEffect, useRef } from 'react'
import { View, Text, Animated, Easing, StyleSheet, Platform, type StyleProp, type ViewStyle } from 'react-native'
import { Colors, Typography, Space, Weight, themed, useTheme } from '../lib/theme'
import { Icon, useReducedMotion } from '../lib/ui'

// What shows on the Style tab while the photo is read: a palette of colours
// turning slowly around a hanger, rings spreading out behind it, and the step
// being worked on fading in underneath. It takes the button's place, so the
// wait is the whole picture rather than a spinner inside a dimmed button.
// Everything stands still for anyone who asked their device for less motion.

const native = Platform.OS !== 'web'
const DISC = 96
const ORBIT = 176 // the circle the swatches turn on
const SWATCH = 22
/** Garment colours, light to deep: an illustration, not the person's result. */
const SWATCHES = ['#E8B9A0', '#C75B32', '#D9A441', '#7C8B4F', '#3A5F3C', '#5B7FA3', '#7A4B6B', '#A63D40']
const RIPPLES = [0, 1, 2]

export function StyleProgress({ lines, step, style }: {
  lines: string[]
  /** Which line is showing. */
  step: number
  style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const reduced = useReducedMotion()
  const turn = useRef(new Animated.Value(0)).current
  const ripple = useRef(new Animated.Value(0)).current
  const fade = useRef(new Animated.Value(1)).current

  useEffect(() => {
    if (reduced) return
    const loops = [
      Animated.loop(Animated.timing(turn, { toValue: 1, duration: 14000, easing: Easing.linear, useNativeDriver: native })),
      Animated.loop(Animated.timing(ripple, { toValue: 1, duration: 4200, easing: Easing.linear, useNativeDriver: native })),
    ]
    loops.forEach((l) => l.start())
    return () => loops.forEach((l) => l.stop())
  }, [reduced, turn, ripple])

  // Each new step fades in.
  useEffect(() => {
    if (reduced) { fade.setValue(1); return }
    fade.setValue(0)
    Animated.timing(fade, { toValue: 1, duration: 420, useNativeDriver: native }).start()
  }, [step, reduced, fade])

  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] })

  return (
    <View style={[s.wrap, style]} accessibilityRole="progressbar" accessibilityLabel="Reading your style">
      <View style={s.stage}>
        {RIPPLES.map((i) => {
          // Three rings a third of a turn apart, each growing and fading out.
          const at = Animated.modulo(Animated.add(ripple, i / RIPPLES.length), 1)
          return (
            <Animated.View key={i} style={[s.ripple, reduced
              ? { opacity: 0.25 - i * 0.07, transform: [{ scale: 1.7 + i * 0.45 }] }
              : {
                  opacity: at.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.4, 0] }),
                  transform: [{ scale: at.interpolate({ inputRange: [0, 1], outputRange: [1, 2.8] }) }],
                }]}
            />
          )
        })}
        <Animated.View style={[s.orbit, { transform: [{ rotate }] }]}>
          {SWATCHES.map((color, i) => {
            const a = (i / SWATCHES.length) * Math.PI * 2 - Math.PI / 2
            return (
              <View key={color} style={[s.swatch, {
                backgroundColor: color,
                left: ORBIT / 2 + (ORBIT / 2) * Math.cos(a) - SWATCH / 2,
                top: ORBIT / 2 + (ORBIT / 2) * Math.sin(a) - SWATCH / 2,
              }]} />
            )
          })}
        </Animated.View>
        <View style={s.disc}><Icon name="style" size={44} color={Colors.textOnPrimary} /></View>
      </View>
      <View style={s.words}>
        <Animated.View style={{ opacity: fade }}>
          <Text style={s.line} accessibilityLiveRegion="polite">{lines[step]}</Text>
        </Animated.View>
        <View style={s.steps}>
          {lines.map((l, i) => <View key={l} style={[s.step, i === step && s.stepOn]} />)}
        </View>
      </View>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', gap: Space.xl, paddingVertical: Space.lg, overflow: 'hidden' },
  stage: { width: ORBIT + SWATCH, height: ORBIT + SWATCH, alignItems: 'center', justifyContent: 'center' },
  ripple: {
    position: 'absolute', width: DISC, height: DISC, borderRadius: DISC / 2,
    borderWidth: 1, borderColor: Colors.primary,
  },
  orbit: { position: 'absolute', width: ORBIT, height: ORBIT },
  swatch: {
    position: 'absolute', width: SWATCH, height: SWATCH, borderRadius: SWATCH / 2,
    borderWidth: 1.5, borderColor: 'rgba(236,228,225,0.55)',
  },
  disc: { width: DISC, height: DISC, borderRadius: DISC / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.primary },
  words: { alignItems: 'center', gap: Space.md },
  line: { ...Typography.body, ...Weight.medium, color: Colors.textOnDark, textAlign: 'center' },
  steps: { flexDirection: 'row', gap: 6 },
  step: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(236,228,225,0.28)' },
  stepOn: { width: 20, backgroundColor: Colors.primary },
}))
