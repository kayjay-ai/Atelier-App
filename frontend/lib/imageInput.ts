import { Platform, Linking } from 'react-native'
import * as ImagePicker from 'expo-image-picker'
import * as FileSystem from 'expo-file-system/legacy'
import { captureFromWebcam, webcamPreferred } from './webCamera'
import { confirmDialog } from './ui'

/**
 * The camera or photos were refused (now, or earlier in the device's
 * Settings): say so in a window, with the way to turn access on.
 */
async function explainPermission(source: 'camera' | 'library') {
  const camera = source === 'camera'
  const open = await confirmDialog({
    title: camera ? 'Camera Access Is Off' : 'Photo Access Is Off',
    body: camera
      ? 'Atelier needs the camera to take a photo. Turn on camera access for Atelier in Settings, or choose a photo from the gallery instead.'
      : 'Atelier needs access to your photos to pick one. Turn on photo access for Atelier in Settings.',
    confirmLabel: 'Open Settings',
    cancelLabel: 'Not now',
  })
  if (open) Linking.openSettings().catch(() => {})
}

// Camera or photo-library pick, returned as a data URI (what the API and the
// Storage upload both take). Works on native and web. On a phone or tablet's
// browser the camera option opens the device camera through the file input; on
// a laptop / desktop it opens the webcam window (lib/webCamera.tsx).
export async function pickImageDataUri(
  source: 'camera' | 'library',
  opts: { quality?: number; allowsEditing?: boolean } = {},
): Promise<string | null> {
  if (source === 'camera' && webcamPreferred()) {
    const shot = await captureFromWebcam(opts.quality ?? 0.85)
    if (shot !== 'upload') return shot
    source = 'library' // "Choose a file instead"
  }
  // The camera always needs permission. The photo library doesn't on Android:
  // launchImageLibraryAsync opens the system photo picker, and asking for
  // media access there would only prompt for storage access the app neither has
  // nor needs (Google Play photo policy; plugins/withPhotoPermissions.js).
  const needsPermission = Platform.OS !== 'web' && (source === 'camera' || Platform.OS === 'ios')
  if (needsPermission) {
    const perm = source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync()
    if (!perm.granted) {
      await explainPermission(source)
      return null
    }
  }

  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'],
    quality: opts.quality ?? 0.8,
    allowsEditing: opts.allowsEditing ?? false,
    base64: true,
  }
  const picked = source === 'camera'
    ? await ImagePicker.launchCameraAsync(options)
    : await ImagePicker.launchImageLibraryAsync(options)
  if (picked.canceled || !picked.assets[0]) return null

  const asset = picked.assets[0]
  if (asset.uri.startsWith('data:')) return asset.uri
  const mime = asset.mimeType ?? 'image/jpeg'
  if (asset.base64) return `data:${mime};base64,${asset.base64}`
  const raw = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 })
  return `data:${mime};base64,${raw}`
}
