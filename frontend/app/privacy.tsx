import { LegalDocument } from '../components/LegalDocument'
import { PRIVACY_POLICY } from '../lib/legal'
import { useTheme } from '../lib/theme'

// /privacy: the Atelier privacy policy. Public, no sign-in (app stores and
// Google sign-in review link to it).
export default function PrivacyScreen() {
  useTheme()
  return <LegalDocument doc={PRIVACY_POLICY} />
}
