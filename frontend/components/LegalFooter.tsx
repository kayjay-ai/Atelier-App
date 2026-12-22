import { View, Text, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import { Link } from 'expo-router'
import { Colors, Typography, Space, Weight, themed, useTheme } from '../lib/theme'
import { COMPANY, LEGAL_PATHS, PRIVACY_CONTACT } from '../lib/legal'
import { SUPPORT_EMAIL } from '../lib/emailLinks'
import { composeEmail } from '../lib/emailChooser'

// The footer at the end of every page: the legal links, who to write to, and
// the company line, as large sites set it. Centred, so it reads the same on a
// phone, a tablet and a computer; the links wrap onto more lines on a phone.
// On the web the links are real <a href> links (search engines and Google's
// app review look for the privacy policy link).
//
//   business  also link the Customer Data Protection Terms (store app, owner portal);
//             otherwise link /delete-account (shoppers; Google Play asks for it)
//   compact   links and company line only (under sign-in forms)
//   tone      'dark' on the charcoal stage (Style tab)

export function LegalFooter({ business = false, compact = false, tone = 'light', style }: {
  business?: boolean; compact?: boolean; tone?: 'light' | 'dark'; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const dark = tone === 'dark'
  const ink = dark ? Colors.textOnDark : Colors.secondary
  const muted = dark ? Colors.textOnDarkMuted : Colors.textMuted
  const rule = dark ? 'rgba(236,228,225,0.16)' : Colors.border
  const link = [f.link, { color: ink }]
  const email = (to: string, subject: string) => (
    <Text style={[f.email, { color: ink }]} accessibilityRole="link" accessibilityLabel={`Email ${to}`}
      onPress={() => composeEmail({ to, subject })}>{to}</Text>
  )

  return (
    <View style={[f.wrap, { borderTopColor: rule }, style]}>
      <View style={f.links}>
        <Link href={LEGAL_PATHS.privacy} style={link}>Privacy Policy</Link>
        {business && <Link href={LEGAL_PATHS.dataProtection} style={link}>Data Protection Terms</Link>}
        {!business && <Link href="/delete-account" style={link}>Delete your account</Link>}
        <Text style={link} accessibilityRole="link" onPress={() => composeEmail({ to: SUPPORT_EMAIL, subject: 'Atelier support' })}>
          Contact support
        </Text>
      </View>

      {!compact && (
        <View style={f.contacts}>
          <Text style={[f.line, { color: muted }]}>Customer support: {email(SUPPORT_EMAIL, 'Atelier support')}</Text>
          <Text style={[f.line, { color: muted }]}>
            Privacy requests and grievances: {email(PRIVACY_CONTACT.email, 'Privacy request')}
          </Text>
        </View>
      )}

      <Text style={[f.line, f.company, { color: muted }]}>
        © {new Date().getFullYear()} {COMPANY.legalName} · {COMPANY.city}
      </Text>
    </View>
  )
}

const f = themed(() => StyleSheet.create({
  wrap: { borderTopWidth: 1, paddingTop: Space.lg, paddingBottom: Space.sm, gap: Space.md, alignItems: 'center' },
  // Gaps instead of separators, so a wrapped line never starts or ends with a dot.
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: Space.lg, rowGap: Space.xs },
  // Padding makes each link a comfortable finger target on phones and tablets.
  link: { ...Typography.bodySmall, ...Weight.semibold, paddingVertical: Space.sm },
  contacts: { gap: Space.xs, alignItems: 'center' },
  line: { ...Typography.caption, textAlign: 'center' },
  email: { ...Weight.medium, textDecorationLine: 'underline' },
  company: { marginTop: Space.xs },
}))
