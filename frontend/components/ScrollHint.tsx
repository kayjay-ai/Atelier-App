import { useRef, useState, type ReactNode } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import { Colors, Typography, Space, Radius, Shadow, Weight, themed, useTheme } from '../lib/theme'
import { Icon, hoverProps } from '../lib/ui'

/** Less than this left below isn't worth pointing at (it is the end padding). */
const NEAR_END = 40

/**
 * A scrolling area that shows when there is more below: the scroll bar stays
 * visible, and a small "More below" button floats at the bottom edge until the
 * end is near. A tap on it scrolls down most of a screen.
 */
export function HintedScroll({ children, contentContainerStyle }: {
  children: ReactNode; contentContainerStyle?: StyleProp<ViewStyle>
}) {
  useTheme()
  const ref = useRef<ScrollView>(null)
  // Measured in refs: the size events arrive in either order, and each must see
  // the other's latest value.
  const at = useRef({ y: 0, view: 0, content: 0 }).current
  const [more, setMore] = useState(false)
  const measure = (next: Partial<typeof at>) => {
    Object.assign(at, next)
    setMore(at.view > 0 && at.content - at.view - at.y > NEAR_END)
  }

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView
        ref={ref} contentContainerStyle={contentContainerStyle}
        showsVerticalScrollIndicator persistentScrollbar scrollEventThrottle={32}
        onLayout={(e) => measure({ view: e.nativeEvent.layout.height })}
        onContentSizeChange={(_w, content) => measure({ content })}
        onScroll={(e) => measure({ y: e.nativeEvent.contentOffset.y })}
      >
        {children}
      </ScrollView>
      {more && (
        <View style={s.dock}>
          <TouchableOpacity style={s.pill} activeOpacity={0.85} {...hoverProps('fill')}
            onPress={() => ref.current?.scrollTo({ y: at.y + at.view * 0.8, animated: true })}
            accessibilityRole="button" accessibilityLabel="More below. Scroll down">
            <Text style={s.text}>More below</Text>
            <Icon name="arrowDown" size={14} color={Colors.onSecondary} />
          </TouchableOpacity>
        </View>
      )}
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  dock: { position: 'absolute', left: 0, right: 0, bottom: Space.md, alignItems: 'center', pointerEvents: 'box-none' },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, paddingHorizontal: 14,
    borderRadius: Radius.full, backgroundColor: Colors.secondary, ...Shadow.pop,
  },
  text: { ...Typography.caption, ...Weight.semibold, color: Colors.onSecondary },
}))
