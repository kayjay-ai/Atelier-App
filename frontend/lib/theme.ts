// ─── NexoQuasar Atelier — Design System ───────────────────────────────────────
// Single source of truth for colour, type, spacing, radius, shadow and layout.
// Import from here; never hard-code values in screens.
//
// Colours ("Atelier screens: changes for development", 25 December 2026):
//   white page · #564439 cocoa · #735F54 brown · #A8826A caramel · #ECE4E1 mist
//   #6B45D8 purple and its tint #EEE8FC: actions only (the main button, links
//   that do something, the credits pill). What is chosen (tab, filter, segment)
//   is cocoa, so an action and a selection never look alike.
//   #2F6B3F green and #A8432F red, each with a tint: status.
// Type: Outfit for everything. Alta is only the ATELIER in the logo.
// That document has no dark mode: dark keeps the brand sheet's sand on
// near-black #171717, with the same purple for actions.
//
// Light and dark: the person picks one on their Profile (AppearanceCard).
// Colors, Typography and Shadow always hold the values of the scheme
// in use, and are updated in place when it changes, so:
//   • a stylesheet is wrapped in themed(() => StyleSheet.create({...})), which
//     builds it again for the other scheme;
//   • a component that shows any of these values calls useTheme(), so it draws
//     again when the scheme changes.
import { Appearance, Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { create } from 'zustand'

export type Scheme = 'light' | 'dark'

const BRAND = {
  espresso: '#28201A',
  cocoa:    '#564439',
  sand:     '#CFB091',
  linen:    '#ECE4E1',
  brown:    '#735F54',
  caramel:  '#A8826A',
  purple:   '#6B45D8',
} as const

// Text reaches 4.5:1 on the surfaces it is used on, except `caramel` labels
// (3.5:1 on white), which the design sets on short capitals only.
const LIGHT = {
  // Purple: actions.
  accent:         BRAND.purple, // the main button, the arrow on a card
  onAccent:       '#FFFFFF',
  accentTint:     '#EEE8FC', // the credits pill, the second-rank button, information
  accentText:     BRAND.purple, // purple words and icons on the page or on the tint

  // Caramel: marks, icons, spinners. Never small sentences on white.
  primary:        BRAND.caramel,
  primaryLight:   '#E5D3C0', // text and dividers on cocoa
  primaryDark:    BRAND.caramel, // icons, spinners
  primarySubtle:  '#F6F1EF', // the lightest mist: selected rows, icon circles on white
  accentInk:      BRAND.brown, // small labels
  caramel:        BRAND.caramel, // small capital labels in the design's caramel (YOUR PLAN, THIS WEEK)

  // Ink: text, plain links, outlines, and the fill of whatever is chosen.
  secondary:      BRAND.cocoa,
  secondarySubtle:'#F2ECE9', // skeletons, tracks
  onSecondary:    '#FFFFFF', // text and icons on a `secondary` fill (selected chips and tabs)

  // Surfaces
  bg:             '#FFFFFF', // every page
  bgCard:         '#FFFFFF', // cards, sheets, dialogs (on a hairline)
  bgSubtle:       BRAND.linen, // mist: featured cards, chips, segmented tracks
  bgDark:         BRAND.cocoa, // the cocoa band on Style, full-screen messages, toasts

  // Lines
  border:         '#E3D9D5', // card outlines
  borderSubtle:   BRAND.linen, // dividers inside cards
  borderStrong:   BRAND.cocoa, // focused fields, selected cards
  fieldEdge:      BRAND.brown, // fields and outlined buttons
  dot:            'rgba(86,68,57,0.13)', // the dot grid on mist
  dotOnDark:      'rgba(255,255,255,0.10)', // and on cocoa

  // Text
  text:           BRAND.cocoa,
  textMuted:      BRAND.brown, // secondary text, hints
  textFaint:      '#A6978E', // placeholders and disabled only — not for text people must read
  textOnDark:     '#FFFFFF', // on bgDark
  textOnDarkMuted:'rgba(255,255,255,0.80)',
  textOnPrimary:  BRAND.espresso, // on caramel
  onLight:        BRAND.cocoa, // on a white button over cocoa

  // Semantic
  success:        '#2F6B3F',
  successBg:      '#E6F1E8',
  error:          '#A8432F',
  errorBg:        '#F8E7E3',
  onError:        '#FFFFFF',
  warning:        '#8B6914',
  warningBg:      '#FEF9E7',
  warningLine:    '#F4E7B8',
  errorLine:      '#EBCBC4',
  // Buttons that interrupt something but can be undone (pause).
  caution:        '#F2A53A',
  onCaution:      BRAND.espresso,

  scrim:          'rgba(40,32,26,0.52)',
}

export type Palette = { [K in keyof typeof LIGHT]: string }

// Dark surfaces are a near-black neutral (#171717) rather than espresso, so the
// page reads as black with sand on it; cards and lines carry only a trace of
// warmth.
const DARK: Palette = {
  accent:         BRAND.purple,
  onAccent:       '#FFFFFF',
  accentTint:     '#2B2440',
  accentText:     '#B9A6F6',

  primary:        BRAND.sand,
  primaryLight:   '#E3CCB3',
  primaryDark:    '#B8977A',
  primarySubtle:  '#272219', // sand wash on black
  accentInk:      BRAND.sand,
  caramel:        '#B8977A',

  secondary:      BRAND.sand,
  secondarySubtle:'#262422',
  onSecondary:    BRAND.espresso,

  bg:             '#171717',
  bgCard:         '#1F1D1B',
  bgSubtle:       '#292624',
  bgDark:         '#282522', // featured cards and toasts: a step lighter than cards

  border:         '#34302C',
  borderSubtle:   '#262321',
  borderStrong:   BRAND.sand,
  fieldEdge:      '#6E6053',
  dot:            'rgba(207,176,145,0.10)',
  dotOnDark:      'rgba(207,176,145,0.10)',

  text:           BRAND.sand,
  textMuted:      '#AD967F',
  textFaint:      '#86735F',
  textOnDark:     BRAND.linen,
  textOnDarkMuted:'rgba(236,228,225,0.76)',
  textOnPrimary:  BRAND.espresso,
  onLight:        BRAND.cocoa,

  success:        '#86CFA0',
  successBg:      '#1E3326',
  error:          '#EE806C',
  errorBg:        '#3E211B',
  onError:        BRAND.espresso,
  warning:        '#E2C26E',
  warningBg:      '#3A3019',
  warningLine:    '#5A4A22',
  errorLine:      '#5E2E25',
  caution:        '#EFAE55',
  onCaution:      BRAND.espresso,

  scrim:          'rgba(0,0,0,0.6)',
}

export const Palettes: Record<Scheme, Palette> = { light: LIGHT, dark: DARK }

/** The colours of the scheme in use (updated in place when it changes). */
export const Colors: Palette = { ...LIGHT }

// ─── Typefaces ────────────────────────────────────────────────────────────────
// Outfit (SIL OFL) sets everything: headings, titles and big numbers in
// semibold, body text in regular. Alta (Aaron Amar) is the ATELIER of the logo
// and nothing else (components/BrandLockup, the opening screen, the watermark).
// Outfit has no ₹ sign; the device's own face draws that one glyph.
//
// Web loads the faces from public/fonts through @font-face in app/+html.tsx,
// as one family with real weights, so fontWeight picks the right file.
// iOS / Android can't map fontWeight onto a custom family, so each weight is
// its own family name (loaded by useFonts in app/_layout.tsx) — use Weight.*
// rather than a bare fontWeight.
const web = Platform.OS === 'web'

/** Alta: the ATELIER in the logo only. */
export const FONT_DISPLAY = web ? '"Alta", "Didot", Georgia, serif' : 'Alta-Regular'
const SANS = '"Outfit", -apple-system, "Segoe UI", Roboto, sans-serif'

/** The body / interface family (regular weight on native). */
export const FONT = web ? SANS : 'Outfit-Regular'

export const NATIVE_FONTS = {
  regular:  'Outfit-Regular',
  medium:   'Outfit-Medium',
  semibold: 'Outfit-SemiBold',
  display:  'Alta-Regular',
} as const

const weight = (w: '400' | '500' | '600', native: string) =>
  (web ? { fontFamily: SANS, fontWeight: w } : { fontFamily: native, fontWeight: 'normal' }) as {
    fontFamily: string; fontWeight: '400' | '500' | '600' | 'normal'
  }

/** Spread after a Typography token to change its weight: { ...Typography.body, ...Weight.semibold }. */
export const Weight = {
  regular:  weight('400', NATIVE_FONTS.regular),
  medium:   weight('500', NATIVE_FONTS.medium),
  semibold: weight('600', NATIVE_FONTS.semibold),
}

// Type scale: 12 · 13 · 15 · 17 · 22 · 30. Headings go through <Title> (lib/ui):
// h1 (30) for every page title, h2 (22) for every card and dialog heading.
// Text keeps to these tokens (no one-off font sizes); headings, buttons, labels
// and links are in sentence case.
const typography = (c: Palette) => ({
  h1:      { ...Weight.semibold, fontSize: 30, lineHeight: 37, letterSpacing: -0.3, color: c.text },
  h2:      { ...Weight.semibold, fontSize: 22, lineHeight: 28, letterSpacing: -0.2, color: c.text },
  h3:      { ...Weight.semibold, fontSize: 17, lineHeight: 24, letterSpacing: -0.1, color: c.text },
  body:    { ...Weight.regular, fontSize: 15, lineHeight: 23, color: c.text },
  bodySmall: { ...Weight.regular, fontSize: 13, lineHeight: 20, color: c.text },
  caption: { ...Weight.regular, fontSize: 12, lineHeight: 17, color: c.textMuted },
  /** Card labels in the mockups' style (COLOUR ANALYSIS). Write the text in capitals. */
  label:   { ...Weight.semibold, fontSize: 11, lineHeight: 15, letterSpacing: 1.1, color: c.textMuted },
  /** Form labels and small headings: sentence case. */
  fieldLabel: { ...Weight.semibold, fontSize: 13, lineHeight: 18, color: c.text },
  button:  { ...Weight.semibold, fontSize: 15, lineHeight: 20, letterSpacing: 0.1 },
  /** Figures (credits, prices, counts, sizes): semibold, with even-width digits. */
  numeral: { ...Weight.semibold, fontSize: 44, lineHeight: 50, letterSpacing: -0.5, color: c.text },
})

export const Typography = typography(LIGHT)

// Spacing scale — use only these values for margin / padding / gap.
export const Space = {
  xs:   4,
  sm:   8,
  md:   12,
  base: 16,
  lg:   24,
  xl:   32,
  xxl:  48,
} as const

// Radius follows hierarchy: the larger the surface, the larger the radius.
//   sm   chips' inner parts, thumbnails, checkboxes
//   md   small tiles, menus
//   lg   cards and list rows
//   xl   hero cards, sheets, dialogs
//   full buttons, fields, pills, segmented controls
export const Radius = {
  sm:   8,
  md:   12,
  lg:   20,
  xl:   24,
  full: 999,
} as const

// Page widths and gutters. Every page centres one column of one of these widths.
export const Layout = {
  reading: 720,   // forms, profile, single-column flows
  app:     960,   // store app pages, try-on with results side by side
  wide:    1280,  // dashboards and tables
  /** From this width the tab bar moves into the top bar (as on iPadOS 18) and sign-in splits in two. */
  desktop: 1024,
  /** Horizontal page padding for a window width. */
  gutter: (width: number) => (width < 400 ? Space.base : width < 1024 ? Space.lg : Space.xl),
} as const

// NexoQuasar's Q (violet → blue → mint), left to right: the fill of every
// "Try it on" button and the border of the size buttons. The middle is a touch
// deeper than the logo's so white text reads on it. `brand` is the same gradient
// in the logo's own colours, #8907E1 to mint #18F592, for the Style button: it
// is cut where the design cuts it (about 70% of the way), so the white words
// never sit on the mint. Nothing else uses either: other actions are purple.
export const Gradient = {
  brand: ['#8907E1', '#8907E1', '#3AAEAA'] as readonly [string, string, string],
  brandStops: [0, 0.35, 1] as readonly [number, number, number],
  quasar: ['#8510DE', '#4C72B6', '#1DBE8C'] as readonly [string, string, string],
  start: { x: 0, y: 0 },
  end:   { x: 1, y: 0 },
} as const

// Shadows: images and floating things only. Cards of text sit on a hairline.
// boxShadow works the same on the web and on iOS / Android (React Native 0.76+).
const shadow = (s: Scheme) => {
  const ink = s === 'dark' ? '0, 0, 0' : '40, 32, 26'
  const k = s === 'dark' ? 2.4 : 1
  return {
    /** Product and try-on image cards. */
    card:  { boxShadow: `0px 10px 28px rgba(${ink}, ${0.09 * k})` },
    /** A small lift: the chosen segment, the focused code box. */
    lift:  { boxShadow: `0px 2px 8px rgba(${ink}, ${0.14 * k})` },
    /** Menus, dialogs, toasts, drawers. */
    pop:   { boxShadow: `0px 16px 40px rgba(${ink}, ${0.18 * k})` },
    nav:   { boxShadow: `0px -4px 20px rgba(${ink}, ${0.08 * k})` },
  }
}

export const Shadow = shadow('light')

export const Motion = {
  fast: 160,
  base: 240,
} as const

// ─── Light / dark ─────────────────────────────────────────────────────────────
let current: Scheme = 'light'

/** The scheme in use, read outside React (prefer useTheme in components). */
export const currentScheme = (): Scheme => current

// Update the shared objects in place, so anything holding a reference to one
// of them (Typography.body, Shadow.card) sees the new values too.
function assignDeep(target: Record<string, any>, next: Record<string, any>) {
  for (const k of Object.keys(next)) {
    const v = next[k]
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') assignDeep(target[k], v)
    else target[k] = v
  }
}

const STORAGE_KEY = 'atelier.colorScheme'

/** The theme-color for the browser's toolbar, per scheme. Kept in step with app/+html.tsx. */
export const BROWSER_BAR: Record<Scheme, string> = { light: LIGHT.bg, dark: DARK.bg }

function applyScheme(s: Scheme) {
  current = s
  Object.assign(Colors, Palettes[s])
  assignDeep(Typography, typography(Palettes[s]))
  assignDeep(Shadow, shadow(s))
  if (web && typeof document !== 'undefined') {
    const html = document.documentElement
    html.dataset.theme = s
    html.style.colorScheme = s
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BROWSER_BAR[s])
  } else if (!web) {
    // Native pickers, alerts and the keyboard follow the app's scheme.
    try { Appearance.setColorScheme?.(s) } catch { /* older runtime: they keep the system's */ }
  }
}

const useSchemeStore = create<{ scheme: Scheme }>()(() => ({ scheme: 'light' }))

/** Switch the whole app to `s` and remember it on this device. */
export function setColorScheme(s: Scheme, opts: { remember?: boolean } = {}) {
  applyScheme(s)
  useSchemeStore.setState({ scheme: s })
  if (opts.remember === false) return
  if (web) {
    try { window.localStorage.setItem(STORAGE_KEY, s) } catch { /* private mode: this visit only */ }
  } else {
    AsyncStorage.setItem(STORAGE_KEY, s).catch(() => {})
  }
}

/** The scheme saved on this device, if the person picked one. */
export async function loadSavedColorScheme(): Promise<Scheme | null> {
  let v: string | null = null
  try {
    if (web) v = typeof window === 'undefined' ? null : window.localStorage.getItem(STORAGE_KEY)
    else v = await AsyncStorage.getItem(STORAGE_KEY)
  } catch { v = null }
  return v === 'dark' || v === 'light' ? v : null
}

/**
 * The scheme in use. Every component that shows Colors, Typography, Shadow
 * or a themed() stylesheet calls this, so it draws again when the person
 * switches between light and dark.
 */
export function useTheme() {
  const scheme = useSchemeStore((st) => st.scheme)
  return { scheme, dark: scheme === 'dark' }
}

/**
 * A stylesheet that follows the scheme: `const s = themed(() => StyleSheet.create({...}))`.
 * It is built the first time it is read in each scheme, from the Colors of that
 * scheme, and `s.foo` always gives the style for the scheme in use.
 */
export function themed<T extends object>(make: () => T): T {
  const built: Partial<Record<Scheme, T>> = {}
  const sheet = (): T => (built[current] ??= make())
  return new Proxy({} as T, {
    get: (_, key) => (sheet() as any)[key],
    has: (_, key) => key in sheet(),
    ownKeys: () => Reflect.ownKeys(sheet()),
    getOwnPropertyDescriptor: (_, key) => {
      const d = Object.getOwnPropertyDescriptor(sheet(), key)
      return d && { ...d, configurable: true }
    },
  })
}
