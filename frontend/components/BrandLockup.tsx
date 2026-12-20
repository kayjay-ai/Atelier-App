import { View, Text, Image, StyleSheet } from 'react-native'
import { Colors, FONT_DISPLAY, themed, useTheme } from '../lib/theme'
import { displayProps } from '../lib/ui'

// The company lockup on the sign-in pages, as on the brand sheet: the Nexo
// Quasar Q (its own gradient) beside "nexo / QUASAR", ATELIER in Alta below.
// The lettering is a white image tinted to the ink of the surface it sits on.

const LETTERING_RATIO = 988 / 160 // assets/logo-nexo-quasar.png

export function BrandLockup({ size = 'md', tone = 'ink', align = 'left' }: {
  /** xs: in the owner portal's sidebar. */
  size?: 'xs' | 'sm' | 'md'
  /** ink: the page's text colour · light: linen, on a dark photograph. */
  tone?: 'ink' | 'light'
  align?: 'left' | 'center'
}) {
  useTheme()
  const q = size === 'md' ? 40 : size === 'sm' ? 34 : 28
  const letters = Math.round(q * 0.8)
  const mark = size === 'md' ? 44 : size === 'sm' ? 34 : 26
  const ink = tone === 'light' ? Colors.textOnDark : Colors.text
  return (
    <View
      style={{ alignItems: align === 'center' ? 'center' : 'flex-start', gap: size === 'md' ? 10 : size === 'sm' ? 8 : 6 }}
      accessibilityRole="header" accessibilityLabel="Nexo Quasar Atelier"
    >
      <View style={s.row}>
        <Image source={require('../assets/logo-q.png')} style={{ width: q, height: q }} resizeMode="contain" accessibilityIgnoresInvertColors />
        <Image
          source={require('../assets/logo-nexo-quasar.png')}
          style={{ width: Math.round(letters * LETTERING_RATIO), height: letters, tintColor: ink }}
          resizeMode="contain"
        />
      </View>
      <Text
        {...displayProps(mark)}
        style={[s.mark, { fontSize: mark, lineHeight: mark * 1.1, letterSpacing: mark * 0.24, marginRight: -mark * 0.24, color: ink }]}
      >
        ATELIER
      </Text>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: { fontFamily: FONT_DISPLAY },
}))
