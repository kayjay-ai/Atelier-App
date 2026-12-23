// Config plugin: no broad photo or storage access on Android (Google Play's
// photo and video permissions policy).
//
// Photos are picked with Android's system photo picker (expo-image-picker's
// launchImageLibraryAsync uses PickVisualMedia, with the Google Play services
// backport on older phones), which needs no permission at all. The app also
// never asks for media-library access (lib/imageInput.ts). expo-image-picker's
// own manifest still declares storage permissions up to Android 12, so:
//   - READ_EXTERNAL_STORAGE is removed: nothing reads shared storage.
//   - WRITE_EXTERNAL_STORAGE is kept only up to Android 9 (API 28): there the
//     library's camera check (launchCameraAsync) still requires it. From
//     Android 10 the camera needs only CAMERA, and the photo is written to the
//     app's own cache.
// READ_MEDIA_IMAGES / READ_MEDIA_VIDEO are never declared.
const { withAndroidManifest } = require('expo/config-plugins')

const READ = 'android.permission.READ_EXTERNAL_STORAGE'
const WRITE = 'android.permission.WRITE_EXTERNAL_STORAGE'
const CAMERA_NEEDS_WRITE_UNTIL = '28'

module.exports = function withPhotoPermissions(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest
    manifest.$ = { ...manifest.$, 'xmlns:tools': 'http://schemas.android.com/tools' }
    const others = (manifest['uses-permission'] ?? []).filter((p) => ![READ, WRITE].includes(p.$?.['android:name']))
    manifest['uses-permission'] = [
      ...others,
      { $: { 'android:name': READ, 'tools:node': 'remove' } },
      { $: { 'android:name': WRITE, 'android:maxSdkVersion': CAMERA_NEEDS_WRITE_UNTIL, 'tools:replace': 'android:maxSdkVersion' } },
    ]
    return cfg
  })
}
