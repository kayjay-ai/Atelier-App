import { askJson, imagePart, measurementsLine } from './ai.mjs'
import { catalogPromptLines, groundPicks } from './catalog.mjs'
import { styleSystemPrompt, sizeSystemPrompt, sizeImageSystemPrompt } from './prompts.mjs'
import { cleanSwatches } from './colorSwatch.mjs'

// =============================================================================
// The Gemini request of the AI features whose prompt wording the admin portal
// can edit (style, size from the catalog, size from a photo). The routes
// (routes/ai.mjs) and the admin prompt test (lib/promptTest.mjs) both call
// these, so a test sends exactly what the live feature sends. `wording` is the
// edited opening of the prompt, or null for the code's own.
// Each returns askJson's { ok: true, data } | { ok: false, reason }.
// =============================================================================

/** "Style me". `catalog` (catalogOrNull) lets it pick real products; null → no picks. */
export function askStyle({ measurements, occasion, photoBase64 }, { catalog = null, wording = null, client } = {}) {
  return askJson({
    label: 'Style',
    system: styleSystemPrompt(catalog ? catalogPromptLines(catalog) : null, wording),
    parts: [
      ...(photoBase64 ? [imagePart(photoBase64)] : []),
      {
        text: `${measurementsLine(measurements, 'Measurements') ?? 'No measurements provided.'}
Occasion: ${occasion || 'everyday'}
${photoBase64 ? 'A photo of the client is attached — read their colouring and proportions directly from it.' : 'No photo provided — work from measurements alone.'}

Please give me your stylist's read on what I should be wearing.`,
      },
    ],
    accept: (d) => {
      if (!d.archetype) return false
      const { picks, dropped } = groundPicks(d.picks, catalog)
      if (dropped.length) console.warn(`[Atelier] Style: dropped ${dropped.length} pick(s) not in the catalog: ${dropped.join(', ')}`)
      d.picks = picks
      if (Array.isArray(d.palettes)) {
        d.palettes = d.palettes.map((p) => ({ ...p, colors: cleanSwatches(p?.colors) })).filter((p) => p.name && p.colors.length)
      }
      return true
    },
    ...(client !== undefined ? { client } : {}),
  })
}

/** Size Assist from a catalog garment's specs (the legacy request shape). */
export function askSizeCatalog({ measurements, garment }, { wording = null, client } = {}) {
  return askJson({
    label: 'Size (catalog)',
    system: sizeSystemPrompt(wording),
    parts: [{
      text: `Garment: ${garment.name || 'this piece'}
Fabric: ${garment.fabric || 'unknown'}
Fit: ${garment.fit || 'unknown'}
Size chart: ${JSON.stringify(garment.sizeChart || [])}
${measurementsLine(measurements, 'Client')}`,
    }],
    accept: (d) => !!d.size,
    ...(client !== undefined ? { client } : {}),
  })
}

/** Size Assist from a garment photo (the current request shape). */
export function askSizePhoto({ measurements, garmentImageBase64, garmentName, sizeChartText }, { wording = null, client } = {}) {
  return askJson({
    label: 'Size (image)',
    system: sizeImageSystemPrompt(wording),
    parts: [
      imagePart(garmentImageBase64),
      {
        text: `Garment name: ${garmentName || 'unknown'}${sizeChartText ? `\nRetailer size chart (pasted by user):\n${sizeChartText}` : '\nNo size chart provided — infer from the garment image.'}

${measurementsLine(measurements)}`,
      },
    ],
    accept: (d) => !!d.size,
    ...(client !== undefined ? { client } : {}),
  })
}
