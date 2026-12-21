import { useEffect, useState } from 'react'
import { View, Text, Modal, StyleSheet, Platform, AppState, Linking } from 'react-native'
import * as Application from 'expo-application'
import { Colors, Typography, Space, Radius, Shadow, themed, useTheme } from './theme'
import { Icon, PillButton, Title } from './ui'
import { fetchVersionPolicy, isOlder, type VersionPolicy } from './appVersion'

// "Please update" for installed apps (iPad / phone) older than the server
// allows (lib/appVersion.ts). It can't be closed: an old build may no longer
// work with the API. Checked at start and each time the app comes back to the
// front. The web never shows it.

const API = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8787'

export function UpdateGateHost() {
  useTheme()
  const [policy, setPolicy] = useState<VersionPolicy | null>(null)

  useEffect(() => {
    if (Platform.OS === 'web') return
    let live = true
    const check = () => fetchVersionPolicy(API).then((p) => { if (live && p) setPolicy(p) })
    check()
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') check() })
    return () => { live = false; sub.remove() }
  }, [])

  const current = Application.nativeApplicationVersion
  if (Platform.OS === 'web' || !policy || !isOlder(current, policy.minVersion)) return null

  const url = Platform.OS === 'ios' ? policy.storeUrl.ios : policy.storeUrl.android
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => {}}>
      <View style={s.scrim}>
        <View style={s.dialog} accessibilityRole="alert" accessibilityViewIsModal>
          <View style={s.icon}><Icon name="download" size={26} color={Colors.accentInk} /></View>
          <Title size="h2" align="center">Update Atelier</Title>
          <Text style={s.body}>
            {url
              ? `This version (${current}) no longer works. Install the latest version to keep using Atelier — your account and saved work stay as they are.`
              : `This version (${current}) no longer works. Install the latest version from the same place you got this one — your account and saved work stay as they are.`}
          </Text>
          {url ? (
            <View style={s.actions}>
              <PillButton label="Update" icon="download" size="sm" onPress={() => { Linking.openURL(url).catch(() => {}) }} />
            </View>
          ) : null}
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
