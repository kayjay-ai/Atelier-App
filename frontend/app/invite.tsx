import { useEffect, useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { ApiError, acceptStoreInvite, fetchStoreInvite, sendStoreInviteCode, type StoreInvite } from '../lib/api'
import { dropOwnerSession, passwordOk, usePrefill } from '../lib/owner'
import { auth } from '../lib/auth'
import { useAccountStore } from '../lib/account'
import { Colors, Typography, Space, Weight, themed, useTheme } from '../lib/theme'
import { Loading } from '../lib/ui'
import { AuthShell } from '../components/owner/AuthShell'
import { Banner, Btn, Field, OtpInput, PasswordChecklist, PasswordField } from '../components/owner/kit'

// ─── A store manager accepts an owner's invite (/invite?token=…) ──────────────
// Store and email come prefilled from the invite. Accepting sets up the store
// login and moves the store Invited → Pending; the manager is then signed in to
// the store app on Plan & Credits to buy a package.
//   • The manager asks for a 6-digit code by email, then enters it with the
//     password they choose. The code proves the inbox (the link alone doesn't:
//     the owner can copy it), so it sets the password of a new email or of one
//     that already has an Atelier account, as Forgot password would.
//   • An existing account may instead accept with its current password.

export default function AcceptInvite() {
  useTheme()
  const { token } = useLocalSearchParams<{ token?: string }>()
  const [invite, setInvite] = useState<StoreInvite | null>(null)
  const [problem, setProblem] = useState<{ text: string; code: string | null } | null>(null)
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const existing = !!(invite?.signInRequired ?? invite?.hasAccount)
  // An existing account chose to accept with its current password instead of a code.
  const [useCurrent, setUseCurrent] = useState(false)
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [sending, setSending] = useState(false)
  const [resendIn, setResendIn] = useState(0)

  useEffect(() => {
    if (resendIn <= 0) return
    const t = setTimeout(() => setResendIn((n) => n - 1), 1000)
    return () => clearTimeout(t)
  }, [resendIn])

  useEffect(() => {
    if (!token) { setProblem({ text: 'This invite is no longer valid. Ask the owner for a new one.', code: 'invalid_invite' }); return }
    fetchStoreInvite(String(token))
      .then(setInvite)
      .catch((e) => setProblem({ text: e?.message ?? 'Couldn’t open this invite.', code: e instanceof ApiError ? e.code : null }))
  }, [token])

  function toSignIn(email?: string, notice?: string) {
    usePrefill.getState().put({ storeEmail: email, notice })
    router.replace('/auth')
  }

  async function openStoreApp(email: string, storeName: string) {
    try {
      const account = await useAccountStore.getState().load()
      if (account?.type !== 'b2b_company') throw new Error('not a store login')
      router.replace('/store/plan')
    } catch {
      toSignIn(email, `You’re all set. Sign in to open ${storeName}.`)
    }
  }

  // An existing account: sign in as it, then accept with that session.
  async function acceptSignedIn() {
    if (!invite || !token || !pw) return
    setBusy(true); setProblem(null)
    // This browser now belongs to the store manager: forget any other login on
    // it first (e.g. the owner who sent the invite, testing on the same computer).
    await dropOwnerSession()
    const { error } = await auth.signInWithPassword({ email: invite.managerEmail, password: pw })
    if (error) {
      setProblem({ text: 'That password isn’t right. If you forgot it, choose “Set a new password with a code instead” below.', code: 'bad_password' })
      setBusy(false)
      return
    }
    let r: Awaited<ReturnType<typeof acceptStoreInvite>>
    try {
      r = await acceptStoreInvite(String(token), undefined, true)
    } catch (e: any) {
      setProblem({ text: e?.message ?? 'Couldn’t accept the invite. Try again.', code: e instanceof ApiError ? e.code : null })
      setBusy(false)
      return
    }
    await openStoreApp(r.email, r.storeName)
  }

  // Step 1 of the code way: email the manager a code.
  async function sendCode() {
    if (!token || sending || resendIn > 0) return
    setSending(true); setProblem(null)
    try {
      const r = await sendStoreInviteCode(String(token))
      setCodeSent(true)
      setCode('')
      setResendIn(r.resendInSec || 60)
    } catch (e: any) {
      setProblem({ text: e?.message ?? 'Couldn’t send the code. Try again.', code: e instanceof ApiError ? e.code : null })
    } finally {
      setSending(false)
    }
  }

  // Step 2: the code and the chosen password set up the store login.
  async function acceptWithCode() {
    if (!invite || !token) return
    if (code.length !== 6 || !passwordOk(pw) || pw !== pw2) return
    setBusy(true); setProblem(null)
    let r: Awaited<ReturnType<typeof acceptStoreInvite>>
    try {
      r = await acceptStoreInvite(String(token), pw, false, code)
    } catch (e: any) {
      setProblem({ text: e?.message ?? 'Couldn’t accept the invite. Try again.', code: e instanceof ApiError ? e.code : null })
      setBusy(false)
      return
    }
    // Forget any other login on this browser (see acceptSignedIn).
    await dropOwnerSession()
    const { error } = await auth.signInWithPassword({ email: r.email, password: pw })
    if (error) { toSignIn(r.email, `You’re all set. Sign in with your new password to open ${r.storeName}.`); return }
    await openStoreApp(r.email, r.storeName)
  }

  if (!invite && !problem) return <Loading label="Opening your invite…" />

  if (!invite) {
    return (
      <AuthShell title="Store invite" showSwitch={false}>
        <Banner tone="error" text={problem!.text} />
        {problem!.code === 'already_accepted' && <Btn label="Go to sign in" onPress={() => toSignIn()} style={{ marginTop: Space.lg }} />}
      </AuthShell>
    )
  }

  const match = pw2.length > 0 && pw === pw2
  const first = invite.managerName.split(' ')[0]
  return (
    <AuthShell
      title={`Welcome${first ? `, ${first}` : ''}`} showSwitch={false}
      subtitle={`${invite.organization || 'Your owner'} invited you to manage ${invite.storeName}${invite.city ? ` (${invite.city})` : ''} on Atelier.`}
    >
      <Field label="Store" value={invite.storeName} editable={false} />
      <Field label="Your email (the store’s login)" value={invite.managerEmail} editable={false} />

      {existing && useCurrent ? (
        <>
          <View style={{ marginTop: Space.md }}>
            <Banner tone="info" text="This email already has an Atelier account. Enter its password to accept the invite. It stays the password for this email." />
          </View>
          <PasswordField label="Your Atelier password" value={pw} onChangeText={setPw} autoComplete="current-password" onSubmitEditing={acceptSignedIn} />
          <Text style={s.switch} onPress={() => { setUseCurrent(false); setPw('') }} accessibilityRole="link">
            Set a new password with a code instead
          </Text>
        </>
      ) : !codeSent ? (
        <>
          <View style={{ marginTop: Space.md }}>
            <Banner tone="info" text={existing
              ? `This email already has an Atelier account. We’ll email a 6-digit code to ${invite.managerEmail}; with it you set the password for this email.`
              : `We’ll email a 6-digit code to ${invite.managerEmail} to confirm it’s yours. Then you choose your password.`} />
          </View>
          {existing && (
            <Text style={s.switch} onPress={() => { setUseCurrent(true); setPw(''); setProblem(null) }} accessibilityRole="link">
              I know my current password
            </Text>
          )}
        </>
      ) : (
        <>
          <Text style={s.label}>Enter the 6-digit code we sent to {invite.managerEmail}.</Text>
          <OtpInput value={code} onChange={setCode} onComplete={() => {}} disabled={busy} error={problem?.code === 'bad_code'} />
          <Text style={[s.switch, resendIn > 0 && s.muted]} onPress={resendIn > 0 ? undefined : sendCode} accessibilityRole="link">
            {resendIn > 0 ? `Send a new code in ${resendIn}s` : sending ? 'Sending…' : 'Send a new code'}
          </Text>
          <PasswordField label={existing ? 'New password' : 'Create a password'} value={pw} onChangeText={setPw} autoComplete="new-password" />
          <PasswordChecklist password={pw} />
          <PasswordField
            label="Confirm password" value={pw2} onChangeText={setPw2} autoComplete="new-password"
            error={pw2.length > 0 && !match ? 'The passwords don’t match.' : null} onSubmitEditing={acceptWithCode}
          />
        </>
      )}

      {problem && <View style={{ marginTop: Space.md }}><Banner tone="error" text={problem.text} /></View>}
      {existing && useCurrent ? (
        <Btn label="Accept invite" onPress={acceptSignedIn} loading={busy} style={{ marginTop: Space.lg }} disabled={busy || !pw} />
      ) : !codeSent ? (
        <Btn label="Send verification code" onPress={sendCode} loading={sending} style={{ marginTop: Space.lg }} disabled={sending} />
      ) : (
        <Btn
          label="Set password and accept" onPress={acceptWithCode} loading={busy} style={{ marginTop: Space.lg }}
          disabled={busy || code.length !== 6 || !passwordOk(pw) || !match}
        />
      )}
      <Text style={s.small}>Next, your store buys a credit package from Plan & Credits in the store app.</Text>
    </AuthShell>
  )
}

const s = themed(() => StyleSheet.create({
  small: { ...Typography.caption, color: Colors.textMuted, textAlign: 'center', marginTop: Space.md },
  switch: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline', marginTop: Space.md, alignSelf: 'flex-start' },
  muted: { color: Colors.textMuted, textDecorationLine: 'none' },
  label: { ...Typography.bodySmall, color: Colors.text, marginTop: Space.md, marginBottom: Space.sm },
}))
