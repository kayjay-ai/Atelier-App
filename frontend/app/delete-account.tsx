import { LegalDocument } from '../components/LegalDocument'
import { DELETE_ACCOUNT_PAGE } from '../lib/deleteAccountPage'
import { useTheme } from '../lib/theme'

// /delete-account: how to delete an Atelier account and its data. Public, no
// sign-in: Google Play's Data safety form links to it.
export default function DeleteAccountScreen() {
  useTheme()
  return <LegalDocument doc={DELETE_ACCOUNT_PAGE} />
}
