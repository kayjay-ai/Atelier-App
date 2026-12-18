import { VerifyFlow } from '../../components/owner/VerifyFlow'
import { useTheme } from '../../lib/theme'

// First-time activation: store code + email → emailed code → create password.
export default function OwnerActivate() {
  useTheme()
  return <VerifyFlow purpose="activation" />
}
