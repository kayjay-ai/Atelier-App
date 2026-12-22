import { useState } from 'react'
import { View, Text, StyleSheet, type StyleProp, type ViewStyle } from 'react-native'
import { reportAiResult, type ReportFeature, type ReportReason } from '../lib/api'
import { Colors, Typography, Space, themed, useTheme } from '../lib/theme'
import { Chip, Field, PillButton, Sheet, TextLink, toast } from '../lib/ui'

// "Report this result" under every AI answer (try-on image, size, verdict,
// style, colour), in the shopper app and the store app. Google Play's
// AI-generated content policy asks for a way to flag offensive output without
// leaving the app. The report goes to POST /api/ai/report; no photo is sent,
// only which result it was (refId) and why.

const REASONS: Record<ReportFeature, { id: ReportReason; label: string }[]> = {
  tryon: [
    { id: 'offensive', label: 'Offensive' },
    { id: 'sexual', label: 'Sexual or revealing' },
    { id: 'distorted', label: 'Distorted or wrong person' },
    { id: 'other', label: 'Something else' },
  ],
  size: [
    { id: 'inaccurate', label: 'Wrong or misleading' },
    { id: 'offensive', label: 'Offensive' },
    { id: 'other', label: 'Something else' },
  ],
  verdict: [
    { id: 'inaccurate', label: 'Wrong or misleading' },
    { id: 'offensive', label: 'Offensive' },
    { id: 'harmful', label: 'Harmful advice' },
    { id: 'other', label: 'Something else' },
  ],
  style: [
    { id: 'offensive', label: 'Offensive' },
    { id: 'inaccurate', label: 'Wrong or misleading' },
    { id: 'harmful', label: 'Harmful advice' },
    { id: 'other', label: 'Something else' },
  ],
  color: [
    { id: 'offensive', label: 'Offensive' },
    { id: 'inaccurate', label: 'Wrong or misleading' },
    { id: 'other', label: 'Something else' },
  ],
}

export function ReportResult({ feature, refId, tone = 'muted', style }: {
  feature: ReportFeature
  /** The saved try-on / result id, when there is one. */
  refId?: string | null
  tone?: 'muted' | 'light'
  style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<ReportReason | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)

  function close() {
    if (busy) return
    setOpen(false); setReason(null); setNote(''); setError(null)
  }

  async function send() {
    if (!reason || busy) return
    setBusy(true); setError(null)
    try {
      await reportAiResult({ feature, reason, note: note.trim() || undefined, refId })
      setSent(true)
      setOpen(false); setReason(null); setNote('')
      toast('Thanks. We’ll review this result.', { title: 'Report sent' })
    } catch (e: any) {
      setError(e?.message || 'Couldn’t send the report. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return <Text style={[s.sent, tone === 'light' && { color: Colors.textOnDarkMuted }, style as object]}>Reported. Thanks for telling us.</Text>
  }

  return (
    <>
      <TextLink label="Report this result" icon="flag" tone={tone} onPress={() => setOpen(true)} style={style} />
      <Sheet visible={open} title="Report this result" onClose={close} closeDisabled={busy}>
        <Text style={s.body}>Atelier’s results are made by AI and can be wrong. Tell us what’s wrong with this one and we’ll review it.</Text>
        <View style={s.chips} accessibilityRole="radiogroup">
          {REASONS[feature].map((r) => (
            <Chip key={r.id} label={r.label} selected={reason === r.id} onPress={() => setReason(r.id)} />
          ))}
        </View>
        <Field label="Anything else?" optional value={note} onChangeText={setNote} multiline maxLength={500}
          placeholder="What did you see?" tone="card" containerStyle={{ marginTop: 0 }} error={error} />
        <View style={s.actions}>
          <PillButton label="Cancel" variant="ghost" size="md" onPress={close} disabled={busy} />
          <PillButton label="Send report" size="md" onPress={send} loading={busy} disabled={!reason || busy}
            disabledReason={!reason ? 'Choose what’s wrong first.' : undefined} />
        </View>
      </Sheet>
    </>
  )
}

const s = themed(() => StyleSheet.create({
  body: { ...Typography.bodySmall, color: Colors.textMuted, lineHeight: 21 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Space.sm, flexWrap: 'wrap' },
  sent: { ...Typography.caption, color: Colors.textMuted, paddingVertical: Space.xs },
}))
