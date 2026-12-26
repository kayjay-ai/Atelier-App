import { useId, type ReactNode } from 'react'
import { View, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import Svg, { Circle, Defs, Path, Pattern, RadialGradient, Rect, Stop } from 'react-native-svg'
import { Colors, Radius, Space, themed, useTheme } from '../lib/theme'
import { Icon, type IconName } from '../lib/ui'

// The drawn parts of the cards: the dot grid on mist and cocoa, the mist card
// that carries it, the round icon, and the two stacked cards (a photo or a
// garment) on the try-on cards. All decoration: hidden from screen readers.

const hidden = { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' as const, 'aria-hidden': true }

/**
 * A grid of small dots over the whole of its (positioned, clipped) parent.
 * `fade`: dots only in the top right corner, fading into `fade`, the colour behind them.
 */
export function DotGrid({ color, gap = 14, r = 0.9, fade }: { color?: string; gap?: number; r?: number; fade?: string }) {
  useTheme()
  // Ids are shared by the whole web page, so each grid needs its own.
  const id = `dots${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" {...hidden}>
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id={id} width={gap} height={gap} patternUnits="userSpaceOnUse">
            <Circle cx={gap / 2} cy={gap / 2} r={r} fill={color ?? Colors.dot} />
          </Pattern>
          {!!fade && (
            <RadialGradient id={`${id}f`} cx="100%" cy="0%" rx="62%" ry="105%" fx="100%" fy="0%">
              <Stop offset="0" stopColor={fade} stopOpacity={0} />
              <Stop offset="1" stopColor={fade} stopOpacity={1} />
            </RadialGradient>
          )}
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
        {!!fade && <Rect width="100%" height="100%" fill={`url(#${id}f)`} />}
      </Svg>
    </View>
  )
}

/** A mist card with the dot grid. */
export function MistCard({ children, padded = true, style }: { children?: ReactNode; padded?: boolean; style?: StyleProp<ViewStyle> }) {
  useTheme()
  return (
    <View style={[s.mist, padded && { padding: Space.lg }, style]}>
      <DotGrid />
      {children}
    </View>
  )
}

const DISC = {
  get accent() { return { bg: Colors.accent, fg: Colors.onAccent } },
  get tint()   { return { bg: Colors.accentTint, fg: Colors.accentText } },
  get mist()   { return { bg: Colors.bgSubtle, fg: Colors.secondary } },
  get white()  { return { bg: Colors.bgCard, fg: Colors.secondary } },
  get cocoa()  { return { bg: Colors.secondary, fg: Colors.onSecondary } },
}

/** An icon in a round tile. */
export function IconDisc({ icon, tone = 'mist', size = 40, color, style }: {
  icon: IconName; tone?: keyof typeof DISC; size?: number; color?: string; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const t = DISC[tone]
  return (
    <View style={[{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: t.bg }, style]}>
      <Icon name={icon} size={Math.round(size * 0.46)} color={color ?? t.fg} />
    </View>
  )
}

/**
 * A white card over a caramel one, both tilted: a customer inside a viewfinder
 * (`person`) or a shirt. `badge` sits on the lower right corner.
 */
export function StackedCards({ kind, badge, size = 84 }: { kind: 'person' | 'shirt'; badge?: 'camera' | 'up'; size?: number }) {
  useTheme()
  const w = size * 0.72
  const h = size
  const corner = Math.round(size * 0.14)
  return (
    <View style={{ width: size * 1.16, height: size * 1.16 }} pointerEvents="none" {...hidden}>
      <View style={[s.back, { width: w, height: h, borderRadius: corner, right: 0, top: 0 }]} />
      <View style={[s.front, { width: w, height: h, borderRadius: corner, left: 0, top: size * 0.12 }]}>
        {kind === 'person' && (
          <Svg width={w - 12} height={h - 12} viewBox="0 0 48 72" style={{ position: 'absolute', left: 6, top: 6 }}>
            <Path d="M1 9V5a4 4 0 0 1 4-4h5M38 1h5a4 4 0 0 1 4 4v4M1 63v4a4 4 0 0 0 4 4h5" stroke={Colors.accentText} strokeWidth={2} strokeLinecap="round" fill="none" />
          </Svg>
        )}
        <Icon name={kind === 'person' ? 'profile' : 'shirt'} size={size * 0.32} color={Colors.text} />
      </View>
      {badge && (
        <View style={[s.badge, { width: size * 0.34, height: size * 0.34, borderRadius: size * 0.17, right: size * 0.24, bottom: 0, backgroundColor: badge === 'camera' ? Colors.accent : Colors.secondary }]}>
          <Icon name={badge === 'camera' ? 'takePhoto' : 'arrowUp'} size={size * 0.17} color={badge === 'camera' ? Colors.onAccent : Colors.onSecondary} />
        </View>
      )}
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  mist: { borderRadius: Radius.xl, backgroundColor: Colors.bgSubtle, overflow: 'hidden', gap: Space.md },
  back: { position: 'absolute', backgroundColor: Colors.caramel, transform: [{ rotate: '8deg' }] },
  front: {
    position: 'absolute', backgroundColor: Colors.bgCard, alignItems: 'center', justifyContent: 'center',
    transform: [{ rotate: '-6deg' }], boxShadow: '0px 6px 16px rgba(40, 32, 26, 0.16)',
  },
  badge: { position: 'absolute', alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: Colors.bgCard },
}))
