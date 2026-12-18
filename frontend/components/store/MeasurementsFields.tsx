import { View, Text, StyleSheet } from 'react-native'
import { Typography, Space, themed, useTheme } from '../../lib/theme'
import { Field, Segmented } from '../../lib/ui'
import type { CustomerMeasurements } from '../../lib/types'

// Staff-entered body measurements for a walk-in customer (needed only for Size
// Assist). Values are kept as strings while editing; parseMeasurements validates.

export type MeasurementValues = Record<'heightCm' | 'weightKg' | 'chestIn' | 'waistIn' | 'hipIn', string> & {
  fitPreference: CustomerMeasurements['fitPreference']
}

const FIELDS: { key: Exclude<keyof MeasurementValues, 'fitPreference'>; label: string; unit: string }[] = [
  { key: 'heightCm', label: 'Height', unit: 'cm' },
  { key: 'weightKg', label: 'Weight', unit: 'kg' },
  { key: 'chestIn',  label: 'Chest',  unit: 'in' },
  { key: 'waistIn',  label: 'Waist',  unit: 'in' },
  { key: 'hipIn',    label: 'Hip',    unit: 'in' },
]

const FITS: CustomerMeasurements['fitPreference'][] = ['slim', 'regular', 'relaxed']

export function emptyMeasurementValues(m?: CustomerMeasurements | null): MeasurementValues {
  return {
    heightCm: m ? String(m.heightCm) : '',
    weightKg: m ? String(m.weightKg) : '',
    chestIn:  m ? String(m.chestIn) : '',
    waistIn:  m ? String(m.waistIn) : '',
    hipIn:    m ? String(m.hipIn) : '',
    fitPreference: m?.fitPreference ?? 'regular',
  }
}

/** null = nothing entered (allowed); error = partially or wrongly filled. */
export function parseMeasurements(v: MeasurementValues):
  { measurements: CustomerMeasurements | null; error?: undefined } | { error: string } {
  const filled = FIELDS.filter((f) => v[f.key].trim() !== '')
  if (filled.length === 0) return { measurements: null }
  const nums = Object.fromEntries(FIELDS.map((f) => [f.key, Number(v[f.key].replace(',', '.'))]))
  const bad = FIELDS.filter((f) => !(nums[f.key] > 0))
  if (bad.length) return { error: `Fill in ${bad.map((f) => f.label.toLowerCase()).join(', ')} — or leave all measurements empty.` }
  return { measurements: { ...(nums as Omit<CustomerMeasurements, 'fitPreference'>), fitPreference: v.fitPreference } }
}

export function MeasurementsFields({ value, onChange }: {
  value: MeasurementValues
  onChange: (v: MeasurementValues) => void
}) {
  useTheme()
  return (
    <View style={{ gap: Space.base }}>
      <View style={s.grid}>
        {FIELDS.map((f) => (
          <Field
            key={f.key}
            label={f.label}
            value={value[f.key]}
            onChangeText={(t) => onChange({ ...value, [f.key]: t })}
            keyboardType="decimal-pad"
            placeholder="0"
            right={<Text style={s.unit}>{f.unit}</Text>}
            containerStyle={s.cell}
          />
        ))}
      </View>
      <View style={{ gap: 6 }}>
        <Text style={Typography.fieldLabel}>Fit preference</Text>
        <Segmented
          options={FITS.map((fit) => ({ value: fit, label: fit[0].toUpperCase() + fit.slice(1) }))}
          value={value.fitPreference}
          onChange={(fit) => onChange({ ...value, fitPreference: fit })}
          accessibilityLabel="Fit preference"
        />
      </View>
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: Space.md },
  cell: { flexGrow: 1, flexBasis: 130 },
  unit: { ...Typography.caption, paddingRight: Space.base },
}))
