import { useRef } from 'react'
import { View, StyleSheet, type TextInput } from 'react-native'
import { Space, themed, useTheme } from '../lib/theme'
import { Field, focusInput } from '../lib/ui'

// Day / Month / Year boxes — works the same on web, iPad and phones (no native
// date picker differences). Value is the three strings; parseDob validates.
// Typing moves on to the next box by itself only when a box is full (two digits
// for the day and month: "05", not "5"), or on a typed "/", "-", "." or space;
// Backspace in an empty box goes back and deletes there. A pasted full date
// ("15/08/1990") fills all three.

export interface DobValue { day: string; month: string; year: string }

export const dobFromIso = (iso: string | null | undefined): DobValue => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '')
  return m ? { day: String(Number(m[3])), month: String(Number(m[2])), year: m[1] } : { day: '', month: '', year: '' }
}

/** Atelier is for people aged 18 and over (privacy policy; backend lib/consent.mjs). */
export const MIN_AGE = 18
export const UNDER_AGE_MESSAGE = 'Atelier is for people aged 18 and over.'

/** Whole years from a YYYY-MM-DD date of birth to today's date in India, or null. */
export function ageFromIso(iso: string | null | undefined, now = new Date()): number | null {
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now),
  )
  if (!b || !t) return null
  const [by, bm, bd] = b.slice(1).map(Number)
  const [ty, tm, td] = t.slice(1).map(Number)
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0)
}

/** True when the date of birth is known and under MIN_AGE. */
export const isUnderAge = (iso: string | null | undefined) => {
  const age = ageFromIso(iso)
  return age !== null && age < MIN_AGE
}

/** A shopper's date of birth: a real date, and 18 or older. */
export function parseAdultDob(v: DobValue): { iso: string } | { error: string } {
  const parsed = parseDob(v)
  if ('iso' in parsed && isUnderAge(parsed.iso)) return { error: UNDER_AGE_MESSAGE }
  return parsed
}

/** 'YYYY-MM-DD', or an error message for the user. */
export function parseDob(v: DobValue): { iso: string } | { error: string } {
  const d = Number(v.day), m = Number(v.month), y = Number(v.year)
  if (!v.day || !v.month || v.year.length !== 4) return { error: 'Enter your full date of birth.' }
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return { error: 'That date doesn’t exist — check the day and month.' }
  }
  const now = new Date()
  if (date > now || y < now.getFullYear() - 120) return { error: 'Enter your real date of birth.' }
  return { iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` }
}

const PARTS = [
  { key: 'day', label: 'Day', placeholder: 'DD', max: 2, flex: 1 },
  { key: 'month', label: 'Month', placeholder: 'MM', max: 2, flex: 1 },
  { key: 'year', label: 'Year', placeholder: 'YYYY', max: 4, flex: 1.4 },
] as const

/** "15/08/1990", "15-8-1990", "15 08 1990" → the three parts, else null. */
function pastedDate(t: string): DobValue | null {
  const m = /^\s*(\d{1,2})\D+(\d{1,2})\D+(\d{4})\s*$/.exec(t)
  return m ? { day: m[1], month: m[2], year: m[3] } : null
}

export function DateOfBirthField({ value, onChange }: { value: DobValue; onChange: (v: DobValue) => void }) {
  useTheme()
  const refs = [useRef<TextInput>(null), useRef<TextInput>(null), useRef<TextInput>(null)]
  const goTo = (i: number, text: string, how: 'end' | 'all') => focusInput(refs[i]?.current ?? null, text.length, how)

  function typed(i: number, t: string) {
    const p = PARTS[i]
    const whole = pastedDate(t)
    if (whole) { onChange(whole); goTo(2, whole.year, 'end'); return }
    const v = t.replace(/\D/g, '').slice(0, p.max)
    onChange({ ...value, [p.key]: v })
    const next = PARTS[i + 1]
    if (!next || v.length === 0) return
    const grew = v.length > value[p.key].length
    const separator = /[^\d]/.test(t)
    if ((grew && v.length === p.max) || separator) {
      goTo(i + 1, value[next.key], 'all')
    }
  }

  function backspace(i: number) {
    const p = PARTS[i]
    if (i === 0 || value[p.key] !== '') return
    const prev = PARTS[i - 1]
    const left = value[prev.key].slice(0, -1)
    onChange({ ...value, [prev.key]: left })
    goTo(i - 1, left, 'end')
  }

  return (
    <View style={s.row} accessibilityLabel="Date of birth">
      {PARTS.map((p, i) => (
        <Field
          key={p.key}
          inputRef={refs[i]}
          label={p.label}
          value={value[p.key]}
          placeholder={p.placeholder}
          keyboardType="number-pad"
          maxLength={10}
          onChangeText={(t) => typed(i, t)}
          onKeyPress={(e) => { if (e.nativeEvent.key === 'Backspace') backspace(i) }}
          containerStyle={[s.part, { flex: p.flex }]}
          inputStyle={s.input}
          accessibilityLabel={`Birth ${p.label.toLowerCase()}`}
        />
      ))}
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  row:   { flexDirection: 'row', gap: Space.sm },
  part:  { minWidth: 0, marginTop: 0 },
  input: { textAlign: 'center', paddingHorizontal: Space.sm },
}))
