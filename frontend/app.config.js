// Build-time additions to app.json (Expo reads app.json, then passes it here).
//
// Android plain-HTTP ("cleartext") traffic is allowed only for the EAS
// `development` and `preview` profiles and for local development runs: those
// talk to a laptop on the LAN (http://<LAN-IP>:8787). Store builds use HTTPS
// only: the EAS `production` profile and any other profile, and local release
// builds (scripts/android-release.mjs sets ATELIER_RELEASE=1).
// EAS sets EAS_BUILD_PROFILE during a build.
module.exports = ({ config }) => {
  const profile = process.env.EAS_BUILD_PROFILE
  const release = process.env.ATELIER_RELEASE === '1'
  const allowHttp = !release && (!profile || profile === 'development' || profile === 'preview')
  const plugins = (config.plugins ?? []).map((plugin) => {
    if (!Array.isArray(plugin) || plugin[0] !== 'expo-build-properties') return plugin
    const [name, options = {}] = plugin
    return [name, { ...options, android: { ...(options.android ?? {}), usesCleartextTraffic: allowHttp } }]
  })
  // Local release builds: sign with the upload key from ~/.gradle/gradle.properties.
  plugins.push('./plugins/withAndroidReleaseSigning')
  // Android: photos come from the system photo picker; no broad storage access.
  plugins.push('./plugins/withPhotoPermissions')
  return { ...config, plugins }
}
