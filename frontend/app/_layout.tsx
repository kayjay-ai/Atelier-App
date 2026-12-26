import { useEffect, useState } from 'react'
import { Platform, Text, TouchableOpacity, View } from 'react-native'
import { Stack, type ErrorBoundaryProps } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useFonts } from 'expo-font'
import { Colors, NATIVE_FONTS, loadSavedColorScheme, setColorScheme, useTheme } from '../lib/theme'
import { DialogHost, ToastHost } from '../lib/ui'
import { EmailChooserHost } from '../lib/emailChooser'
import { WebCameraHost } from '../lib/webCamera'
import { OfflineHost } from '../lib/offline'
import { UpdateGateHost } from '../lib/updateGate'
import { ThemeVeil } from '../lib/themeTransition'
import { auth } from '../lib/auth'
import { useAccountStore } from '../lib/account'
import { useStoreSession } from '../lib/b2b'
import { stopHeartbeat } from '../lib/heartbeat'
import { useOwnerStore } from '../lib/owner'
import { useProfileStore, useGarmentStore, useMembershipStore, useTryOnCacheStore } from '../lib/store'

// The typefaces on iPad / phone (the web loads them through CSS in +html.tsx).
const NATIVE_FONT_FILES: Record<string, number> = Platform.OS === 'web' ? {} : {
  [NATIVE_FONTS.regular]: require('../assets/fonts/Outfit-Regular.ttf'),
  [NATIVE_FONTS.medium]: require('../assets/fonts/Outfit-Medium.ttf'),
  [NATIVE_FONTS.semibold]: require('../assets/fonts/Outfit-SemiBold.ttf'),
  [NATIVE_FONTS.display]: require('../assets/fonts/Alta-Regular.otf'),
}

// A screen that throws while drawing shows this instead of a blank app
// (expo-router catches it here, for every route). Plain views only: whatever
// broke may be part of the shared kit.
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  console.error('[Atelier] screen crashed:', error?.message)
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 16, backgroundColor: Colors.bg }}>
      <Text style={{ fontSize: 20, fontWeight: '600', color: Colors.text, textAlign: 'center' }}>Something went wrong</Text>
      <Text style={{ fontSize: 15, lineHeight: 22, color: Colors.textMuted, textAlign: 'center', maxWidth: 360 }}>
        This screen couldn’t open. Your photos, credits and history are safe. Please try again.
      </Text>
      <TouchableOpacity onPress={retry} accessibilityRole="button"
        style={{ paddingVertical: 12, paddingHorizontal: 28, borderRadius: 999, backgroundColor: Colors.secondary }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: Colors.onSecondary }}>Try again</Text>
      </TouchableOpacity>
    </View>
  )
}

export default function RootLayout() {
  const { dark } = useTheme()
  const [fontsLoaded, fontError] = useFonts(NATIVE_FONT_FILES)
  // The light / dark choice saved on this device. Native waits for it (a
  // moment, with the fonts) so nothing is drawn in the wrong scheme. The web
  // draws light first, as the static HTML was, then switches.
  const [schemeReady, setSchemeReady] = useState(Platform.OS === 'web')
  useEffect(() => {
    let live = true
    loadSavedColorScheme().then((saved) => {
      if (!live) return
      setColorScheme(saved ?? 'light', { remember: false })
      setSchemeReady(true)
      if (Platform.OS === 'web') {
        requestAnimationFrame(() => document.documentElement.setAttribute('data-theme-ready', ''))
      }
    })
    return () => { live = false }
  }, [])

  // A different login on the same device must never inherit the previous
  // account's interface (B2B ↔ B2C) or in-store working state.
  useEffect(() => {
    const { data: { subscription } } = auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        stopHeartbeat()
        useAccountStore.getState().clear()
        useStoreSession.getState().reset()
        useProfileStore.getState().reset()
        useProfileStore.getState().setOwner(null)
        useGarmentStore.getState().clear()
        useMembershipStore.getState().setMembership(null)
        useTryOnCacheStore.getState().clear()
        useOwnerStore.getState().clear()
      }
    })
    return () => subscription.unsubscribe()
  }, [])

  // Native: wait for the typefaces (a moment, from the app bundle) so text
  // never reflows; a font that fails to load falls back to the system face.
  if (Platform.OS !== 'web' && ((!fontsLoaded && !fontError) || !schemeReady)) {
    return <View style={{ flex: 1, backgroundColor: Colors.bg }} />
  }

  return (
    <View style={{ flex: 1, backgroundColor: Colors.bg }}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false, animation: Platform.OS === 'web' ? 'none' : 'fade', contentStyle: { backgroundColor: Colors.bg } }}>
        <Stack.Screen name="index"  options={{ headerShown: false }} />
        <Stack.Screen name="auth"   options={{ headerShown: false }} />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="store"  options={{ headerShown: false }} />
        <Stack.Screen name="owner"  options={{ headerShown: false }} />
        <Stack.Screen name="invite" options={{ headerShown: false }} />
        {/* Paying on the website from the Android app (web only). */}
        <Stack.Screen name="checkout" options={{ headerShown: false, title: 'Checkout' }} />
        {/* What Atelier is, for people who aren't signed in (Google's sign-in review). */}
        <Stack.Screen name="about" options={{ headerShown: false, title: 'NexoQuasar Atelier' }} />
        {/* Public legal pages, linked from the footer on every page. */}
        <Stack.Screen name="privacy" options={{ headerShown: false, title: 'Privacy Policy' }} />
        <Stack.Screen name="data-protection" options={{ headerShown: false, title: 'Data Protection Terms' }} />
        <Stack.Screen name="delete-account" options={{ headerShown: false, title: 'Delete your account' }} />
      </Stack>
      {/* Toasts and dialogs for every part of the app (shopper, store, owner). */}
      <ToastHost />
      <DialogHost />
      <EmailChooserHost />
      <WebCameraHost />
      <OfflineHost />
      {/* Installed apps older than the server allows must update (lib/updateGate). */}
      <UpdateGateHost />
      {/* Eases the change between light and dark (lib/themeTransition). */}
      <ThemeVeil />
    </View>
  )
}
