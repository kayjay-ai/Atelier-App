import { useMemo, useState, type ReactNode } from 'react'
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../lib/theme'
import { Icon, Sheet, hoverProps, isTouchDevice } from '../lib/ui'

// What makes a good try-on photo, said once and shown wherever a photo of a
// person is taken or explained: the shopper's How it works and Profile, the
// store's New customer and its help. `who` words it for the shopper ("you")
// or for store staff ("the customer").

type Who = 'you' | 'customer'

const DO: Record<Who, string[]> = {
  you: [
    'Head to feet in the frame',
    'Only you in the photo',
    'Stand straight, arms slightly away from your body',
    'Plain background, bright even light',
    'Fitted clothes show your shape best',
  ],
  customer: [
    'Head to feet in the frame',
    'Only the customer in the photo',
    'Standing straight, arms slightly away from the body',
    'Plain background, bright even light',
    'Fitted clothes show their shape best',
  ],
}

const AVOID: Record<Who, string[]> = {
  you: ['Blurry or dark photos', 'Head or feet cut off', 'Other people in the frame', 'Coats, bags or loose layers covering you'],
  customer: ['Blurry or dark photos', 'Head or feet cut off', 'Other people in the frame', 'Coats, bags or loose layers covering them'],
}

export function PhotoGuide({ who = 'you', style }: { who?: Who; style?: StyleProp<ViewStyle> }) {
  useTheme()
  return (
    <View style={[s.wrap, style]}>
      <View style={s.col}>
        <Text style={s.head}>FOR THE BEST RESULT</Text>
        {DO[who].map((t) => (
          <View key={t} style={s.row}>
            <Icon name="check" size={15} color={Colors.success} />
            <Text style={s.text}>{t}</Text>
          </View>
        ))}
      </View>
      <View style={s.col}>
        <Text style={s.head}>AVOID</Text>
        {AVOID[who].map((t) => (
          <View key={t} style={s.row}>
            <Icon name="close" size={15} color={Colors.error} />
            <Text style={s.text}>{t}</Text>
          </View>
        ))}
      </View>
    </View>
  )
}

/**
 * The small round "?" beside a title: opens a sheet that says what to do here.
 * Pass the help as children (steps, a PhotoGuide).
 */
export function HelpButton({ title, label = 'Help', tone = 'accent', children, style }: {
  title: string; label?: string; tone?: 'accent' | 'mist'; children: ReactNode; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const [open, setOpen] = useState(false)
  // A finger needs a bigger target than a mouse pointer.
  const touch = useMemo(isTouchDevice, [])
  return (
    <>
      <TouchableOpacity
        style={[s.badge, tone === 'mist' && s.badgeMist, touch && s.badgeTouch, style]} {...hoverProps('icon', label)} onPress={() => setOpen(true)} hitSlop={12}
        accessibilityRole="button" accessibilityLabel={label}
      >
        <Icon name="help" size={touch ? 17 : 15} color={tone === 'mist' ? Colors.secondary : Colors.accentText} />
      </TouchableOpacity>
      <Sheet visible={open} title={title} onClose={() => setOpen(false)} width={560}>
        <ScrollView contentContainerStyle={{ gap: Space.base }}>{children}</ScrollView>
      </Sheet>
    </>
  )
}

/** Numbered steps for a help sheet. */
export function HelpSteps({ steps }: { steps: [string, string][] }) {
  useTheme()
  return (
    <View style={{ gap: Space.md }}>
      {steps.map(([title, body], i) => (
        <View key={title} style={s.step}>
          <Text style={s.stepNum}>{i + 1}</Text>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={s.stepTitle}>{title}</Text>
            <Text style={s.stepBody}>{body}</Text>
          </View>
        </View>
      ))}
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.lg },
  col: { flexBasis: 220, flexGrow: 1, flexShrink: 1, minWidth: 0, gap: Space.sm },
  head: { ...Typography.label },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Space.sm },
  text: { ...Typography.bodySmall, color: Colors.text, flex: 1, marginTop: -2 },

  badge: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: Colors.accentTint, alignItems: 'center', justifyContent: 'center',
  },
  badgeMist: { backgroundColor: Colors.bgSubtle },
  badgeTouch: { width: 34, height: 34, borderRadius: 17 },

  step: { flexDirection: 'row', gap: Space.md, alignItems: 'flex-start' },
  stepNum: {
    width: 26, height: 26, borderRadius: 13, textAlign: 'center', lineHeight: 26, overflow: 'hidden',
    backgroundColor: Colors.secondary, color: Colors.onSecondary, ...Weight.semibold, fontSize: 13,
  },
  stepTitle: { ...Typography.bodySmall, ...Weight.semibold },
  stepBody: { ...Typography.bodySmall, color: Colors.textMuted },
}))
