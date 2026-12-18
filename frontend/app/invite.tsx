import { useEffect, useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { ApiError, acceptStoreInvite, fetchStoreInvite, type StoreInvite } from '../lib/api'
import { dropOwnerSession, passwordOk, usePrefill } from '../lib/owner'
import { supabase } from '../lib/supabaseClient'
import { useAccountStore } from '../lib/account'
import { Colors, Typography, Space, Weight, themed, useTheme } from '../lib/theme'
import { Loading } from '../lib/ui'
import { AuthShell } from '../components/owner/AuthShell'
import { Banner, Btn, Field, PasswordChecklist, PasswordField } from '../components/owner/kit'

// ─── A store manager accepts an owner's invite (/invite?token=…) ──────────────
// Store and email come prefilled from the invite. Accepting sets up the store
// login and moves the store Invited → Pending; the manager is then signed in to
// the store app on Plan & Credits to buy a package.
//   • A new email creates its password here.
//   • An email that already has an Atelier account signs in with its current
//     password to accept. The link alone doesn't prove who opened it (the owner
//     can copy it), so it never changes an existing account's password.

export default function AcceptInvite() {
  useTheme()
  const { token } = useLocalSearchParams<{ token?: string }>()
  const [invite, setInvite] = useState<StoreInvite | null>(null)
  const [problem, setProblem] = useState<{ text: string; code: string | null } | null>(null)
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)
  const existing = !!(invite?.signInRequired ?? invite?.hasAccount)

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
    const { error } = await supabase.auth.signInWithPassword({ email: invite.managerEmail, password: pw })
    if (error) {
      setProblem({ text: 'That password isn’t right. If you signed up with Google or Apple, or forgot it, set one with “Forgot password?” on the sign-in page, then open this link again.', code: 'bad_password' })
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

  // A new login: choose its password here.
  async function acceptNew() {
    if (!invite || !token) return
    if (!passwordOk(pw) || pw !== pw2) return
    setBusy(true); setProblem(null)
    let r: Awaited<ReturnType<typeof acceptStoreInvite>>
    try {
      r = await acceptStoreInvite(String(token), pw)
    } catch (e: any) {
      setProblem({ text: e?.message ?? 'Couldn’t accept the invite. Try again.', code: e instanceof ApiError ? e.code : null })
      setBusy(false)
      return
    }
    // Forget any other login on this browser (see acceptSignedIn).
    await dropOwnerSession()
    const { error } = await supabase.auth.signInWithPassword({ email: r.email, password: pw })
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

      {existing ? (
        <>
          <View style={{ marginTop: Space.md }}>
            <Banner tone="info" text="This email already has an Atelier account. Enter its password to accept the invite. It stays the password for this email." />
          </View>
          <PasswordField label="Your Atelier password" value={pw} onChangeText={setPw} autoComplete="current-password" onSubmitEditing={acceptSignedIn} />
          <Text style={s.switch} onPress={() => toSignIn(invite.managerEmail, 'Choose “Forgot password?” to set a password, then open the invite link again.')} accessibilityRole="link">
            Forgot your password, or signed up with Google or Apple?
          </Text>
        </>
      ) : (
        <>
          <PasswordField label="Create a password" value={pw} onChangeText={setPw} autoComplete="new-password" />
          <PasswordChecklist password={pw} />
          <PasswordField
            label="Confirm password" value={pw2} onChangeText={setPw2} autoComplete="new-password"
            error={pw2.length > 0 && !match ? 'The passwords don’t match.' : null} onSubmitEditing={acceptNew}
          />
        </>
      )}

      {problem && <View style={{ marginTop: Space.md }}><Banner tone="error" text={problem.text} /></View>}
      <Btn
        label="Accept invite" onPress={existing ? acceptSignedIn : acceptNew} loading={busy} style={{ marginTop: Space.lg }}
        disabled={busy || (existing ? !pw : (!passwordOk(pw) || !match))}
      />
      <Text style={s.small}>Next, your store buys a credit package from Plan & Credits in the store app.</Text>
    </AuthShell>
  )
}

const s = themed(() => StyleSheet.create({
  small: { ...Typography.caption, color: Colors.textMuted, textAlign: 'center', marginTop: Space.md },
  switch: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline', marginTop: Space.md, alignSelf: 'flex-start' },
}))
