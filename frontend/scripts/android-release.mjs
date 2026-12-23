// Local Android release build (no EAS): a signed .aab for Google Play and a
// signed .apk to install directly on a tablet.
//   npm run android:release -w frontend          # both
//   npm run android:release -w frontend -- aab   # only the Play bundle
//   npm run android:release -w frontend -- apk   # only the installable APK
// Needs JDK 17 (JAVA_HOME), the Android SDK (ANDROID_HOME) and the upload key
// in ~/.gradle/gradle.properties (see plugins/withAndroidReleaseSigning.js).
// The app's public settings come from .env.production (the live API).
// Before each Play upload, raise android.versionCode in app.json.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const which = process.argv[2] ?? 'both'
if (!['aab', 'apk', 'both'].includes(which)) {
  console.error('Usage: android-release.mjs [aab|apk|both]')
  process.exit(1)
}

const fail = (msg) => { console.error(`\n✖ ${msg}`); process.exit(1) }

if (!process.env.JAVA_HOME) fail('JAVA_HOME is not set (install JDK 17).')
if (!process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT) fail('ANDROID_HOME is not set (install the Android SDK).')
const gradleProps = join(process.env.GRADLE_USER_HOME ?? join(homedir(), '.gradle'), 'gradle.properties')
if (!existsSync(gradleProps) || !readFileSync(gradleProps, 'utf8').includes('ATELIER_UPLOAD_STORE_FILE')) {
  fail(`The upload key is not set up: add ATELIER_UPLOAD_* to ${gradleProps}.`)
}
for (const f of ['.env.local', '.env.production.local']) {
  if (existsSync(join(root, f))) fail(`${f} would override .env.production in a release build; move it away first.`)
}

const env = { ...process.env, ATELIER_RELEASE: '1', NODE_ENV: 'production' }
const run = (cmd, args, cwd) => {
  console.log(`\n▸ ${cmd} ${args.join(' ')}`)
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) fail(`${cmd} ${args.join(' ')} failed.`)
}

// Fresh native project from app.json + plugins (android/ is generated, never edited).
run('npx', ['expo', 'prebuild', '--platform', 'android', '--clean', '--no-install'], root)

const tasks = which === 'aab' ? ['bundleRelease'] : which === 'apk' ? ['assembleRelease'] : ['bundleRelease', 'assembleRelease']
// Full path: Windows may be set not to run programs from the current folder.
const gradlew = join(root, 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')
run(process.platform === 'win32' ? `"${gradlew}"` : gradlew, tasks, join(root, 'android'))

const out = join(root, 'android', 'app', 'build', 'outputs')

// R8 (app.json: enableMinifyInReleaseBuilds) renames classes; the mapping file
// turns crash stack traces back into real names. android/ is regenerated on the
// next build, so each release's mapping is kept outside it, by version code.
// The .aab carries it too (BUNDLE-METADATA), and Play Console reads it from there;
// upload this copy by hand (App bundle explorer → Downloads → ReTrace mapping file)
// only if Play Console says one is missing.
const appJson = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).expo
const mapping = join(out, 'mapping', 'release', 'mapping.txt')
let keptMapping = null
if (existsSync(mapping)) {
  const dir = join(homedir(), '.atelier', 'mappings', `${appJson.version}-${appJson.android.versionCode}`)
  mkdirSync(dir, { recursive: true })
  keptMapping = join(dir, 'mapping.txt')
  copyFileSync(mapping, keptMapping)
} else {
  console.warn('\n⚠ No R8 mapping file was made (is enableMinifyInReleaseBuilds on in app.json?).')
}

console.log('\n✔ Built:')
if (which !== 'apk') console.log(`  Play bundle: ${join(out, 'bundle', 'release', 'app-release.aab')}`)
if (which !== 'aab') console.log(`  Tablet APK:  ${join(out, 'apk', 'release', 'app-release.apk')}`)
if (keptMapping) console.log(`  R8 mapping:  ${keptMapping}  (versionCode ${appJson.android.versionCode})`)
