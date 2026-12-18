import { Redirect } from 'expo-router'
import { useTheme } from '../../lib/theme'

export default function OwnerIndex() {
  useTheme()
  return <Redirect href="/owner/home" />
}
