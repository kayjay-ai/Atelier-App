import { VerifyFlow } from '../../components/owner/VerifyFlow'
import { useTheme } from '../../lib/theme'

// Forgot password: the same steps as activation, ending in "Set a new password".
export default function OwnerForgot() {
  useTheme()
  return <VerifyFlow purpose="reset" />
}
