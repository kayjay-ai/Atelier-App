import { useMemo, useState, type ReactNode } from 'react'
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native'
import type { OwnerStoreStatus } from '../../lib/api'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import { Icon, Sheet, UnderlineTabs, hoverProps, isTouchDevice } from '../../lib/ui'
import { Pill, StatusPill } from './kit'

// ─── The owner's "?" help: store statuses, invites and credits ────────────────
// The round "?" every page uses (as HelpButton: light purple, bigger for a finger)
// in a page header; it opens one sheet with three tabs. The
// words follow the rules they explain: the statuses come from the
// b2b_owner_stores view (owner-portal.sql), the invite from b2b_store_invites
// (single use, 7 days), the credits from GLOSSARY.md. Change them together.

export type HelpTopic = 'statuses' | 'invites' | 'credits'

const TOPICS = [
  { value: 'statuses', label: 'Statuses' },
  { value: 'invites', label: 'Invites' },
  { value: 'credits', label: 'Credits' },
] as const

// In the order a store moves through them.
const STATUSES: { status: OwnerStoreStatus; text: string }[] = [
  { status: 'invited', text: 'You’ve sent the invite and the manager hasn’t accepted it yet. The link works for 7 days.' },
  { status: 'invite_expired', text: 'The link went unused for 7 days. Resend the invite from the store’s menu, or delete the store.' },
  { status: 'pending', text: 'The manager accepted and set up their login, but hasn’t bought a plan yet.' },
  { status: 'active', text: 'On a plan or free trial, with credits left.' },
  { status: 'low_credits', text: 'Under 10% of the plan’s credits left. The manager can choose a plan or top-up from Plan & Credits in the store app.' },
  { status: 'expired', text: 'The plan or free trial ended, or the credits ran out, and it wasn’t renewed. Try-ons stop until the manager buys a plan.' },
  { status: 'deactivated', text: 'You turned the store off. Its iPads are signed out and its credits are frozen. To turn it back on, contact Atelier support.' },
]

export function OwnerHelpButton({ topic = 'statuses' }: { topic?: HelpTopic }) {
  useTheme()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<HelpTopic>(topic)
  const touch = useMemo(isTouchDevice, [])
  return (
    <>
      <TouchableOpacity
        style={[x.button, touch && x.buttonTouch]} onPress={() => { setTab(topic); setOpen(true) }} hitSlop={12}
        accessibilityRole="button" accessibilityLabel="Help: statuses, invites and credits"
        {...hoverProps('icon', 'Help', 'below')}
      >
        <Icon name="help" size={touch ? 17 : 15} color={Colors.accentText} />
      </TouchableOpacity>
      <Sheet visible={open} title="How your stores work" onClose={() => setOpen(false)} width={560}>
        <UnderlineTabs options={TOPICS} value={tab} onChange={setTab} accessibilityLabel="Help topic" />
        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={x.body}>
          {tab === 'statuses' && <Statuses />}
          {tab === 'invites' && <Invites />}
          {tab === 'credits' && <Credits />}
        </ScrollView>
      </Sheet>
    </>
  )
}

function Statuses() {
  useTheme()
  return (
    <>
      <Text style={x.lead}>Every store shows one status, in the Status column on Home.</Text>
      {STATUSES.map(({ status, text }) => (
        <View key={status} style={x.row}>
          <View style={x.pillCol}><StatusPill status={status} /></View>
          <Text style={x.text}>{text}</Text>
        </View>
      ))}
      <View style={x.row}>
        <View style={x.pillCol}><Pill label="Paused" tone="warning" /></View>
        <Text style={x.text}>
          Shown next to the status when you or the store paused it. Plan credits are on hold; top-up credits can still be used. The billing cycle keeps running.
        </Text>
      </View>
      <Note>
        <B>Needs attention</B> counts stores with low credits, an expired plan or an expired invite, and invites whose email didn’t arrive.
      </Note>
    </>
  )
}

function Invites() {
  useTheme()
  return (
    <>
      <Step n={1} title="Add the store">
        On Add Store, enter the store’s details and its manager’s email. We email the manager an invite link. The store shows as Invited.
      </Step>
      <Step n={2} title="The manager accepts">
        The link works once, for 7 days. The manager opens it and sets a password, or signs in if they already have an Atelier account. The store moves to Pending.
      </Step>
      <Step n={3} title="The manager buys a plan">
        In the store app, on Plan & Credits. The store becomes Active and its iPads can start try-ons.
      </Step>
      <Text style={x.heading}>If something goes wrong</Text>
      <Bullet>If the email doesn’t arrive, the store shows “Email not delivered”. Tap Resend, or fix the address with Edit manager email.</Bullet>
      <Bullet>To send the invite yourself, for example on WhatsApp, use Copy invite link in the store’s menu.</Bullet>
      <Bullet>Revoke invite cancels the link and removes the store. You can add it again later.</Bullet>
      <Note>One email manages one store, so each store needs its own manager email.</Note>
    </>
  )
}

function Credits() {
  useTheme()
  return (
    <>
      <Text style={x.lead}>
        Each try-on uses one credit. Style, colour and size checks are free. A store’s credits are shared by all of its iPads.
      </Text>
      <Text style={x.heading}>Two kinds of credits</Text>
      <Bullet><B>Plan credits</B> come with the store’s plan for each billing cycle. They expire when the cycle ends and don’t carry over.</Bullet>
      <Bullet><B>Top-up credits</B> are bought on top of the plan. They never expire and are used after plan credits.</Bullet>
      <Text style={x.heading}>Who pays</Text>
      <Bullet>Each store pays for its own plan and top-ups in the store app, on Plan & Credits. Its payments show under Last payment.</Bullet>
      <Text style={x.heading}>What Home shows</Text>
      <Bullet><B>Credits used / total</B>: plan credits used this cycle, out of what the plan includes.</Bullet>
      <Bullet><B>Credits used this month</B>: try-ons across all your stores since the 1st of this month.</Bullet>
      <Note>Pausing a store puts its plan credits on hold, but the cycle keeps running, so plan credits still expire at its end.</Note>
    </>
  )
}

const B = ({ children }: { children: ReactNode }) => <Text style={{ ...Weight.semibold, color: Colors.text }}>{children}</Text>

function Bullet({ children }: { children: ReactNode }) {
  useTheme()
  return (
    <View style={x.bullet}>
      <Text style={x.dot}>•</Text>
      <Text style={x.text}>{children}</Text>
    </View>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  useTheme()
  return (
    <View style={x.row}>
      <View style={x.num}><Text style={x.numText}>{n}</Text></View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={x.stepTitle}>{title}</Text>
        <Text style={x.text}>{children}</Text>
      </View>
    </View>
  )
}

function Note({ children }: { children: ReactNode }) {
  useTheme()
  return (
    <View style={x.note}>
      <Icon name="info" size={16} color={Colors.textMuted} />
      <Text style={[x.text, { flex: 1 }]}>{children}</Text>
    </View>
  )
}

const x = themed(() => StyleSheet.create({
  button: {
    width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.accentTint,
  },
  buttonTouch: { width: 34, height: 34, borderRadius: 17 },
  body: { gap: Space.md, paddingTop: Space.sm, paddingBottom: Space.xs },
  lead: { ...Typography.bodySmall, color: Colors.textMuted },
  heading: { ...Typography.label, color: Colors.text, marginTop: Space.sm },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Space.md },
  pillCol: { width: 128, alignItems: 'flex-start' },
  text: { ...Typography.bodySmall, color: Colors.textMuted, flex: 1, minWidth: 0 },
  bullet: { flexDirection: 'row', gap: Space.sm, paddingLeft: Space.xs },
  dot: { ...Typography.bodySmall, color: Colors.textMuted },
  num: { width: 24, height: 24, borderRadius: 12, backgroundColor: Colors.secondary, alignItems: 'center', justifyContent: 'center' },
  numText: { ...Typography.caption, ...Weight.semibold, color: Colors.onSecondary },
  stepTitle: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.text },
  note: {
    flexDirection: 'row', gap: Space.sm, alignItems: 'flex-start', padding: Space.md, marginTop: Space.xs,
    borderRadius: Radius.md, backgroundColor: Colors.bgSubtle,
  },
}))
