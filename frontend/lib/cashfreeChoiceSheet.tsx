import { useEffect, useMemo, useState } from 'react'
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native'
import { Colors, Typography, Space, Radius, themed, useTheme } from './theme'
import { Field, PillButton, SearchField, Sheet } from './ui'

// After a shopper picks Cashfree on Google Play's choice screen (Android, India):
// Cashfree needs their mobile number, and Google needs their state for the
// payment we report to it (backend/lib/alternativeBilling.mjs). Both are
// remembered on the device by the caller.

/** "TAMIL NADU" → "Tamil Nadu" */
export const stateLabel = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\bAnd\b/g, 'and')

export function CashfreeChoiceSheet({ visible, states, phone, state, busy, onCancel, onPay, tenDigit }: {
  visible: boolean
  /** Google's state names (from the server). */
  states: string[]
  phone: string
  state: string | null
  busy: boolean
  onCancel: () => void
  onPay: (mobile: string, state: string) => void
  tenDigit: (s: string) => string | null
}) {
  useTheme()
  const [mobile, setMobile] = useState(phone)
  const [picked, setPicked] = useState<string | null>(state)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!visible) return
    setMobile(phone); setPicked(state && states.includes(state) ? state : null); setQuery(''); setError(null)
  }, [visible, phone, state, states])
  const shown = useMemo(() => {
    const q = query.trim().toUpperCase()
    return q ? states.filter((s) => s.includes(q)) : states
  }, [query, states])

  function pay() {
    const m = tenDigit(mobile)
    if (!m) { setError('Enter your 10-digit mobile number.'); return }
    if (!picked) { setError('Choose your state.'); return }
    onPay(m, picked)
  }

  return (
    <Sheet visible={visible} title="Pay with Cashfree" onClose={onCancel} closeDisabled={busy}>
      <Text style={s.lead}>Cashfree needs your mobile number. Your state is needed for the tax record of this payment.</Text>
      <Field
        label="Mobile number"
        value={mobile}
        onChangeText={(t) => { setMobile(t); setError(null) }}
        placeholder="10-digit mobile number"
        keyboardType="phone-pad"
        autoComplete="tel"
        maxLength={16}
        tone="card"
        containerStyle={{ marginTop: 0 }}
      />
      <View style={{ gap: Space.sm }}>
        <Text style={s.label}>State{picked ? `: ${stateLabel(picked)}` : ''}</Text>
        <SearchField value={query} onChangeText={setQuery} placeholder="Search states" />
        <ScrollView style={s.list} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {shown.map((st) => (
            <Pressable
              key={st}
              onPress={() => { setPicked(st); setError(null) }}
              accessibilityRole="radio"
              accessibilityState={{ selected: picked === st }}
              style={[s.row, picked === st && s.rowOn]}
            >
              <Text style={[s.rowText, picked === st && s.rowTextOn]}>{stateLabel(st)}</Text>
            </Pressable>
          ))}
        </ScrollView>
      </View>
      {error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}
      <PillButton label="Continue to Cashfree" variant="gold" loading={busy} onPress={pay} />
    </Sheet>
  )
}

const s = themed(() => StyleSheet.create({
  lead: { ...Typography.bodySmall, color: Colors.textMuted },
  label: { ...Typography.label },
  list: { maxHeight: 220, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md },
  row: { paddingVertical: Space.sm, paddingHorizontal: Space.md },
  rowOn: { backgroundColor: Colors.bgDark },
  rowText: { ...Typography.body },
  rowTextOn: { color: Colors.textOnDark },
  error: { ...Typography.bodySmall, color: Colors.error },
}))
