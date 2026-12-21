import { useState } from 'react'
import { View, Text, Image, StyleSheet } from 'react-native'
import { Colors, FONT_DISPLAY, themed, useTheme } from '../lib/theme'
import { displayProps } from '../lib/ui'

// The company lockup (sign-in pages, the shopper app's top bar, the owner
// portal's sidebar, the legal pages), as on the brand sheet: the Nexo
// Quasar Q (its own gradient) beside "nexo / QUASAR", ATELIER in Alta below.
// The lettering is a white image tinted to the ink of the surface it sits on.

const LETTERING_RATIO = 988 / 160 // assets/logo-nexo-quasar.png

export function BrandLockup({ size = 'md', tone = 'ink', align = 'left' }: {
  /** xs: in the owner portal's sidebar · bar: in the shopper app's top bar. */
  size?: 'bar' | 'xs' | 'sm' | 'md'
  /** ink: the page's text colour · light: linen, on a dark photograph. */
  tone?: 'ink' | 'light'
  align?: 'left' | 'center'
}) {
  useTheme()
  const mark = size === 'md' ? 44 : size === 'sm' ? 34 : size === 'xs' ? 26 : 21
  // The Q and "nexo / QUASAR" are sized so their row is as wide as ATELIER
  // below it: first from an estimate of ATELIER's width, then from its
  // measured width once it is laid out.
  const [markW, setMarkW] = useState(0)
  // Less the space letterSpacing leaves after the last letter.
  const rowW = (markW || mark * 4.6) - mark * 0.24
  const gap = Math.round(mark * 0.18)
  const letters = Math.max(10, (rowW - gap) / (1.25 + LETTERING_RATIO))
  const q = letters * 1.25
  const ink = tone === 'light' ? Colors.textOnDark : Colors.text
  return (
    <View
      style={{ alignItems: align === 'center' ? 'center' : 'flex-start', gap: size === 'md' ? 10 : size === 'sm' ? 8 : size === 'xs' ? 6 : 4 }}
      accessibilityRole="header" accessibilityLabel="Nexo Quasar Atelier"
    >
      <View style={[s.row, { gap }]}>
        <Image source={require('../assets/logo-q.png')} style={{ width: q, height: q }} resizeMode="contain" accessibilityIgnoresInvertColors />
        <Image
          source={require('../assets/logo-nexo-quasar.png')}
          style={{ width: letters * LETTERING_RATIO, height: letters, tintColor: ink }}
          resizeMode="contain"
        />
      </View>
      <Text
        {...displayProps(mark)}
        onLayout={(e) => { const w = Math.round(e.nativeEvent.layout.width); if (w > 0 && Math.abs(w - markW) > 1) setMarkW(w) }}
        style={[s.mark, { fontSize: mark, lineHeight: mark * 1.1, letterSpacing: mark * 0.24, marginRight: -mark * 0.24, color: ink }]}
      >
        ATELIER
      </Text>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  mark: { fontFamily: FONT_DISPLAY },
}))
