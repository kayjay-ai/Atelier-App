import { useState, type ReactNode } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { Link, router, usePathname } from 'expo-router'
import { auth } from '../lib/auth'
import { upsertProfile } from '../lib/cloud'
import { deleteAccount, giveConsent } from '../lib/api'
import { LEGAL_PATHS, PRIVACY_CONTACT } from '../lib/legal'
import { useProfileStore } from '../lib/store'
import { Colors, Space, Typography, Weight, useTheme } from '../lib/theme'
import { Checkbox, Notice, PillButton, Sheet, TextLink, confirmDialog } from '../lib/ui'
import { DateOfBirthField, dobFromIso, isUnderAge, parseAdultDob, UNDER_AGE_MESSAGE, type DobValue } from './DateOfBirthField'

// The steps a personal account must finish before the shopper app is usable,
// as the privacy policy describes them ("Atelier asks you to confirm that you
// are 18 or older"; "we ask for your consent before processing your photos and
// measurements"). One sheet over the app that can't be closed; the only other
// way out is signing out.
//   dob       no date of birth yet (Google / Apple sign-up; the email form asks on sign-up)
//   underAge  the saved date of birth is under 18 (saved before the age rule)
//   consent   no consent yet, or withdrawn by Privacy > Delete my photos
// The API enforces the same rules (backend lib/consent.mjs). Each step is
// skipped while the database lacks its columns (b2c-app.sql, shopper-consent.sql).
// It steps aside on the Privacy Policy page, so the shopper can read it first.

type Step = 'dob' | 'underAge' | 'consent' | null

export function AccountGate() {
  useTheme()
  const { loaded, ownerId, dobTracked, dateOfBirth, consentTracked, consentAt } = useProfileStore()
  const pathname = usePathname()

  let step: Step = null
  if (loaded && ownerId) {
    if (dobTracked && !dateOfBirth) step = 'dob'
    else if (isUnderAge(dateOfBirth)) step = 'underAge'
    else if (consentTracked && !consentAt) step = 'consent'
  }
  const visible = step !== null && pathname !== LEGAL_PATHS.privacy

  const title = step === 'underAge' ? 'Atelier is for adults' : step === 'consent' ? 'Before you start' : 'Your date of birth'
  return (
    <Sheet visible={visible} title={title} onClose={() => {}} closeDisabled width={step === 'consent' ? 500 : 440}>
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: Space.base }} keyboardShouldPersistTaps="handled">
        {step === 'consent' ? <ConsentStep /> : step ? <DobStep underAge={step === 'underAge'} /> : null}
      </ScrollView>
    </Sheet>
  )
}

const muted = () => [Typography.bodySmall, { color: Colors.textMuted }]

function SignOut() {
  async function signOut() {
    const ok = await confirmDialog({
      title: 'Sign out?',
      body: 'You can sign back in any time with your email.',
      confirmLabel: 'Sign out', caution: true,
    })
    if (ok) await auth.signOut()
  }
  return <TextLink label="Sign out" onPress={signOut} style={{ alignSelf: 'center' }} />
}

// ─── Date of birth (missing, or under 18) ─────────────────────────────────────
function DobStep({ underAge }: { underAge: boolean }) {
  useTheme()
  const saved = useProfileStore((s) => s.dateOfBirth)
  const [dob, setDob] = useState<DobValue>(underAge ? dobFromIso(saved) : { day: '', month: '', year: '' })
  const [busy, setBusy] = useState<null | 'save' | 'delete'>(null)
  const [error, setError] = useState<string | null>(null)

  async function save() {
    setError(null)
    // An under-18 date is never saved: Atelier keeps no account details for children.
    const parsed = parseAdultDob(dob)
    if ('error' in parsed) { setError(parsed.error); return }
    setBusy('save')
    try {
      const { data } = await auth.getSession()
      const user = data.session?.user
      if (!user) throw new Error('your session ended — sign in again')
      await upsertProfile(user.id, user.email ?? '', { dateOfBirth: parsed.iso })
      useProfileStore.getState().setAccount({ dateOfBirth: parsed.iso })
    } catch (e: any) {
      setError(`Couldn't save — ${e?.message ?? 'please try again'}.`)
    } finally {
      setBusy(null)
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Delete your account?',
      body: 'Your account, photos, measurements, history and any credits are removed permanently. This can’t be undone.',
      confirmLabel: 'Delete account', danger: true,
    })
    if (!ok) return
    setBusy('delete')
    setError(null)
    try {
      await deleteAccount()
      await auth.signOut()
      router.replace('/auth')
    } catch (e: any) {
      setError(e?.message ?? 'Could not delete your account.')
      setBusy(null)
    }
  }

  return (
    <>
      <Text style={muted()}>
        {underAge
          ? `${UNDER_AGE_MESSAGE} The date of birth on your account says you’re under 18. If it’s wrong, correct it below. If it’s right, please delete your account: your photos and details are removed with it.`
          : `${UNDER_AGE_MESSAGE} We ask once, and it also helps us tailor advice.`}
      </Text>
      <View style={{ gap: 6 }}>
        <DateOfBirthField value={dob} onChange={setDob} />
      </View>
      {error && <Notice tone="error" text={error} />}
      <PillButton label={underAge ? 'Save date of birth' : 'Continue'} onPress={save} loading={busy === 'save'} disabled={!!busy} />
      {underAge && (
        <PillButton label="Delete my account" icon="trash" variant="outline" onPress={remove} loading={busy === 'delete'} disabled={!!busy} />
      )}
      <SignOut />
    </>
  )
}

// ─── Consent ──────────────────────────────────────────────────────────────────
function Point({ children }: { children: ReactNode }) {
  useTheme()
  return (
    <View style={{ flexDirection: 'row', gap: Space.md }}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: Colors.primary, marginTop: 8 }} />
      <Text style={[Typography.bodySmall, { color: Colors.text, flex: 1 }]}>{children}</Text>
    </View>
  )
}

function ConsentStep() {
  useTheme()
  const [adult, setAdult] = useState(false)
  const [agree, setAgree] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function accept() {
    setBusy(true)
    setError(null)
    try {
      const { consentAt } = await giveConsent()
      useProfileStore.getState().setAccount({ consentAt })
    } catch (e: any) {
      setError(e?.message ?? 'That didn’t go through. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Text style={[Typography.body, { color: Colors.text }]}>
        Atelier uses the photos you choose and the measurements you enter to create try-ons and give you size and style advice.
      </Text>
      <View style={{ gap: Space.sm }}>
        <Point>Your photos and try-on previews are kept in private storage until you delete them.</Point>
        <Point>To make each result, the photo and details that feature needs are sent to Google’s Gemini AI service, which works for us and doesn’t use them to train its models.</Point>
        <Point>We use them only for the features you ask for. We don’t sell your personal data, and we don’t use your photos or measurements to train our own AI models.</Point>
        <Point>
          You can withdraw your consent at any time by deleting your photos in Profile › Privacy, or by writing to {PRIVACY_CONTACT.email}.
        </Point>
      </View>
      <View style={{ gap: Space.xs }}>
        <Checkbox checked={adult} onChange={setAdult} label="I’m 18 or older." />
        <Checkbox checked={agree} onChange={setAgree}
          label="I agree to Atelier processing my photos and measurements for these features, as the Privacy Policy describes." />
      </View>
      <Link href={LEGAL_PATHS.privacy} style={[Typography.bodySmall, Weight.semibold, { color: Colors.secondary, textDecorationLine: 'underline' }]}>
        Read the Privacy Policy
      </Link>
      {error && <Notice tone="error" text={error} />}
      <PillButton label="Agree and continue" onPress={accept} loading={busy} disabled={!adult || !agree || busy} />
      <SignOut />
    </>
  )
}
