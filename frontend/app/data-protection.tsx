import { LegalDocument } from '../components/LegalDocument'
import { DATA_PROTECTION_TERMS } from '../lib/legal'
import { useTheme } from '../lib/theme'

// /data-protection: the Customer Data Protection Terms for businesses (B2B).
// Public, no sign-in.
export default function DataProtectionScreen() {
  useTheme()
  return <LegalDocument doc={DATA_PROTECTION_TERMS} />
}
