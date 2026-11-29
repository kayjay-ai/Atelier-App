import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { View, Text, ScrollView, Switch, TouchableOpacity, StyleSheet, useWindowDimensions, type TextInput } from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import {
  ApiError, changeOwnerPassword, sendOwnerPasswordCode, sendOwnerProfileCode, fetchOwnerSessions, signOutOtherOwnerSessions, updateOwnerProfile,
  type NotifyPrefs, type OwnerNotificationCategory, type OwnerSession,
} from '../../../lib/api'
import {
  CATEGORY_META, copyText, fmtDate, ownerErrorText, passwordOk, relativeTime, signOutOwner, useOwnerStore,
} from '../../../lib/owner'
import { composeEmail } from '../../../lib/emailChooser'
import { SUPPORT_EMAIL } from '../../../lib/emailLinks'
import { Colors, Typography, Space, Radius, Weight } from '../../../lib/theme'
import { Icon, SWITCH_COLORS, Title, focusInput } from '../../../lib/ui'
import { Banner, Btn, Card, Field, PasswordChecklist, PasswordField, Pill, Skeleton, confirmDialog, toast, WIDE } from '../../../components/owner/kit'

// ─── Profile: who the owner is, their organization, security, notifications ──

function Row({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  return (
    <View style={p.row}>
      <View style={{ flex: 1 }}>
        <Text style={p.rowLabel}>{label}</Text>
        {!!note && <Text style={p.note}>{note}</Text>}
      </View>
      <View style={p.rowValue}>{children}</View>
    </View>
  )
}

function Copyable({ value, what }: { value: string; what: string }) {
  return (
    <TouchableOpacity
      style={p.copy} accessibilityRole="button" accessibilityLabel={`Copy ${what}`}
      onPress={async () => { const r = await copyText(value); if (r === 'copied') toast(`${what} copied.`) }}
    >
      <Text style={p.mono} selectable numberOfLines={1}>{value}</Text>
      <Icon name="copy" size={14} color={Colors.textMuted} />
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

  /** A new email to Atelier support, with what support needs to find the account. */
  function contactSupport() {
    const org = me!.organization
    composeEmail({
      to: SUPPORT_EMAIL,
      subject: `Owner support: ${org.name} (${org.code})`,
      body: 'Hi Atelier team,\n\n[Describe the problem here]\n\n' +
        `Organization: ${org.name} (store code ${org.code})\nOwner: ${me!.owner.name || '—'}, ${me!.owner.email}\nOwner ID: ${me!.owner.id}\n`,
    })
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
          <Row label="Store code" note="Organization code"><Copyable value={me.organization.code} what="Store code" /></Row>
          <Row label="Owner ID" note="Quote it in support requests"><Copyable value={me.owner.id} what="Owner ID" /></Row>
          <Row label="Account activated on"><Text style={p.value}>{fmtDate(me.owner.activatedAt)}</Text></Row>
          <Row label="Total stores">
            <TouchableOpacity onPress={() => router.navigate('/owner/home')} accessibilityRole="link" style={p.copy}>
              <Text style={[p.value, { textDecorationLine: 'underline' }]}>{me.totalStores}</Text>
              <Icon name="chevron" size={16} color={Colors.textMuted} />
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
          <TouchableOpacity style={p.logout} accessibilityRole="button" activeOpacity={0.7}
            onPress={async () => { await signOutOwner(); router.replace('/owner/login') }}>
            <Icon name="logout" size={20} color={Colors.error} />
            <Text style={p.logoutText}>Log out</Text>
          </TouchableOpacity>
        </Card>
      </View>

      {/* Notification preferences */}
      <Card>
        <Text style={p.section}>Notification preferences</Text>
        <Text style={p.hint}>Payment failures, expired packages and new sign-ins always reach you, in the app and by email.</Text>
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

      {/* Help & support */}
      <Card>
        <Text style={p.section}>Help & support</Text>
        <Text style={p.hint}>
          Something not working, a payment or store problem, or need to change your login email? Email Atelier support and we’ll get back to you.
        </Text>
        <Row label="Support email" note="Your organization and owner ID are added to the email for you">
          <Copyable value={SUPPORT_EMAIL} what="Support email" />
        </Row>
        <View style={p.saveRow}>
          <Btn small kind="secondary" icon="mail" label="Email Atelier support" onPress={contactSupport} />
        </View>
      </Card>
    </ScrollView>
  )
}

const p = StyleSheet.create({
  page: { padding: Space.base, paddingTop: Space.lg, gap: Space.base, paddingBottom: Space.xxl },
  pageWide: { padding: Space.xl, maxWidth: 820 + 64, width: '100%', alignSelf: 'center', gap: Space.lg },
  device: { ...Typography.bodySmall, ...Weight.semibold },
  title: { ...Typography.h1 },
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
  rowValue: { flexShrink: 1, alignItems: 'flex-end', maxWidth: '60%' },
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
})
