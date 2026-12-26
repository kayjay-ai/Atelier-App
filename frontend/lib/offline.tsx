import { useEffect } from 'react'
import { View, Text, Modal, StyleSheet, Platform } from 'react-native'
import { create } from 'zustand'
import { Colors, Typography, Space, Radius, Shadow, themed, useTheme } from './theme'
import { Icon, PillButton, Title } from './ui'

// "You're offline" for every part of the app. The web knows when the
// connection drops (the browser's online / offline events); everywhere a
// request to Atelier fails without an answer (lib/api reportNetworkFailure),
// the same window opens. It shows once per time the connection is lost, and
// closes by itself when the web browser is back online.

const useOffline = create<{ open: boolean; dismissed: boolean }>()(() => ({ open: false, dismissed: false }))

const web = Platform.OS === 'web'
const browserOffline = () => web && typeof navigator !== 'undefined' && navigator.onLine === false

/** A request got no answer at all (no connection, or the server unreachable). */
export function reportNetworkFailure() {
  const s = useOffline.getState()
  // On the web, believe the browser when it says it is online: then it was the
  // server, and the screen's own error says so.
  if (web && !browserOffline()) return
  if (!s.open && !s.dismissed) useOffline.setState({ open: true })
}

/** A request got through: the connection is back. */
export function reportNetworkOk() {
  const s = useOffline.getState()
  if (s.open || s.dismissed) useOffline.setState({ open: false, dismissed: false })
}

export function OfflineHost() {
  useTheme()
  const open = useOffline((s) => s.open)

  useEffect(() => {
    if (!web || typeof window === 'undefined') return
    const off = () => useOffline.setState({ open: true, dismissed: false })
    const on = () => useOffline.setState({ open: false, dismissed: false })
    window.addEventListener('offline', off)
    window.addEventListener('online', on)
    if (browserOffline()) off()
    return () => { window.removeEventListener('offline', off); window.removeEventListener('online', on) }
  }, [])

  if (!open) return null
  const close = () => useOffline.setState({ open: false, dismissed: true })
  const retry = () => {
    // On the web, stay open while the browser is still offline.
    if (browserOffline()) return
    useOffline.setState({ open: false, dismissed: false })
  }
  return (
    <Modal transparent animationType="fade" visible onRequestClose={close}>
      <View style={s.scrim}>
        <View style={s.dialog} accessibilityRole="alert" accessibilityViewIsModal>
          <View style={s.icon}><Icon name="offline" size={26} color={Colors.accentInk} /></View>
          <Title size="h2" align="center">You’re offline</Title>
          <Text style={s.body}>
            {web
              ? 'This device isn’t connected to the internet. Try again when you’re connected — nothing you’ve saved is lost.'
              : 'Atelier couldn’t connect. Check this device’s Wi-Fi or mobile data, then try again.'}
          </Text>
          <View style={s.actions}>
            <PillButton label="Close" variant="ghost" size="sm" onPress={close} />
            <PillButton label="Try again" icon="refresh" size="sm" onPress={retry} disabled={browserOffline()}
              disabledReason="Still offline. Try again when you’re connected." />
          </View>
        </View>
      </View>
    </Modal>
  )
}

const s = themed(() => StyleSheet.create({
  scrim: { flex: 1, backgroundColor: Colors.scrim, alignItems: 'center', justifyContent: 'center', padding: Space.base },
  dialog: {
    width: '100%', maxWidth: 400, backgroundColor: Colors.bgCard, borderRadius: Radius.xl, padding: Space.lg,
    alignItems: 'center', gap: Space.sm, ...Shadow.pop,
  },
  icon: { width: 56, height: 56, borderRadius: 28, backgroundColor: Colors.primarySubtle, alignItems: 'center', justifyContent: 'center', marginBottom: Space.xs },
  body: { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center', lineHeight: 21 },
  actions: { flexDirection: 'row', justifyContent: 'center', gap: Space.sm, marginTop: Space.base },
}))
