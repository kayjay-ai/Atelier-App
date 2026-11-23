// Config plugin: sign local Android release builds with Atelier's upload key.
//
// `expo prebuild` writes android/ afresh, and its template signs release builds
// with the public debug key, which Google Play rejects. This plugin points the
// release build at the upload key instead. The key's location and passwords are
// never in the repo: they are Gradle properties in ~/.gradle/gradle.properties
//   ATELIER_UPLOAD_STORE_FILE=C:/Users/<you>/.atelier/atelier-upload.keystore
//   ATELIER_UPLOAD_STORE_PASSWORD=...
//   ATELIER_UPLOAD_KEY_ALIAS=atelier-upload
//   ATELIER_UPLOAD_KEY_PASSWORD=...
// Without them a release build stops with an error rather than ship debug-signed.
// EAS builds are left alone: EAS signs with the credentials it manages.
const { withAppBuildGradle } = require('expo/config-plugins')

const RELEASE_SIGNING = `
        release {
            if (project.hasProperty('ATELIER_UPLOAD_STORE_FILE')) {
                storeFile file(ATELIER_UPLOAD_STORE_FILE)
                storePassword ATELIER_UPLOAD_STORE_PASSWORD
                keyAlias ATELIER_UPLOAD_KEY_ALIAS
                keyPassword ATELIER_UPLOAD_KEY_PASSWORD
            }
        }`

const GUARD = `
// Atelier: never build a release signed with the debug key.
gradle.taskGraph.whenReady { graph ->
    if (!project.hasProperty('ATELIER_UPLOAD_STORE_FILE') && graph.allTasks.any { it.name ==~ /(assemble|bundle)Release/ }) {
        throw new GradleException('Release signing is not set up: add ATELIER_UPLOAD_* to ~/.gradle/gradle.properties (see frontend/plugins/withAndroidReleaseSigning.js).')
    }
}
`

module.exports = function withAndroidReleaseSigning(config) {
  if (process.env.EAS_BUILD) return config
  return withAppBuildGradle(config, (cfg) => {
    let src = cfg.modResults.contents
    if (src.includes('ATELIER_UPLOAD_STORE_FILE')) return cfg

    // 1. A release signing config next to the template's debug one.
    const signing = /signingConfigs\s*\{\s*\n(\s*)debug\s*\{[^}]*\}/
    if (!signing.test(src)) throw new Error('withAndroidReleaseSigning: signingConfigs block not found in app/build.gradle')
    src = src.replace(signing, (m) => m + RELEASE_SIGNING)

    // 2. The release build type uses it instead of the debug key.
    const releaseType = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig\s+signingConfigs\.debug/
    if (!releaseType.test(src)) throw new Error('withAndroidReleaseSigning: release buildType signingConfig not found in app/build.gradle')
    src = src.replace(releaseType, '$1signingConfig signingConfigs.release')

    cfg.modResults.contents = src + GUARD
    return cfg
  })
}
