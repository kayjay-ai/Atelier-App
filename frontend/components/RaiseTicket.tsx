import { useState } from 'react'
import { View, Text, ScrollView, StyleSheet } from 'react-native'
import { say } from '../lib/wording'
import { raiseSupportTicket, type RaisedTicket, type TicketCategory } from '../lib/api'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../lib/theme'
import { Chip, Field, Icon, PillButton, Sheet } from '../lib/ui'

// "Raise a ticket" in Help & support (SupportCard), in the shopper app, the
// store app and the owner portal: signed in only, never on the sign-in pages.
// POST /api/support/tickets saves it (the admin portal sees it) and emails a
// confirmation with the ticket number; support replies to that email address.
// Closing the sheet keeps what was typed, until the ticket is raised.

const TOPICS: { id: TicketCategory; label: string }[] = [
  { id: 'question', label: 'A question' },
  { id: 'problem', label: 'Something isn’t working' },
  { id: 'payment', label: say('Plans or credits', 'Payments or credits') },
  { id: 'account', label: 'My account' },
  { id: 'feedback', label: 'Feedback or an idea' },
  { id: 'other', label: 'Something else' },
]
const SUBJECT_MAX = 120
const MESSAGE_MAX = 3000
const MESSAGE_MIN = 10

type Problem = { field?: 'category' | 'subject' | 'message'; text: string }

export function RaiseTicketSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  useTheme()
  const [category, setCategory] = useState<TicketCategory | null>(null)
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [done, setDone] = useState<RaisedTicket | null>(null)

  const missing = !category ? 'Choose what your ticket is about.'
    : subject.trim().length < 3 ? 'Add a short subject.'
    : message.trim().length < MESSAGE_MIN ? 'Tell us a little more, so we can help.'
    : null

  function close() {
    if (busy) return
    onClose()
    // A raised ticket starts a fresh form next time; an unsent one is kept.
    if (done) { setDone(null); setCategory(null); setSubject(''); setMessage('') }
    setProblem(null)
  }

  async function send() {
    if (!category || missing || busy) return
    setBusy(true); setProblem(null)
    try {
      setDone(await raiseSupportTicket({ category, subject: subject.trim(), message: message.trim() }))
    } catch (e: any) {
      const field = (e as any)?.field
      setProblem({
        field: field === 'category' || field === 'subject' || field === 'message' ? field : undefined,
        text: e?.message || 'Couldn’t raise your ticket. Please try again.',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet visible={visible} title={done ? 'Ticket raised' : 'Raise a ticket'} onClose={close} closeDisabled={busy} width={560}>
      {done ? (
        <View style={s.done}>
          <View style={s.doneHead}>
            <View style={s.doneIcon}><Icon name="success" size={22} color={Colors.secondary} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.caption}>Your ticket number</Text>
              <Text style={s.ref} selectable>{done.ticket.ref}</Text>
            </View>
          </View>
          <Text style={s.body}>
            {done.confirmationEmail === 'sent'
              ? 'We’ve emailed you a confirmation. We’ll reply to the email address you sign in with. To add anything, reply to that email.'
              : 'Your ticket is saved, but we couldn’t send the confirmation email. Keep this number: we’ll reply to the email address you sign in with.'}
          </Text>
          <View style={s.actions}>
            <PillButton label="Done" size="md" onPress={close} />
          </View>
        </View>
      ) : (
        <ScrollView style={s.scroll} contentContainerStyle={s.form} keyboardShouldPersistTaps="handled">
          <Text style={s.body}>Questions, problems or feedback: tell us here. You’ll get a ticket number by email, and we’ll reply to the email address you sign in with.</Text>

          <View style={{ gap: Space.sm }}>
            <Text style={s.label}>What is it about?</Text>
            <View style={s.chips} accessibilityRole="radiogroup">
              {TOPICS.map((t) => (
                <Chip key={t.id} label={t.label} selected={category === t.id} onPress={() => setCategory(t.id)} />
              ))}
            </View>
            {problem?.field === 'category' && <Text style={s.error}>{problem.text}</Text>}
          </View>

          <Field label="Subject" value={subject} onChangeText={setSubject} maxLength={SUBJECT_MAX}
            placeholder={say('For example: My credits haven’t arrived', 'For example: Paid but no credits')} tone="card" containerStyle={{ marginTop: 0 }}
            error={problem?.field === 'subject' ? problem.text : null} returnKeyType="next" />

          <Field label="Message" value={message} onChangeText={setMessage} multiline maxLength={MESSAGE_MAX}
            placeholder="What happened, and what were you trying to do?" tone="card" containerStyle={{ marginTop: 0 }}
            inputStyle={s.message} textAlignVertical="top"
            hint={message.length > MESSAGE_MAX - 300 ? `${MESSAGE_MAX - message.length} characters left` : undefined}
            error={problem?.field === 'message' ? problem.text : (problem && !problem.field ? problem.text : null)} />

          <View style={s.actions}>
            <PillButton label="Cancel" variant="ghost" size="md" onPress={close} disabled={busy} />
            <PillButton label="Raise ticket" icon="ticket" size="md" onPress={send} loading={busy}
              disabled={!!missing || busy} disabledReason={missing} />
          </View>
        </ScrollView>
      )}
    </Sheet>
  )
}

const s = themed(() => StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  form: { gap: Space.base },
  body: { ...Typography.bodySmall, color: Colors.textMuted, lineHeight: 21 },
  label: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.text },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  message: { minHeight: 120 },
  error: { ...Typography.caption, color: Colors.error },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Space.sm, flexWrap: 'wrap' },
  done: { gap: Space.base },
  doneHead: { flexDirection: 'row', alignItems: 'center', gap: Space.md, padding: Space.md, borderRadius: Radius.md, backgroundColor: Colors.bgSubtle },
  doneIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgCard },
  caption: { ...Typography.caption },
  ref: { ...Typography.h3, letterSpacing: 1 },
}))
