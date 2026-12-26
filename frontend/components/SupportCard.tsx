import { useState } from 'react'
import { View, Text, Pressable, StyleSheet } from 'react-native'
import { Link } from 'expo-router'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../lib/theme'
import { Icon, PillButton, type IconName, hoverProps } from '../lib/ui'
import { LEGAL_PATHS, PRIVACY_CONTACT } from '../lib/legal'
import { SUPPORT_EMAIL, type EmailDraft } from '../lib/emailLinks'
import { composeEmail } from '../lib/emailChooser'
import { MistCard } from './CardArt'
import { RaiseTicketSheet } from './RaiseTicket'

// "Help & support" on the Profile tabs (shopper app, store app, owner portal):
// "Raise a ticket" (signed in only: components/RaiseTicket), who to write to for
// help and for privacy requests, as the Privacy Policy publishes them, and links
// to the policies.

function ContactRow({ icon, label, value, onPress }: { icon: IconName; label: string; value: string; onPress: () => void }) {
  useTheme()
  return (
    // One link per row (no button inside it), so the web never nests buttons.
    <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={`${label}: ${value}`}
      style={(st: any) => [x.row, st.hovered && x.rowHover]} {...hoverProps('own')}>
      <View style={x.icon}><Icon name={icon} size={18} color={Colors.secondary} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={x.label}>{label}</Text>
        <Text style={x.value}>{value}</Text>
      </View>
      <Icon name="chevron" size={18} color={Colors.textMuted} />
    </Pressable>
  )
}

export function SupportCard({ intro, supportDraft, business = false, title = 'Help & support', ticket = true }: {
  intro?: string
  /** Offer "Raise a ticket" (needs a sign-in; leave off where nobody is signed in). */
  ticket?: boolean
  /** The email "Email Atelier support" starts (subject and details support needs). */
  supportDraft?: Omit<EmailDraft, 'to'>
  /** Also link the Customer Data Protection Terms (store app, owner portal). */
  business?: boolean
  title?: string
}) {
  useTheme()
  const [raising, setRaising] = useState(false)
  // The two buttons sit side by side: where the card is too narrow for that (phones), without their icons.
  const [rowWidth, setRowWidth] = useState(0)
  const narrow = ticket && rowWidth > 0 && rowWidth < 330
  const writeSupport = () => composeEmail({ subject: 'Atelier support', ...supportDraft, to: SUPPORT_EMAIL })
  const writePrivacy = () => composeEmail({ to: PRIVACY_CONTACT.email, subject: 'Privacy request' })

  return (
    <MistCard>
      <View style={{ gap: Space.xs }}>
        <Text style={x.title}>{title}</Text>
        <Text style={x.muted}>
          {intro ?? (ticket
            ? 'Questions, problems or feedback? Raise a ticket and we’ll reply by email, or email Atelier support.'
            : 'Questions, problems or feedback? Email Atelier support and we’ll get back to you.')}
        </Text>
      </View>

      <View>
        <ContactRow icon="mail" label="Customer support" value={SUPPORT_EMAIL} onPress={writeSupport} />
        <ContactRow icon="shield" label="Privacy requests and grievances" value={PRIVACY_CONTACT.email} onPress={writePrivacy} />
      </View>

      <View style={x.links}>
        <Link href={LEGAL_PATHS.privacy} style={x.link}>Privacy Policy</Link>
        {business && <Link href={LEGAL_PATHS.dataProtection} style={x.link}>Data Protection Terms</Link>}
      </View>

      <View style={x.buttons} onLayout={(e) => setRowWidth(e.nativeEvent.layout.width)}>
        {ticket && <PillButton label="Raise a ticket" icon={narrow ? undefined : 'ticket'} size="sm" style={x.button} onPress={() => setRaising(true)} />}
        <PillButton label="Email Atelier support" icon={narrow ? undefined : 'mail'} variant={ticket ? 'outline' : 'primary'} size="sm" style={x.button} onPress={writeSupport} />
      </View>
      {ticket && <RaiseTicketSheet visible={raising} onClose={() => setRaising(false)} />}
    </MistCard>
  )
}

const x = themed(() => StyleSheet.create({
  title: { ...Typography.h3 },
  muted: { ...Typography.bodySmall, color: Colors.textMuted },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingVertical: Space.md, paddingHorizontal: Space.xs,
    borderTopWidth: 1, borderTopColor: Colors.border, borderRadius: Radius.sm,
  },
  rowHover: { backgroundColor: Colors.bgCard },
  icon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgCard },
  label: { ...Typography.caption },
  // Long addresses wrap instead of running off a phone screen.
  value: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.text, flexShrink: 1 },
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Space.lg, rowGap: Space.xs },
  link: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline', paddingVertical: Space.xs },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  button: { paddingHorizontal: Space.md },
}))
