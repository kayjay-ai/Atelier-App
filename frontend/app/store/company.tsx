import { useCallback, useEffect, useState } from 'react'
import { View, Text, Image, StyleSheet } from 'react-native'
import { say } from '../../lib/wording'
import { router, useFocusEffect } from 'expo-router'
import { auth } from '../../lib/auth'
import { useAccountStore } from '../../lib/account'
import { signOutStore, useHeartbeat } from '../../lib/heartbeat'
import { removeStorePicture, setStorePicture } from '../../lib/b2b'
import { pickImageDataUri } from '../../lib/imageInput'
import { Colors, Typography, Space, Radius, themed, useTheme } from '../../lib/theme'
import { Card, Icon, Initials, Page, PillButton, Tag, Title, confirmDialog, toast } from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { SupportCard } from '../../components/SupportCard'
import { AppearanceCard } from '../../components/AppearanceCard'
import { ChangePassword } from '../../components/ChangePassword'

// Spec §2.10. Company details are maintained by the Atelier admin for now (shown
// read-only); stores are view-only and never limited. The picture is the store's
// own: staff set it here, and without one the company's logo shows.

function Detail({ label, value }: { label: string; value: string | null }) {
  useTheme()
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Text style={value ? s.value : s.valueEmpty} selectable>{value || 'Not set'}</Text>
    </View>
  )
}

export default function CompanyScreen() {
  useTheme()
  const account = useAccountStore((st) => st.account)
  const refresh = useAccountStore((st) => st.refresh)
  const deviceCode = useHeartbeat((st) => st.deviceCode)
  const [email, setEmail] = useState('')
  const [pictureBusy, setPictureBusy] = useState<'save' | 'remove' | null>(null)

  useEffect(() => {
    auth.getSession().then(({ data }) => setEmail(data.session?.user?.email ?? ''))
  }, [])
  useFocusEffect(useCallback(() => { refresh() }, [refresh]))

  if (account?.type !== 'b2b_company') return null
  const { client, stores } = account

  async function changePicture(kind: 'save' | 'remove', change: () => Promise<void>, done: string) {
    setPictureBusy(kind)
    try {
      await change()
      await refresh(true)
      toast(done)
    } catch (e: any) {
      toast(e?.message || 'Something went wrong — please try again.', { tone: 'error' })
    } finally {
      setPictureBusy(null)
    }
  }

  async function choosePicture() {
    const dataUri = await pickImageDataUri('library', { quality: 0.9, allowsEditing: true })
    if (dataUri) await changePicture('save', () => setStorePicture(dataUri), 'Store picture updated.')
  }

  async function removePicture() {
    const ok = await confirmDialog({
      title: 'Remove the store picture?',
      body: 'This store will show your company’s logo instead, if it has one.',
      confirmLabel: 'Remove', caution: true,
    })
    if (ok) await changePicture('remove', removeStorePicture, 'Store picture removed.')
  }

  async function signOut() {
    const ok = await confirmDialog({
      title: 'Sign out of this device?',
      body: 'Staff on this device will need to sign in again to use Atelier.',
      confirmLabel: 'Sign out', caution: true,
    })
    if (!ok) return
    await signOutStore() // last heartbeat → dashboard shows this device Offline at once
    router.replace('/auth')
  }

  return (
    <Page width="app" footer={<LegalFooter business />}>
      <View style={s.head}>
        {client.logoUrl
          ? <Image source={{ uri: client.logoUrl }} style={s.logo} resizeMode="contain" accessibilityLabel={`${client.storeName || client.companyName} picture`} />
          : <View style={[s.logo, s.logoEmpty]}><Initials name={client.companyName} size={26} tone="light" /></View>}
        <View style={{ flex: 1, minWidth: 0, gap: Space.xs }}>
          <Title size="h1">{client.companyName}</Title>
          <Text style={s.muted} numberOfLines={1}>Signed in as {email}</Text>
        </View>
      </View>
      {client.ownLogo !== undefined && (
        <View style={s.picture}>
          <PillButton label={client.ownLogo ? 'Change picture' : 'Add store picture'} icon="gallery" variant="outline" size="sm"
            loading={pictureBusy === 'save'} disabled={!!pictureBusy} onPress={choosePicture} />
          {client.ownLogo && (
            <PillButton label="Remove" variant="caution" size="sm"
              loading={pictureBusy === 'remove'} disabled={!!pictureBusy} onPress={removePicture} />
          )}
          <Text style={s.pictureNote}>Shown only in this store. PNG, JPEG or WebP, up to 2 MB.</Text>
        </View>
      )}

      <View style={s.columns}>
        <View style={s.colMain}>
          <Card>
            <View style={{ gap: 2 }}>
              <Text style={s.cardTitle}>Company details</Text>
              <Text style={s.muted}>Kept up to date by Atelier. Contact us to change them.</Text>
            </View>
            <View style={s.fields}>
              <Detail label="Store manager" value={client.contactName} />
              <Detail label="Email" value={client.contactEmail} />
              <Detail label="Phone" value={client.contactPhone} />
              <Detail label="GSTIN" value={client.gstin} />
              <Detail label={say('Address', 'Billing address')} value={client.billingAddress} />
            </View>
          </Card>

          <Card>
            <Text style={s.cardTitle}>Stores</Text>
            {stores.length === 0 ? (
              <Text style={s.muted}>No stores added yet. Any number of stores and devices can use Atelier.</Text>
            ) : stores.map((st, i) => (
              <View key={st.id} style={[s.storeRow, i > 0 && s.rowBorder]}>
                <View style={s.storeIcon}><Icon name="company" size={18} color={Colors.secondary} /></View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={s.value}>{st.name}</Text>
                  {(st.city || st.address) && <Text style={s.muted}>{[st.address, st.city].filter(Boolean).join(', ')}</Text>}
                </View>
                {st.id === client.id && <Tag label="This store" tone="dark" />}
              </View>
            ))}
          </Card>
        </View>

        <View style={s.colSide}>
          <Card>
            <Text style={s.cardTitle}>Change password</Text>
            <ChangePassword email={email} />
          </Card>

          <AppearanceCard />

          <SupportCard business variant="sunken"
            supportDraft={{ subject: `Atelier help — ${client.companyName}`, body: `Company: ${client.companyName}\n\n` }}
            intro="New customer, take their photo, upload a garment, then tap “Try it on” and choose the customer. Their folder, with every result, is deleted 15 days after it was created. For anything else, raise a ticket or email Atelier support." />

          <View style={s.device}>
            {deviceCode && <Text style={s.deviceCode}>This device’s code: {deviceCode}</Text>}
            <PillButton label="Sign out of this device" icon="logout" variant="caution" size="md" onPress={signOut} />
          </View>
        </View>
      </View>
    </Page>
  )
}

const s = themed(() => StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: Space.base },
  logo: { width: 72, height: 72, borderRadius: Radius.lg, backgroundColor: Colors.bgCard },
  picture: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.sm },
  pictureNote: { ...Typography.caption, color: Colors.textMuted },
  logoEmpty: { alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgDark },
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.lg, alignItems: 'flex-start' },
  // flexShrink + minWidth: on a phone narrower than the basis the column fits the
  // screen instead of running off it (React Native items never shrink by default).
  colMain: { flexBasis: 420, flexGrow: 3, flexShrink: 1, minWidth: 0, gap: Space.lg },
  colSide: { flexBasis: 300, flexGrow: 2, flexShrink: 1, minWidth: 0, gap: Space.lg },
  muted: { ...Typography.bodySmall, color: Colors.textMuted },
  cardTitle: { ...Typography.h3 },
  fields: { flexDirection: 'row', flexWrap: 'wrap', rowGap: Space.base, columnGap: Space.lg },
  field: { flexBasis: 200, flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 2 },
  label: { ...Typography.caption },
  value: { ...Typography.body },
  valueEmpty: { ...Typography.body, color: Colors.textMuted },
  storeRow: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingVertical: Space.sm },
  rowBorder: { borderTopWidth: 1, borderTopColor: Colors.borderSubtle, paddingTop: Space.md },
  storeIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgSubtle },
  device: { gap: Space.sm, alignItems: 'stretch' },
  deviceCode: { ...Typography.caption, textAlign: 'center', fontVariant: ['tabular-nums'] },
}))
