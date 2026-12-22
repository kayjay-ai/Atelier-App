// =============================================================================
// The AI features, under one name each, and what that name maps to in every
// other vocabulary:
//   embedKey   — website-embed partner toggle (embedClients.mjs FEATURE_KEYS)
//   storeKey   — B2B store toggle (b2b_store_features.feature)
//   partnerCost — credits an embed partner spends per call (credits.mjs)
//   ledgers    — also spends a B2B store / B2C member credit (try-on only)
//   perCaller  — calls one caller (a member, a store's iPad, an embed user) may
//                make per RATE_WINDOW_MS; more get a 429 (routes/ai.mjs). Every
//                call costs a Gemini request, free features included.
// A null key means that gate doesn't apply to the feature.
// =============================================================================

export const FEATURES = {
  tryon:   { embedKey: 'virtual_tryon',      storeKey: 'tryon', partnerCost: 1, ledgers: true,  perCaller: 20 },
  style:   { embedKey: 'style_color_assist', storeKey: 'style', partnerCost: 1, ledgers: false, perCaller: 30 },
  // Colour analysis is half of "Style me", so it follows the style toggles.
  color:   { embedKey: 'style_color_assist', storeKey: 'style', partnerCost: 1, ledgers: false, perCaller: 30 },
  size:    { embedKey: 'size_assist',        storeKey: 'size',  partnerCost: 0, ledgers: false, perCaller: 60 },
  // "Should I buy it?" and the garment safety screen are free and ungated.
  verdict: { embedKey: null,                 storeKey: null,    partnerCost: 0, ledgers: false, perCaller: 60 },
  safety:  { embedKey: null,                 storeKey: null,    partnerCost: 0, ledgers: false, perCaller: 120 },
  // "In your palette / Outside your palette" on a try-on: the garment's colour
  // against the shopper's own colour analysis. Free, like the safety screen.
  palette: { embedKey: null,                 storeKey: null,    partnerCost: 0, ledgers: false, perCaller: 120 },
}

/** The window the perCaller limits count over. */
export const RATE_WINDOW_MS = 10 * 60_000

/**
 * All AI calls from one IP address per window, whoever makes them. Generous,
 * because a store's iPads share the shop's one internet connection.
 */
export const PER_IP_AI_CALLS = 400

/** Product-link lookups (/api/garment/from-url) per caller per window: no Gemini, but each fetches a page. */
export const GARMENT_LINK_PER_CALLER = 60

export function featureSpec(feature) {
  const spec = FEATURES[feature]
  if (!spec) throw new Error(`Unknown feature: ${feature}`)
  return spec
}
