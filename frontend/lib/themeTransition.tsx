import { useEffect, useRef } from 'react'
import { AccessibilityInfo, Animated, Easing, Platform, StyleSheet } from 'react-native'
import { create } from 'zustand'
import { Colors, type Scheme, currentScheme, setColorScheme } from './theme'
import { crossfade } from './crossfade'

// A soft change between light and dark when the person flips the switch.
//   Web: the old page dissolves into the new one (View Transitions).
//   iOS / Android, and browsers without View Transitions: a veil in the old
//   background colour covers the redraw and fades away, so the new scheme
//   eases in instead of snapping.
// Nothing moves when the device asks for less motion.

const VEIL_MS = 320

let reduceMotion = false
AccessibilityInfo.isReduceMotionEnabled().then((v) => { reduceMotion = v }).catch(() => {})
AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v) => { reduceMotion = v })

const useVeil = create<{ n: number; color: string | null }>()(() => ({ n: 0, color: null }))

/** Switch to `s` (and remember it) with a gentle transition. */
export function switchColorScheme(s: Scheme) {
  if (s === currentScheme()) return
  const apply = () => setColorScheme(s)
  if (reduceMotion) { apply(); return }
  if (crossfade(apply)) return
  // Same commit as the redraw, so no frame shows the new scheme unveiled.
  useVeil.setState(({ n }) => ({ n: n + 1, color: Colors.bg }))
  apply()
}

/** Rendered once, over everything, by app/_layout.tsx. */
export function ThemeVeil() {
  const { n, color } = useVeil()
  if (!color) return null
  return <Veil key={n} color={color} />
}

function Veil({ color }: { color: string }) {
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const a = Animated.timing(opacity, {
      toValue: 0, duration: VEIL_MS, delay: 30,
      easing: Easing.out(Easing.quad), useNativeDriver: Platform.OS !== 'web',
    })
    a.start(({ finished }) => { if (finished) useVeil.setState({ color: null }) })
    return () => a.stop()
  }, [opacity])
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity, zIndex: 9999 }]}
    />
  )
}
