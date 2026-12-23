import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { View, Text, ScrollView, Switch, TouchableOpacity, StyleSheet, Image, useWindowDimensions, type TextInput } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import {
  ApiError, changeOwnerPassword, deleteOwnerCompanyAccount, removeOwnerLogo, setOwnerLogo, sendOwnerDeleteAccountCode, sendOwnerPasswordCode, sendOwnerProfileCode, fetchOwnerSessions, signOutOtherOwnerSessions, updateOwnerProfile,
  type NotifyPrefs, type OwnerNotificationCategory, type OwnerSession,
} from '../../../lib/api'
import {
  CATEGORY_META, copyText, fmtDate, ownerErrorText, passwordOk, relativeTime, signOutOwner, useOwnerStore,
} from '../../../lib/owner'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../../lib/theme'
import { HoverLine, Icon, Initials, SWITCH_COLORS, Title, focusInput, hoverProps, useFooterPin } from '../../../lib/ui'
import { pickImageDataUri } from '../../../lib/imageInput'
import { LegalFooter } from '../../../components/LegalFooter'
import { SupportCard } from '../../../components/SupportCard'
import { AppearanceCard } from '../../../components/AppearanceCard'
import { DataTermsCard } from '../../../components/owner/DataTermsCard'
import { Banner, Btn, Card, Field, PasswordChecklist, PasswordField, Pill, Skeleton, confirmDialog, toast, WIDE } from '../../../components/owner/kit'

// ─── Profile: who the owner is, their organization, security, notifications ──

/**
 * A label (with an optional note) and its value. Side by side where there's
 * room; on a phone the value goes under the label, full width, so a long email
 * or ID never runs into the words beside it.
 */
function Row({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  useTheme()
  const { width } = useWindowDimensions()
  const stacked = width < 600
  return (
    <View style={[p.row, stacked && p.rowStacked]}>
      <View style={stacked ? null : { flex: 1, minWidth: 0 }}>
        <Text style={p.rowLabel}>{label}</Text>
        {!!note && <Text style={p.note}>{note}</Text>}
      </View>
      <View style={[p.rowValue, stacked && p.rowValueStacked]}>{children}</View>
    </View>
  )
}

function Copyable({ value, what }: { value: string; what: string }) {
  useTheme()
  return (
    <TouchableOpacity
      style={p.copy} accessibilityRole="button" {...hoverProps('linkline')} accessibilityLabel={`Copy ${what}`}
      onPress={async () => { const r = await copyText(value); if (r === 'copied') toast(`${what} copied.`) }}
    >
      <Text style={p.mono} selectable numberOfLines={1}>{value}</Text>
      <Icon name="copy" size={14} color={Colors.textMuted} />
      <HoverLine color={Colors.textMuted} bottom={-2} />
    </TouchableOpacity>
  )
}

/** Seconds left before "Send a new code" works again. */
function useCountdown(): [number, (sec: number) => void] {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (left <= 0) return
    const t = setTimeout(() => setLeft((n) => n - 1), 1000)
    return () => clearTimeout(t)
  }, [left])
  return [left, setLeft]
}

const CODE_ERRORS = ['wrong_code', 'expired', 'too_many_tries', 'code_required']

const OPTIONAL: OwnerNotificationCategory[] = ['purchases', 'payments', 'store_activity', 'deals', 'gift_cards']

export default function OwnerProfile() {
  const footerPin = useFooterPin()
  useTheme()
  const { width } = useWindowDimensions()
  const wide = width >= WIDE
  const { section } = useLocalSearchParams<{ section?: string }>()
  const me = useOwnerStore((s) => s.me)
  const setProfile = useOwnerStore((s) => s.setProfile)
  const scroll = useRef<ScrollView>(null)
  const securityY = useRef(0)

  // Account details
  // Name and phone are read-only until "Edit", which emails a code; the code
  // and the changes are then saved together (like Change password below).
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [detailsCode, setDetailsCode] = useState('')
  const [detailsSentTo, setDetailsSentTo] = useState('')
  const [detailsResendIn, setDetailsResendIn] = useCountdown()
  const [detailsBusy, setDetailsBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [detailsErr, setDetailsErr] = useState<{ field?: 'name' | 'phone' | 'code'; text: string } | null>(null)
  const dirty = !!me && (name.trim() !== me.owner.name || phone.trim() !== me.owner.phone)

  // Security
  // Change password, like the shopper and store apps: "Update password"
  // emails a code, then the code and the new password.
  const [pwStep, setPwStep] = useState<'start' | 'code'>('start')
  const [pwCode, setPwCode] = useState('')
  const [pw, setPw] = useState('')
  const pwRef = useRef<TextInput>(null)
  const [codeSentTo, setCodeSentTo] = useState('')
  const [resendIn, setResendIn] = useCountdown()
  const [pwBusy, setPwBusy] = useState(false)
  const [pwErr, setPwErr] = useState<{ field?: string; text: string } | null>(null)
  // Delete company account: type the company's name, then an emailed code.
  const [delStep, setDelStep] = useState<'start' | 'confirm'>('start')
  const [delName, setDelName] = useState('')
  const [delCode, setDelCode] = useState('')
  const [delSentTo, setDelSentTo] = useState('')
  const [delResendIn, setDelResendIn] = useCountdown()
  const [delBusy, setDelBusy] = useState(false)
  const [delErr, setDelErr] = useState<{ field?: 'name' | 'code'; text: string } | null>(null)
  // The organization's logo: one for the whole company, shown in the portal and every store.
  const [logoBusy, setLogoBusy] = useState<'upload' | 'remove' | null>(null)
  const [sessions, setSessions] = useState<OwnerSession[] | null>(null)
  const [sessErr, setSessErr] = useState<string | null>(null)

  const loadSessions = useCallback(async () => {
    try { setSessions((await fetchOwnerSessions()).sessions); setSessErr(null) } catch (e) { setSessErr(ownerErrorText(e)) }
  }, [])
  useFocusEffect(useCallback(() => { loadSessions(); useOwnerStore.getState().load() }, [loadSessions]))

  useEffect(() => {
    if (section !== 'security') return
    const t = setTimeout(() => scroll.current?.scrollTo({ y: Math.max(0, securityY.current - 8), animated: true }), 300)
    router.setParams({ section: undefined })
    return () => clearTimeout(t)
  }, [section])

  if (!me) return null

  /** "Edit" (and "Send a new code"): email a code, then show the fields. */
  async function sendDetailsCode(again = false) {
    if (again && detailsResendIn > 0) return
    setDetailsErr(null)
    if (!again) setDetailsBusy(true)
    try {
      const r = await sendOwnerProfileCode()
      setDetailsSentTo(r.maskedEmail); setDetailsResendIn(r.resendInSec); setDetailsCode('')
      if (!editing) { setName(me!.owner.name); setPhone(me!.owner.phone); setEditing(true) }
      if (again) toast('A new code is on its way. Older codes no longer work.')
    } catch (e) {
      setDetailsErr({ text: ownerErrorText(e) })
    } finally {
      setDetailsBusy(false)
    }
  }

  function cancelEdit() {
    setEditing(false); setDetailsCode(''); setDetailsErr(null)
  }

  async function saveDetails() {
    setDetailsErr(null)
    if (!name.trim()) { setDetailsErr({ field: 'name', text: 'Enter your name.' }); return }
    if (detailsCode.length !== 6) { setDetailsErr({ field: 'code', text: 'Enter the 6-digit code from the email.' }); return }
    // The code stays unused, so they can still make the change with it.
    if (!dirty) { setDetailsErr({ text: 'Nothing has changed yet. Enter your new name or phone number above, then save.' }); return }
    setSaving(true)
    try {
      setProfile(await updateOwnerProfile({ name: name.trim(), phone: phone.trim(), code: detailsCode }))
      cancelEdit()
      toast('Your details were saved.')
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null
      const field = code && CODE_ERRORS.includes(code) ? 'code'
        : e instanceof ApiError && (e.extra.field === 'name' || e.extra.field === 'phone') ? e.extra.field as 'name' | 'phone'
        : undefined
      setDetailsErr({ field, text: ownerErrorText(e) })
    } finally {
      setSaving(false)
    }
  }

  function cancelPassword() {
    setPwStep('start'); setPwCode(''); setPw(''); setPwErr(null)
  }

  async function sendPasswordCode(again = false) {
    if (again && resendIn > 0) return
    setPwErr(null)
    if (!again) setPwBusy(true)
    try {
      const r = await sendOwnerPasswordCode()
      setCodeSentTo(r.maskedEmail); setResendIn(r.resendInSec); setPwCode('')
      setPwStep('code')
      if (again) toast('A new code is on its way. Older codes no longer work.')
    } catch (e) {
      setPwErr({ text: ownerErrorText(e) })
    } finally {
      setPwBusy(false)
    }
  }

  async function changePassword() {
    setPwErr(null)
    if (pwCode.length !== 6) { setPwErr({ field: 'code', text: 'Enter the 6-digit code from the email.' }); return }
    if (!passwordOk(pw)) return
    setPwBusy(true)
    try {
      await changeOwnerPassword(pwCode, pw)
      cancelPassword()
      toast('Password changed. Your other devices were signed out.')
      loadSessions()
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null
      const field = code && ['wrong_code', 'expired', 'too_many_tries'].includes(code) ? 'code'
        : e instanceof ApiError ? e.extra.field : undefined
      setPwErr({ field, text: ownerErrorText(e) })
    } finally {
      setPwBusy(false)
    }
  }

  async function signOutOthers() {
    const ok = await confirmDialog({
      title: 'Sign out of all other devices?',
      body: 'Every other browser and device signed in to your owner account is signed out now. This one stays signed in.',
      confirmLabel: 'Sign out others', danger: true,
    })
    if (!ok) return
    try {
      await signOutOtherOwnerSessions()
      toast('Your other devices were signed out.')
      loadSessions()
    } catch (e) {
      toast(ownerErrorText(e), { tone: 'error' })
    }
  }

  // The name to type: the company's registered name (what the server checks).
  const companyName = me.organization.legalName || me.organization.name

  async function sendDeleteCode(again = false) {
    if (again && delResendIn > 0) return
    setDelErr(null)
    if (!again) {
      const ok = await confirmDialog({
        title: 'Delete your company account?',
        body: `Every store of ${companyName} is closed, all remaining credits (top-up credits too) are lost, and your customers’ photos and try-ons are deleted. This can’t be undone. We’ll email you a code to confirm.`,
        confirmLabel: 'Continue', danger: true,
      })
      if (!ok) return
      setDelBusy(true)
    }
    try {
      const r = await sendOwnerDeleteAccountCode()
      setDelSentTo(r.maskedEmail); setDelResendIn(r.resendInSec); setDelCode('')
      setDelStep('confirm')
      if (again) toast('A new code is on its way. Older codes no longer work.')
    } catch (e) {
      setDelErr({ text: ownerErrorText(e) })
    } finally {
      setDelBusy(false)
    }
  }

  function cancelDelete() {
    setDelStep('start'); setDelName(''); setDelCode(''); setDelErr(null)
  }

  async function deleteAccount() {
    setDelErr(null)
    if (delName.trim().replace(/\s+/g, ' ').toLowerCase() !== companyName.trim().replace(/\s+/g, ' ').toLowerCase()) {
      setDelErr({ field: 'name', text: `Type ${companyName} exactly as shown.` }); return
    }
    if (delCode.length !== 6) { setDelErr({ field: 'code', text: 'Enter the 6-digit code from the email.' }); return }
    setDelBusy(true)
    try {
      await deleteOwnerCompanyAccount(delName.trim(), delCode)
      toast('Your company account was deleted.')
      await signOutOwner()
      router.replace('/owner/login')
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null
      const field = code && CODE_ERRORS.includes(code) ? 'code' : code === 'wrong_name' ? 'name' : undefined
      setDelErr({ field, text: ownerErrorText(e) })
      setDelBusy(false)
    }
  }

  /** The email to Atelier support, with what support needs to find the account. */
  function supportDraft() {
    const org = me!.organization
    return {
      subject: `Owner support: ${org.name} (${org.code})`,
      body: 'Hi Atelier team,\n\n[Describe the problem here]\n\n' +
        `Organization: ${org.name} (store code ${org.code})\nOwner: ${me!.owner.name || '—'}, ${me!.owner.email}\nOwner ID: ${me!.owner.id}\n`,
    }
  }

  async function setPref(next: NotifyPrefs) {
    const before = me!.notifyPrefs
    setProfile({ ...me!, notifyPrefs: next })
    try {
      setProfile(await updateOwnerProfile({ notifyPrefs: next }))
    } catch (e) {
      setProfile({ ...me!, notifyPrefs: before })
      toast(ownerErrorText(e), { tone: 'error' })
    }
  }

  async function chooseLogo() {
    const dataUri = await pickImageDataUri('library', { quality: 0.9, allowsEditing: true })
    if (!dataUri) return
    setLogoBusy('upload')
    try {
      const { logoUrl } = await setOwnerLogo(dataUri)
      setProfile({ ...me!, organization: { ...me!.organization, logoUrl } })
      toast('Logo updated. Your stores show it too.')
    } catch (e) {
      toast(ownerErrorText(e), { tone: 'error' })
    } finally {
      setLogoBusy(null)
    }
  }

  async function removeLogo() {
    if (!(await confirmDialog({ title: 'Remove the logo?', body: 'The portal and your stores will show your organization’s initials instead.', confirmLabel: 'Remove' }))) return
    setLogoBusy('remove')
    try {
      await removeOwnerLogo()
      setProfile({ ...me!, organization: { ...me!.organization, logoUrl: null } })
      toast('Logo removed.')
    } catch (e) {
      toast(ownerErrorText(e), { tone: 'error' })
    } finally {
      setLogoBusy(null)
    }
  }

  const prefs = me.notifyPrefs
  const others = (sessions ?? []).filter((s) => !s.current).length

  return (
    <ScrollView ref={scroll} style={{ backgroundColor: Colors.bg }} contentContainerStyle={[p.page, wide && p.pageWide]} keyboardShouldPersistTaps="handled">
      <Title>Profile</Title>

      {/* Account details */}
      <Card>
        <View style={p.head}>
          <Text style={p.section}>Account details</Text>
          {!editing && (
            <Btn small kind="secondary" icon="edit" label="Edit" loading={detailsBusy} onPress={() => sendDetailsCode()} />
          )}
        </View>
        {editing ? (
          <>
            <View style={{ marginTop: Space.sm }}>
              <Banner tone="info" text={`Enter your new name or phone number first, then the 6-digit code we sent to ${detailsSentTo || me.owner.email} to confirm the change. Check your inbox (and spam). The code expires in 10 minutes.`} />
            </View>
            <View style={wide ? p.two : null}>
              <View style={wide ? { flex: 1 } : null}>
                <Field label="Owner name" value={name} onChangeText={(v) => { setName(v); setDetailsErr(null) }}
                  error={detailsErr?.field === 'name' ? detailsErr.text : null} maxLength={80} />
              </View>
              <View style={wide ? { flex: 1 } : null}>
                <Field label="Phone" optional value={phone} onChangeText={(v) => { setPhone(v); setDetailsErr(null) }} keyboardType="phone-pad"
                  error={detailsErr?.field === 'phone' ? detailsErr.text : null} placeholder="+91 98765 43210" />
              </View>
            </View>
            <Field label="Code from the email" value={detailsCode}
              onChangeText={(v) => { setDetailsCode(v.replace(/\D/g, '').slice(0, 6)); setDetailsErr(null) }}
              placeholder="123456" keyboardType="number-pad" autoComplete="one-time-code" onSubmitEditing={saveDetails}
              error={detailsErr?.field === 'code' ? detailsErr.text : null} />
            <Text style={[p.hint, detailsResendIn > 0 ? null : p.link]} onPress={() => sendDetailsCode(true)} accessibilityRole="button">
              {detailsResendIn > 0 ? `Send a new code in ${detailsResendIn}s` : 'Send a new code'}
            </Text>
            {detailsErr && !detailsErr.field && <View style={{ marginTop: Space.sm }}><Banner text={detailsErr.text} /></View>}
            <View style={p.saveRow}>
              <Btn small kind="ghost" label="Cancel" onPress={cancelEdit} disabled={saving} />
              <Btn small label="Save changes" loading={saving} onPress={saveDetails} disabled={detailsCode.length !== 6} />
            </View>
          </>
        ) : (
          <>
            <Text style={p.hint}>To change your name or phone, choose Edit. We’ll email a code to {me.owner.email} to confirm it’s you.</Text>
            {detailsErr && <View style={{ marginTop: Space.sm }}><Banner text={detailsErr.text} /></View>}
          </>
        )}
        <View style={{ marginTop: Space.md }}>
          {!editing && (
            <>
              <Row label="Owner name"><Text style={p.value}>{me.owner.name || '—'}</Text></Row>
              <Row label="Phone">
                <Text style={me.owner.phone ? p.value : p.note}>{me.owner.phone || 'Not added'}</Text>
              </Row>
            </>
          )}
          <Row label="Email" note="This is your login. To change it, contact Atelier support.">
            <Text style={p.value} selectable>{me.owner.email}</Text>
          </Row>
          <Row label="Organization / brand" note="Set by Atelier"><Text style={p.value}>{me.organization.name}</Text></Row>
          <Row label="Logo" note="One for your whole organization: shown here and in every store. PNG, JPEG or WebP, up to 2 MB.">
            <View style={p.logoRow}>
              {me.organization.logoUrl
                ? <Image source={{ uri: me.organization.logoUrl }} style={p.logo} resizeMode="contain" accessibilityLabel={`${me.organization.name} logo`} />
                : <View style={[p.logo, p.logoEmpty]}><Initials name={me.organization.name} size={18} tone="light" /></View>}
              <Btn small kind="secondary" icon="gallery" label={me.organization.logoUrl ? 'Change' : 'Upload logo'}
                loading={logoBusy === 'upload'} disabled={!!logoBusy} onPress={chooseLogo} />
              {!!me.organization.logoUrl && (
                <Btn small kind="ghost" label="Remove" loading={logoBusy === 'remove'} disabled={!!logoBusy} onPress={removeLogo} />
              )}
            </View>
          </Row>
          <Row label="Store code" note="Organization code"><Copyable value={me.organization.code} what="Store code" /></Row>
          <Row label="Owner ID" note="Quote it in support requests"><Copyable value={me.owner.id} what="Owner ID" /></Row>
          <Row label="Account activated on"><Text style={p.value}>{fmtDate(me.owner.activatedAt)}</Text></Row>
          <Row label="Total stores">
            <TouchableOpacity onPress={() => router.navigate('/owner/home')} accessibilityRole="link" style={p.copy} {...hoverProps('linkline')}>
              <Text style={p.value}>{me.totalStores}</Text>
              <Icon name="chevron" size={16} color={Colors.textMuted} />
              <HoverLine color={Colors.text} bottom={-2} />
            </TouchableOpacity>
          </Row>
        </View>
      </Card>

      {/* Security */}
      <View onLayout={(e) => { securityY.current = e.nativeEvent.layout.y }}>
        <Card>
          <Text style={p.section}>Security</Text>
          <Text style={p.sub}>Change password</Text>
          {pwStep === 'start' ? (
            <>
              <Text style={p.hint}>We’ll email a code to {me?.owner.email || 'your email'} to confirm it’s you, then you choose a new password.</Text>
              {pwErr && <View style={{ marginTop: Space.sm }}><Banner text={pwErr.text} /></View>}
              <View style={p.saveRow}>
                <Btn small label="Update password" loading={pwBusy} onPress={() => sendPasswordCode()} />
              </View>
            </>
          ) : (
            <>
              <View style={{ marginTop: Space.sm }}>
                <Banner tone="info" text={`We sent a 6-digit code to ${codeSentTo || me?.owner.email}. Check your inbox (and spam). It expires in 10 minutes.`} />
              </View>
              <Field label="Code from the email" value={pwCode}
                onChangeText={(t) => {
                  const v = t.replace(/\D/g, '').slice(0, 6)
                  if (v.length === 6 && pwCode.length < 6) focusInput(pwRef.current, pw.length)
                  setPwCode(v); setPwErr(null)
                }}
                placeholder="123456" keyboardType="number-pad" autoComplete="one-time-code"
                error={pwErr?.field === 'code' ? pwErr.text : null} />
              <Text style={[p.hint, resendIn > 0 ? null : p.link]} onPress={() => sendPasswordCode(true)} accessibilityRole="button">
                {resendIn > 0 ? `Send a new code in ${resendIn}s` : 'Send a new code'}
              </Text>
              <PasswordField label="New password" value={pw} onChangeText={(v) => { setPw(v); setPwErr(null) }} inputRef={pwRef}
                autoComplete="new-password" error={pwErr?.field === 'next' ? pwErr.text : null} onSubmitEditing={changePassword} />
              <PasswordChecklist password={pw} />
              {pwErr && pwErr.field !== 'code' && pwErr.field !== 'next' && <View style={{ marginTop: Space.sm }}><Banner text={pwErr.text} /></View>}
              <View style={p.saveRow}>
                <Btn small kind="ghost" label="Cancel" onPress={cancelPassword} disabled={pwBusy} />
                <Btn small label="Set new password" loading={pwBusy} onPress={changePassword}
                  disabled={pwCode.length !== 6 || !passwordOk(pw)} />
              </View>
              <Text style={p.hint}>Changing your password signs out your other devices.</Text>
            </>
          )}

          <Text style={[p.sub, { marginTop: Space.xl }]}>Active sessions</Text>
          {sessErr && <Banner text={sessErr} actionLabel="Retry" onAction={loadSessions} />}
          {!sessions && !sessErr && <View style={{ gap: Space.sm, marginTop: Space.sm }}><Skeleton height={44} /><Skeleton height={44} /></View>}
          {sessions?.map((s) => (
            <View key={s.id} style={p.session}>
              <Icon name={/iPad|iPhone|Android/.test(s.device) ? 'tablet' : 'devices'} size={20} color={Colors.secondary} />
              <View style={{ flex: 1 }}>
                <Text style={p.device}>{s.device}</Text>
                <Text style={p.note}>
                  Last active {relativeTime(s.lastActiveAt)} · signed in {fmtDate(s.createdAt)} · {s.remember ? 'kept signed in' : 'ends after 24 hours'}
                </Text>
              </View>
              {s.current && <Pill label="This device" tone="good" />}
            </View>
          ))}
          <View style={p.saveRow}>
            <Btn small kind="secondary" label="Sign out of all other devices" onPress={signOutOthers} disabled={others === 0} />
          </View>

          <View style={p.divider} />
          <TouchableOpacity style={p.logout} accessibilityRole="button" activeOpacity={0.7} {...hoverProps('linkline')}
            onPress={async () => {
              if (!(await confirmDialog({ title: 'Log out?', body: 'You’ll need to sign in again to manage your stores.', confirmLabel: 'Log out' }))) return
              await signOutOwner(); router.replace('/owner/login')
            }}>
            <Icon name="logout" size={20} color={Colors.error} />
            <Text style={p.logoutText}>Log out</Text>
            <HoverLine color={Colors.error} bottom={Space.sm - 2} />
          </TouchableOpacity>
        </Card>
      </View>

      {/* Notification preferences */}
      <Card>
        <Text style={p.section}>Notification preferences</Text>
        <Text style={p.hint}>Payment failures, expired plans and new sign-ins always reach you, in the app and by email.</Text>
        {OPTIONAL.map((c) => (
          <View key={c} style={p.toggle}>
            <Icon name={CATEGORY_META[c].icon} size={18} color={Colors.secondary} />
            <Text style={p.toggleLabel}>{CATEGORY_META[c].label}</Text>
            <Switch
              value={prefs.categories[c] !== false} accessibilityLabel={CATEGORY_META[c].label}
              onValueChange={(v) => setPref({ ...prefs, categories: { ...prefs.categories, [c]: v } })}
              {...SWITCH_COLORS}
            />
          </View>
        ))}
        <View style={p.toggle}>
          <Icon name="shield" size={18} color={Colors.secondary} />
          <View style={{ flex: 1 }}>
            <Text style={p.toggleLabel}>Account & security</Text>
            <Text style={p.note}>Always on</Text>
          </View>
          <Switch value disabled accessibilityLabel="Account and security, always on" {...SWITCH_COLORS} />
        </View>

        <Text style={[p.sub, { marginTop: Space.lg }]}>Channels</Text>
        <View style={p.toggle}>
          <Icon name="bell" size={18} color={Colors.secondary} />
          <View style={{ flex: 1 }}>
            <Text style={p.toggleLabel}>In-app</Text>
            <Text style={p.note}>Always on</Text>
          </View>
          <Switch value disabled accessibilityLabel="In-app, always on" {...SWITCH_COLORS} />
        </View>
        <View style={p.toggle}>
          <Icon name="mail" size={18} color={Colors.secondary} />
          <View style={{ flex: 1 }}>
            <Text style={p.toggleLabel}>Email</Text>
            <Text style={p.note}>To {me.owner.email}</Text>
          </View>
          <Switch value={prefs.email} accessibilityLabel="Email notifications"
            onValueChange={(v) => setPref({ ...prefs, email: v })}
            {...SWITCH_COLORS} />
        </View>
      </Card>

      {/* Light / dark */}
      <AppearanceCard />

      {/* The organization's Customer Data Protection Terms: accept, or who accepted and when */}
      <DataTermsCard />

      {/* Delete company account (Customer Data Protection Terms; Terms 7.4) */}
      <Card>
        <Text style={p.section}>Delete company account</Text>
        <Text style={p.hint}>
          Closes every store of {companyName} for good. All remaining credits, including top-up credits, are lost and can’t be
          restored or moved. Automatic renewals stop, your customers’ photos and try-ons are deleted, and every store and owner login is
          signed out. We keep payment and invoice records for eight years, as the law requires.
        </Text>
        {delStep === 'start' ? (
          <>
            {delErr && <View style={{ marginTop: Space.sm }}><Banner text={delErr.text} /></View>}
            <View style={p.saveRow}>
              <Btn small kind="danger" label="Delete company account" loading={delBusy} onPress={() => sendDeleteCode()} />
            </View>
          </>
        ) : (
          <>
            <View style={{ marginTop: Space.sm }}>
              <Banner tone="info" text={`We sent a 6-digit code to ${delSentTo || me.owner.email}. Check your inbox (and spam). It expires in 10 minutes.`} />
            </View>
            <Field label={`Type ${companyName} to confirm`} value={delName} onChangeText={(v) => { setDelName(v); setDelErr(null) }}
              autoCapitalize="none" autoCorrect={false} error={delErr?.field === 'name' ? delErr.text : null} />
            <Field label="Code from the email" value={delCode}
              onChangeText={(v) => { setDelCode(v.replace(/\D/g, '').slice(0, 6)); setDelErr(null) }}
              placeholder="123456" keyboardType="number-pad" autoComplete="one-time-code"
              error={delErr?.field === 'code' ? delErr.text : null} />
            <Text style={[p.hint, delResendIn > 0 ? null : p.link]} onPress={() => sendDeleteCode(true)} accessibilityRole="button">
              {delResendIn > 0 ? `Send a new code in ${delResendIn}s` : 'Send a new code'}
            </Text>
            {delErr && !delErr.field && <View style={{ marginTop: Space.sm }}><Banner text={delErr.text} /></View>}
            <View style={p.saveRow}>
              <Btn small kind="ghost" label="Cancel" onPress={cancelDelete} disabled={delBusy} />
              <Btn small kind="danger" label="Delete for good" loading={delBusy} onPress={deleteAccount}
                disabled={delCode.length !== 6 || !delName.trim()} />
            </View>
          </>
        )}
      </Card>

      {/* Help & support: support, the privacy contact and the policies */}
      <SupportCard business supportDraft={supportDraft()}
        intro="Something not working, a payment or store problem, or need to change your login email? Raise a ticket and we’ll reply by email, or email Atelier support (your organization and owner ID are added to the email for you)." />
      <LegalFooter business style={[p.footer, footerPin]} />
    </ScrollView>
  )
}

const p = themed(() => StyleSheet.create({
  logoRow: { flexDirection: 'row', alignItems: 'center', gap: Space.sm, flexWrap: 'wrap' },
  logo: { width: 48, height: 48, borderRadius: Radius.md },
  logoEmpty: { backgroundColor: Colors.secondary, alignItems: 'center', justifyContent: 'center' },
  page: { flexGrow: 1, padding: Space.base, paddingTop: Space.lg, gap: Space.base, paddingBottom: Space.lg },
  footer: { paddingTop: Space.xl },
  pageWide: { padding: Space.xl, maxWidth: 820 + 64, width: '100%', alignSelf: 'center', gap: Space.lg },
  device: { ...Typography.bodySmall, ...Weight.semibold },
  section: { ...Typography.h3 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.md },
  sub: { ...Typography.label, marginTop: Space.md },
  hint: { ...Typography.caption, color: Colors.textMuted, marginTop: Space.xs },
  link: { ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline' },
  two: { flexDirection: 'row', gap: Space.md },
  saveRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: Space.sm, marginTop: Space.md },
  row: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingVertical: Space.md,
    borderTopWidth: 1, borderTopColor: Colors.borderSubtle,
  },
  rowLabel: { ...Typography.bodySmall, color: Colors.textMuted },
  rowValue: { flexShrink: 1, minWidth: 0, alignItems: 'flex-end', maxWidth: '60%' },
  rowStacked: { flexDirection: 'column', alignItems: 'stretch', gap: Space.xs },
  rowValueStacked: { alignItems: 'flex-start', maxWidth: '100%' },
  value: { ...Typography.bodySmall, ...Weight.semibold, textAlign: 'right' },
  note: { ...Typography.caption },
  mono: { ...Typography.bodySmall, ...Weight.semibold, letterSpacing: 0.5 },
  copy: { flexDirection: 'row', alignItems: 'center', gap: Space.xs, flexShrink: 1 },
  session: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingVertical: Space.md, borderBottomWidth: 1, borderBottomColor: Colors.borderSubtle },
  divider: { height: 1, backgroundColor: Colors.borderSubtle, marginVertical: Space.lg },
  logout: { flexDirection: 'row', alignItems: 'center', gap: Space.sm, alignSelf: 'flex-start', paddingVertical: Space.sm },
  logoutText: { ...Typography.button, fontSize: 15, color: Colors.error },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingVertical: Space.md, borderBottomWidth: 1, borderBottomColor: Colors.borderSubtle },
  toggleLabel: { ...Typography.bodySmall, ...Weight.semibold, flex: 1 },
}))
