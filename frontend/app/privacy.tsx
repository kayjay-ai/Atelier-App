import { LegalDocument } from '../components/LegalDocument'
import { PRIVACY_POLICY } from '../lib/legal'

// /privacy: the Atelier privacy policy. Public, no sign-in (app stores and
// Google sign-in review link to it).
export default function PrivacyScreen() {
  return <LegalDocument doc={PRIVACY_POLICY} />
}
