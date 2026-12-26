import { useEffect, useRef, useState } from 'react'
import { View, Text, Pressable, Animated, Platform, StyleSheet } from 'react-native'
import { Colors, Typography, Space, Radius, Shadow, Motion, Weight, themed, useTheme } from '../lib/theme'
import { switchColorScheme } from '../lib/themeTransition'
import { Card, Icon, useReducedMotion, hoverProps } from '../lib/ui'

// "Appearance" on the Profile tabs (shopper app, store app, owner portal):
// the light / dark switch. The choice is kept on this device and applies to
// the whole app. ThemeButton is the same choice as one round button, at the
// top right of the sign-in pages.

const TRACK_W = 64
const TRACK_H = 34
const THUMB = 28
const TRAVEL = TRACK_W - THUMB - (TRACK_H - THUMB)

/** A slide switch with the sun (light) and the moon (dark) on its thumb. */
export function ThemeSwitch() {
  const { dark } = useTheme()
  const reduced = useReducedMotion()
  // The thumb's own position, so it can slide before the app redraws.
  const [on, setOn] = useState(dark)
  const x = useRef(new Animated.Value(dark ? 1 : 0)).current

  // Changed elsewhere (another Profile screen, or the saved choice loading).
  useEffect(() => { setOn(dark); x.setValue(dark ? 1 : 0) }, [dark, x])

  const flip = () => {
    const next = !on
    setOn(next)
    const apply = () => switchColorScheme(next ? 'dark' : 'light')
    if (reduced) { x.setValue(next ? 1 : 0); apply(); return }
    Animated.timing(x, { toValue: next ? 1 : 0, duration: Motion.fast, useNativeDriver: Platform.OS !== 'web' })
      .start(({ finished }) => { if (finished) apply() })
  }

  return (
    <Pressable
      onPress={flip} hitSlop={8}
      accessibilityRole="switch" accessibilityState={{ checked: on }} accessibilityLabel="Dark mode"
      style={[s.track, on && s.trackOn]}
    >
      <Icon name="sun" size={14} color={Colors.textMuted} style={[s.mark, s.markLeft, { opacity: on ? 0.9 : 0 }]} />
      <Icon name="moon" size={14} color={Colors.textMuted} style={[s.mark, s.markRight, { opacity: on ? 0 : 0.9 }]} />
      <Animated.View style={[s.thumb, on && s.thumbOn, { transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, TRAVEL] }) }] }]}>
        <Icon name={on ? 'moon' : 'sun'} size={16} color={on ? Colors.primary : Colors.primaryDark} />
      </Animated.View>
    </Pressable>
  )
}

/** A round button: the moon in light mode (switch to dark), the sun in dark mode. */
export function ThemeButton({ style }: { style?: object }) {
  const { dark } = useTheme()
  return (
    <Pressable
      onPress={() => switchColorScheme(dark ? 'light' : 'dark')} hitSlop={6}
      accessibilityRole="button" accessibilityLabel={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      style={(st: any) => [s.round, st.hovered && s.roundHover, style]} {...hoverProps('own')}
    >
      <Icon name={dark ? 'sun' : 'moon'} size={20} color={Colors.text} />
    </Pressable>
  )
}

export function AppearanceCard({ variant = 'plain' }: { variant?: 'plain' | 'sunken' }) {
  const { dark } = useTheme()
  return (
    <Card variant={variant}>
      <Text style={s.title} accessibilityRole="header">Appearance</Text>
      <View style={s.row}>
        <View style={s.icon}><Icon name={dark ? 'moon' : 'sun'} size={18} color={Colors.secondary} /></View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={s.label}>Dark mode</Text>
          <Text style={s.hint}>{dark ? 'Sand on black, easier on the eyes at night.' : 'Cocoa on white.'} Kept on this device.</Text>
        </View>
        <ThemeSwitch />
      </View>
    </Card>
  )
}

const s = themed(() => StyleSheet.create({
  title: { ...Typography.h3 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Space.md },
  icon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgSubtle },
  label: { ...Typography.body, ...Weight.medium },
  hint: { ...Typography.caption },

  track: {
    width: TRACK_W, height: TRACK_H, borderRadius: Radius.full, padding: (TRACK_H - THUMB) / 2 - 1,
    backgroundColor: Colors.bgSubtle, borderWidth: 1, borderColor: Colors.border, justifyContent: 'center',
  },
  trackOn: { backgroundColor: Colors.bgDark, borderColor: Colors.bgDark },
  thumb: {
    width: THUMB, height: THUMB, borderRadius: THUMB / 2, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#FFFFFF', ...Shadow.lift,
  },
  thumbOn: { backgroundColor: Colors.bg },
  round: {
    width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center',
    borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bg,
  },
  roundHover: { backgroundColor: Colors.bgSubtle },
  mark: { position: 'absolute', top: (TRACK_H - 2 - 14) / 2 },
  markLeft: { left: 9 },
  markRight: { right: 9 },
}))
