// ─── NexoQuasar Atelier — Design System ───────────────────────────────────────
// Single source of truth for colour, type, spacing, radius, shadow and layout.
// Import from here; never hard-code values in screens.
//
// The brand sheet (Atelier palette, December 2026) has four colours and two
// faces:
//   #28201A espresso · #564439 cocoa · #CFB091 sand · #ECE4E1 linen
//   Alta (display, all capitals) over Outfit (interface and body text).
// Dark mode is the sheet's top band (sand on near-black #171717); light mode
// is its middle band (cocoa on white).
//
// Light and dark: the person picks one on their Profile (AppearanceCard).
// Colors, Typography, Shadow and Gradient always hold the values of the scheme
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
} as const

// Every text colour below reaches 4.5:1 on the surfaces it is used on.
const LIGHT = {
  // Sand — marks, icons, inactive nav. Never small text on white.
  primary:        BRAND.sand,
  primaryLight:   '#E5D3C0', // tinted sand — text and dividers on the dark stage, selected outlines
  primaryDark:    '#A3825F', // deeper sand — icons, large numerals, spinners
  primarySubtle:  '#F7F1EC', // sand wash — selected rows, info notices, icon circles
  accentInk:      '#7C5F45', // sand as text: the lightest sand that still reads (4.7:1 on linen)

  // Ink — text, links, outlines and the everyday action's fill.
  secondary:      BRAND.cocoa,
  secondarySubtle:'#F2ECE9', // skeletons, tracks
  onSecondary:    '#FFFFFF', // text and icons on a `secondary` fill (buttons, selected chips and tabs)

  // Surfaces
  bg:             '#FFFFFF', // every page
  bgCard:         '#FFFFFF', // cards, sheets, dialogs (on a hairline)
  bgSubtle:       BRAND.linen, // fields, chips, sunken areas
  bgDark:         BRAND.espresso, // the dark stage (Style tab, sign-in panel, upload card, toasts)

  // Lines
  border:         '#DDD2CC', // field and card outlines
  borderSubtle:   BRAND.linen, // dividers inside cards
  borderStrong:   BRAND.cocoa, // focused fields, selected cards

  // Text
  text:           BRAND.cocoa,
  textMuted:      '#6F5E55', // secondary text, hints
  textFaint:      '#A6978E', // placeholders and disabled only — not for text people must read
  textOnDark:     BRAND.linen, // on bgDark
  textOnDarkMuted:'rgba(236,228,225,0.72)',
  textOnPrimary:  BRAND.espresso, // on sand

  // Semantic
  success:        '#2D7A4F',
  successBg:      '#EAF5EE',
  error:          '#B93C2A',
  errorBg:        '#FDEDEC',
  onError:        '#FFFFFF',
  warning:        '#8B6914',
  warningBg:      '#FEF9E7',
  warningLine:    '#F4E7B8',
  errorLine:      '#F6D3CD',

  scrim:          'rgba(40,32,26,0.52)',
}

export type Palette = { [K in keyof typeof LIGHT]: string }

// Dark surfaces are a near-black neutral (#171717) rather than espresso, so the
// page reads as black with sand on it; cards and lines carry only a trace of
// warmth.
const DARK: Palette = {
  primary:        BRAND.sand,
  primaryLight:   '#E3CCB3',
  primaryDark:    '#B8977A',
  primarySubtle:  '#272219', // sand wash on black
  accentInk:      BRAND.sand,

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

  text:           BRAND.sand,
  textMuted:      '#AD967F',
  textFaint:      '#86735F',
  textOnDark:     BRAND.linen,
  textOnDarkMuted:'rgba(236,228,225,0.76)',
  textOnPrimary:  BRAND.espresso,

  success:        '#86CFA0',
  successBg:      '#1E3326',
  error:          '#EE806C',
  errorBg:        '#3E211B',
  onError:        BRAND.espresso,
  warning:        '#E2C26E',
  warningBg:      '#3A3019',
  warningLine:    '#5A4A22',
  errorLine:      '#5E2E25',

  scrim:          'rgba(0,0,0,0.6)',
}

export const Palettes: Record<Scheme, Palette> = { light: LIGHT, dark: DARK }

/** The colours of the scheme in use (updated in place when it changes). */
export const Colors: Palette = { ...LIGHT }

// ─── Typefaces ────────────────────────────────────────────────────────────────
// Display: Alta (Aaron Amar), a thin, high-contrast face that has capitals
// only, so display text always reads in capitals. Body and interface: Outfit
// (SIL OFL). Outfit has no ₹ sign; the device's own face draws that one glyph.
//
// Web loads the faces from public/fonts through @font-face in app/+html.tsx,
// as one family with real weights, so fontWeight picks the right file.
// iOS / Android can't map fontWeight onto a custom family, so each weight is
// its own family name (loaded by useFonts in app/_layout.tsx) — use Weight.*
// rather than a bare fontWeight.
const web = Platform.OS === 'web'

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

const displayFace = { fontFamily: FONT_DISPLAY, fontWeight: (web ? '400' : 'normal') as '400' | 'normal' }

// Type scale: 12 · 13 · 15 · 17 · 24 · 32 (about a fourth apart above body).
// Alta is only for headings, always through <Title> (lib/ui), which sets each
// word's first letter larger: h1 (32) for every page title, h2 (24) for every
// section, card and dialog heading — no other sizes, so headings read the same
// on every screen. Alta is too fine below 22px and is all capitals, so it is
// tracked open, as on the brand sheet. Text in Outfit keeps to these tokens
// too (no one-off font sizes); buttons, labels and links are in sentence case.
const typography = (c: Palette) => ({
  h1:      { ...displayFace, fontSize: 32, lineHeight: 38, letterSpacing: 1.6, color: c.text },
  h2:      { ...displayFace, fontSize: 24, lineHeight: 30, letterSpacing: 1.2, color: c.text },
  h3:      { ...Weight.semibold, fontSize: 17, lineHeight: 24, letterSpacing: -0.1, color: c.text },
  body:    { ...Weight.regular, fontSize: 15, lineHeight: 23, color: c.text },
  bodySmall: { ...Weight.regular, fontSize: 13, lineHeight: 20, color: c.text },
  caption: { ...Weight.regular, fontSize: 12, lineHeight: 17, color: c.textMuted },
  /** Card labels in the mockups' style (COLOUR ANALYSIS). Write the text in capitals. */
  label:   { ...Weight.semibold, fontSize: 11, lineHeight: 15, letterSpacing: 1.1, color: c.textMuted },
  /** Form labels and small headings: sentence case. */
  fieldLabel: { ...Weight.medium, fontSize: 13, lineHeight: 18, color: c.text },
  button:  { ...Weight.semibold, fontSize: 15, lineHeight: 20, letterSpacing: 0.1 },
  /** Figures (credits, prices, counts, sizes): Outfit with even-width digits,
   *  as on the brand sheet; display figures are too fine to read at a glance. */
  numeral: { ...Weight.regular, fontSize: 44, lineHeight: 50, letterSpacing: -0.5, fontVariant: ['tabular-nums'] as ('tabular-nums')[], color: c.text },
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
//   md   fields, small tiles, menus
//   lg   cards and list rows
//   xl   hero cards, sheets, dialogs
//   full buttons, pills, segmented controls
export const Radius = {
  sm:   8,
  md:   12,
  lg:   16,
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

// The PRIMARY action ("Try it on") is a sand gradient with espresso text.
// Only that action: everything else is a solid ink fill or an outlined pill.
const gradient = (s: Scheme) => ({
  primary: (s === 'dark' ? ['#E0C6A9', '#C2A07E'] : ['#DCC2A5', '#B8946F']) as readonly [string, string],
  primaryStart: { x: 0, y: 0 },
  primaryEnd:   { x: 1, y: 0 },
  // NexoQuasar's Q (violet → blue → mint), for the shopper's "Try it on" only.
  // The middle is a touch deeper than the logo's so white text reads on it.
  quasar: ['#8510DE', '#4C72B6', '#1DBE8C'] as readonly [string, string, string],
})

export const Gradient = gradient('light')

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
    /** The "Try it on" button's sand glow. */
    glow:  { boxShadow: `0px 8px 18px rgba(184, 148, 111, ${s === 'dark' ? 0.28 : 0.35})` },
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
  assignDeep(Gradient, gradient(s))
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
 * The scheme in use. Every component that shows Colors, Typography, Shadow,
 * Gradient or a themed() stylesheet calls this, so it draws again when the
 * person switches between light and dark.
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
