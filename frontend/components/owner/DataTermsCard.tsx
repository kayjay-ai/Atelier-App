import { useState } from 'react'
import { View, Text, StyleSheet } from 'react-native'
import { Link } from 'expo-router'
import { ApiError, acceptOwnerDataTerms } from '../../lib/api'
import { fmtDate, ownerErrorText, useOwnerStore } from '../../lib/owner'
import { DATA_PROTECTION_TERMS } from '../../lib/legal'
import { Colors, Typography, Space, Weight, themed, useTheme } from '../../lib/theme'
import { Card, Checkbox, Icon, Tag, toast } from '../../lib/ui'
import { Banner, Btn } from './kit'

// The organization's acceptance of the Customer Data Protection Terms
// (backend: acceptDataTerms in lib/ownerAuth.mjs). The owner accepts for the
// business, the way large B2B services take a data processing agreement:
// read the terms, tick that you accept them on the organization's behalf,
// accept. The record keeps who accepted, which version and when.
//
// Home shows it (compact) only while the terms wait to be accepted; Profile
// always shows the status.

export function DataTermsCard({ compact = false }: { compact?: boolean }) {
  useTheme()
  const me = useOwnerStore((s) => s.me)
  const setProfile = useOwnerStore((s) => s.setProfile)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const terms = me?.dataTerms
  if (!me || !terms) return null // an older server: nothing to accept yet

  const readLink = (
    // A new tab on the web, so the owner keeps their place in the portal.
    <Link href={terms.path as any} target="_blank" style={x.link}>Read the Customer Data Protection Terms</Link>
  )
  const meta = `Version ${terms.version} · Effective ${DATA_PROTECTION_TERMS.effective}`

  async function accept() {
    setBusy(true)
    setError(null)
    try {
      setProfile(await acceptOwnerDataTerms(terms!.version))
      toast('Terms accepted. A record is kept with your organization.', { tone: 'success' })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'terms_changed') useOwnerStore.getState().load()
      setError(ownerErrorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (terms.accepted) {
    if (compact) return null
    return (
      <Card>
        <View style={x.head}>
          <Text style={x.title}>Data protection terms</Text>
          <Tag label="Accepted" tone="success" />
        </View>
        <Text style={x.body}>
          Accepted for {me.organization.legalName} by {terms.accepted.name} ({terms.accepted.email}) on {fmtDate(terms.accepted.at)}.
        </Text>
        <Text style={x.meta}>{meta}</Text>
        {readLink}
      </Card>
    )
  }

  if (!terms.available) {
    // The database isn't ready to take acceptances: say what's coming, nothing to press.
    if (compact) return null
    return (
      <Card>
        <Text style={x.title}>Data protection terms</Text>
        <Text style={x.body}>
          Atelier processes your customers’ data on your organization’s behalf under these terms. You’ll be able to accept them here soon.
        </Text>
        <Text style={x.meta}>{meta}</Text>
        {readLink}
      </Card>
    )
  }

  return (
    <Card style={x.pending}>
      <View style={x.head}>
        <View style={x.icon}><Icon name="shield" size={20} color={Colors.onSecondary} /></View>
        <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
          <Text style={x.title}>Review and accept the data protection terms</Text>
          <Text style={x.meta}>{meta}</Text>
        </View>
        <Tag label="Action needed" tone="warning" />
      </View>
      <Text style={x.body}>
        Your stores use Atelier to take your customers’ photos and measurements. These terms set out how Atelier
        processes that data on {me.organization.legalName}’s behalf under the Digital Personal Data Protection Act, 2023,
        and what each side is responsible for. As the organization’s owner, please read and accept them.
      </Text>
      {readLink}
      <Checkbox checked={agreed} onChange={setAgreed} disabled={busy}
        label={`I have read and accept the Customer Data Protection Terms on behalf of ${me.organization.legalName}, and I am authorised to do so.`} />
      {!!error && <Banner text={error} />}
      <View style={x.actions}>
        <Btn icon="check" label="Accept terms" onPress={accept} loading={busy} disabled={!agreed} />
      </View>
    </Card>
  )
}

const x = themed(() => StyleSheet.create({
  pending: { borderColor: Colors.primary, backgroundColor: Colors.primarySubtle },
  head: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Space.md, justifyContent: 'space-between' },
  icon: { width: 40, height: 40, borderRadius: 20, backgroundColor: Colors.secondary, alignItems: 'center', justifyContent: 'center' },
  title: { ...Typography.h3 },
  body: { ...Typography.bodySmall, lineHeight: 21, color: Colors.text },
  meta: { ...Typography.caption },
  link: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary, textDecorationLine: 'underline', alignSelf: 'flex-start', paddingVertical: Space.xs },
  // The button sits at the right of the card on every size.
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap' },
}))
