// Garments Atelier won't try on: underwear, swimwear and see-through pieces.
// Used by POST /api/safety/check (the app asks before a try-on) and by
// POST /api/tryon itself, so no caller (store tablet, old build, direct API
// call) can skip it. The image itself is judged by the try-on plan pass
// (lib/tryon.mjs), and the finished image by its QA pass.

export const RESTRICTED_GARMENT_MESSAGE =
  "This piece isn't supported for virtual try-on. We focus on outerwear, tops, bottoms, dresses, and accessories."

// Whole words only, so "bracelet", "zebra" or "cobra" don't match "bra".
const RESTRICTED_WORDS = [
  'lingerie', 'bikini', 'bikinis', 'underwear', 'swimwear', 'swimsuit', 'swimsuits', 'thong', 'thongs',
  'bra', 'bras', 'bralette', 'panty', 'panties', 'g-string', 'g string', 'knicker', 'knickers', 'negligee',
  'sheer bodysuit', 'bodysuit sheer', 'see-through', 'see through', 'transparent', 'nipple', 'pasties',
  'corset', 'bathing suit', 'one-piece swim', 'swim trunks', 'trunks', 'speedo', 'boardshort', 'boardshorts',
]
const RESTRICTED_RE = new RegExp(
  `(^|[^a-z0-9])(${RESTRICTED_WORDS.map((w) => w.replace(/[-\s]/g, '[-\\s]?')).join('|')})(?=$|[^a-z0-9])`,
  'i',
)

/** True when a garment's name or description names a piece we don't try on. */
export function restrictedGarmentName(...texts) {
  return RESTRICTED_RE.test(texts.filter((t) => typeof t === 'string').join(' '))
}
