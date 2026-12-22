const FIT_ADJUSTMENT = {
  snug: -0.5,
  'true-to-size': 0,
  relaxed: 0.5,
}

/**
 * Local fallback when Claude is unavailable: finds the closest size by chest/waist/hip
 * distance, then nudges up or down a half-step based on fit preference.
 */
export function recommendSize(measurements, sizeChart) {
  const usable = sizeChart.filter((s) => s.chest || s.waist || s.hip)
  if (usable.length === 0) {
    return {
      size: sizeChart[0]?.size ?? 'One Size',
      confidence: 'high',
      explanation:
        "One Size, no question — this piece is cut to move with almost any frame, so there's nothing to second-guess here.",
    }
  }

  // Every measurement is optional: compare only the ones the client gave.
  const dims = [['chest', 'chestIn'], ['waist', 'waistIn'], ['hip', 'hipIn']]
    .filter(([, key]) => Number(measurements?.[key]) > 0)
  if (dims.length === 0) {
    const usual = String(measurements?.usualSize ?? '').trim().toUpperCase()
    const match = usual && usable.find((s) => String(s.size).toUpperCase() === usual)
    const pick = match || usable[Math.floor((usable.length - 1) / 2)]
    return {
      size: pick.size,
      confidence: 'low',
      explanation: match
        ? `${pick.size}, your usual size. Add your chest, waist and hip on your Profile for a call based on this piece's size chart.`
        : `${pick.size} is the middle of this size chart. Add your chest, waist and hip on your Profile for an accurate size.`,
    }
  }

  let bestIndex = 0
  let bestScore = Infinity
  usable.forEach((entry, i) => {
    const score = dims.reduce((sum, [col, key]) => sum + (entry[col] ? Math.abs(entry[col] - Number(measurements[key])) : 0), 0)
    if (score < bestScore) {
      bestScore = score
      bestIndex = i
    }
  })

  const adjustment = FIT_ADJUSTMENT[measurements.fitPreference] ?? 0
  let finalIndex = bestIndex
  if (adjustment > 0 && bestIndex < usable.length - 1) finalIndex += 1
  if (adjustment < 0 && bestIndex > 0) finalIndex -= 1

  const recommended = usable[finalIndex]

  return {
    size: recommended.size,
    confidence: 'medium',
    explanation: `${recommended.size}, no question. With your measurements and this fabric's hand, it gives you the cleanest line — close enough to feel tailored, with just enough ease to move through the day without thinking about it.`,
  }
}
