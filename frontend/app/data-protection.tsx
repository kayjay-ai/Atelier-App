import { LegalDocument } from '../components/LegalDocument'
import { DATA_PROTECTION_TERMS } from '../lib/legal'

// /data-protection: the Customer Data Protection Terms for businesses (B2B).
// Public, no sign-in.
export default function DataProtectionScreen() {
  return <LegalDocument doc={DATA_PROTECTION_TERMS} />
}
