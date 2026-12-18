import React, { useEffect, useRef } from 'react'
import { View, Text, Image, Animated, Easing, StyleSheet, Platform, AccessibilityInfo } from 'react-native'
import { router } from 'expo-router'
import { Colors, FONT_DISPLAY, themed, useTheme } from '../lib/theme'
import { displayProps } from '../lib/ui'

// ─── Opening animation ────────────────────────────────────────────────────────
// The Nexo Quasar Q in Atelier sand, then the company name and ATELIER:
//   the ring sweeps round into place, the star spins in and twinkles,
//   "nexo / QUASAR" and ATELIER rise in, a sand hairline draws under them,
//   and the whole thing fades into sign-in.
// The ring and star are separate images (assets/splash, cut from the company
// logo and recoloured per scheme) so the star can turn about its own centre.

const ART = {
  light: { ring: require('../assets/splash/q-ring-light.png'), star: require('../assets/splash/q-star-light.png') },
  dark:  { ring: require('../assets/splash/q-ring-dark.png'),  star: require('../assets/splash/q-star-dark.png') },
}
// Where the star sits on the ring's square, as fractions of its side.
const STAR = { left: 0.6601, top: 0.631, width: 0.3167, height: 0.3084 }
const LETTERING_RATIO = 988 / 160 // assets/logo-nexo-quasar.png

const Q = 120
const LETTERS = 26
const MARK = 40
const HALO = Q * 0.3

const HOLD = 3200 // when the fade to sign-in starts
const FADE = 400
const native = Platform.OS !== 'web'

export default function SplashScreen() {
  const { scheme } = useTheme()
  const art = ART[scheme]

  const ring    = useRef(new Animated.Value(0)).current
  const star    = useRef(new Animated.Value(0)).current
  const twinkle = useRef(new Animated.Value(0)).current
  const words   = useRef(new Animated.Value(0)).current
  const mark    = useRef(new Animated.Value(0)).current
  const line    = useRef(new Animated.Value(0)).current
  const page    = useRef(new Animated.Value(1)).current

  useEffect(() => {
    let alive = true
    let leave: ReturnType<typeof setTimeout> | undefined
    const go = () => router.replace('/auth')
    const ease = Easing.out(Easing.cubic)
    const t = (v: Animated.Value, duration: number, delay = 0, toValue = 1, easing = ease) =>
      Animated.timing(v, { toValue, duration, delay, easing, useNativeDriver: native })

    AccessibilityInfo.isReduceMotionEnabled().catch(() => false).then((reduced) => {
      if (!alive) return
      if (reduced) {
        // No movement: show the finished lockup, then go on.
        Animated.parallel([ring, star, words, mark, line].map((v) => t(v, 300))).start()
        leave = setTimeout(go, 1400)
        return
      }
      Animated.parallel([
        t(ring, 950, 150),
        Animated.sequence([
          Animated.delay(800),
          Animated.spring(star, { toValue: 1, friction: 5, tension: 70, useNativeDriver: native }),
        ]),
        Animated.sequence([Animated.delay(1450), t(twinkle, 260), t(twinkle, 420, 0, 0, Easing.inOut(Easing.quad))]),
        t(words, 650, 1150),
        t(mark, 750, 1400),
        t(line, 800, 1800, 1, Easing.inOut(Easing.cubic)),
      ]).start()
      leave = setTimeout(() => {
        Animated.timing(page, { toValue: 0, duration: FADE, easing: Easing.in(Easing.quad), useNativeDriver: native })
          .start(() => { if (alive) go() })
      }, HOLD)
    })
    return () => { alive = false; if (leave) clearTimeout(leave) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const rise = (v: Animated.Value, by: number) => ({
    opacity: v,
    transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [by, 0] }) }],
  })

  return (
    <Animated.View style={[s.page, { opacity: page }]} accessibilityLabel="Nexo Quasar Atelier">
      <View style={{ width: Q, height: Q }}>
        {/* A soft sand glow that blooms as the star twinkles. */}
        <Animated.View
          pointerEvents="none"
          style={[s.halo, {
            opacity: twinkle.interpolate({ inputRange: [0, 1], outputRange: [0, scheme === 'dark' ? 0.5 : 0.7] }),
            transform: [{ scale: twinkle.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1.2] }) }],
          }]}
        />
        <Animated.Image
          source={art.ring}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          style={{
            width: Q, height: Q,
            opacity: ring,
            transform: [
              { rotate: ring.interpolate({ inputRange: [0, 1], outputRange: ['-120deg', '0deg'] }) },
              { scale: ring.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] }) },
            ],
          }}
        />
        <Animated.Image
          source={art.star}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          style={{
            position: 'absolute',
            left: Q * STAR.left, top: Q * STAR.top, width: Q * STAR.width, height: Q * STAR.height,
            opacity: star.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1], extrapolate: 'clamp' }),
            transform: [
              { rotate: star.interpolate({ inputRange: [0, 1], outputRange: ['-200deg', '0deg'] }) },
              { scale: Animated.add(star, twinkle.interpolate({ inputRange: [0, 1], outputRange: [0, 0.22] })) },
            ],
          }}
        />
      </View>

      <Animated.View style={[s.words, rise(words, 10)]}>
        <Image
          source={require('../assets/logo-nexo-quasar.png')}
          style={{ width: Math.round(LETTERS * LETTERING_RATIO), height: LETTERS, tintColor: Colors.text }}
          resizeMode="contain"
        />
      </Animated.View>

      <Animated.View style={rise(mark, 12)}>
        <Text {...displayProps(MARK)} style={s.mark}>ATELIER</Text>
      </Animated.View>

      <Animated.View style={[s.line, { opacity: line, transform: [{ scaleX: line }] }]} />
    </Animated.View>
  )
}

const s = themed(() => StyleSheet.create({
  page: {
    flex: 1, backgroundColor: Colors.bg,
    alignItems: 'center', justifyContent: 'center', padding: 48,
  },
  // Centred on the star; the shadow does the glowing.
  halo: {
    position: 'absolute', width: HALO, height: HALO, borderRadius: HALO / 2,
    left: Q * (STAR.left + STAR.width / 2) - HALO / 2, top: Q * (STAR.top + STAR.height / 2) - HALO / 2,
    backgroundColor: 'rgba(207,176,145,0.55)',
    boxShadow: '0px 0px 28px 14px rgba(207,176,145,0.75)',
  },
  words: { marginTop: 28 },
  mark: {
    marginTop: 14,
    fontFamily: FONT_DISPLAY, fontSize: MARK, lineHeight: MARK * 1.15,
    letterSpacing: MARK * 0.24, marginRight: -MARK * 0.24, color: Colors.text,
  },
  line: { marginTop: 18, width: 72, height: 1, backgroundColor: Colors.primary },
}))
