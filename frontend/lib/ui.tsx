// ─── Shared UI kit — the docs/design/*.svg design language ────────────────────
// One set of pieces so every screen (shopper app, store app, owner portal)
// reads as one product: the titles, buttons, fields,
// notices, segmented controls, chips, checkboxes, cards, skeletons, empty
// states, the page frame, the tab bars, toasts and dialogs.
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState, type Ref, type RefObject } from 'react'
import {
  Text, View, TextInput, TouchableOpacity, Pressable, ActivityIndicator, StyleSheet, ScrollView, Modal,
  Animated, Platform, AccessibilityInfo, useWindowDimensions,
  type StyleProp, type ViewStyle, type TextStyle, type TextInputProps, type ScrollViewProps,
} from 'react-native'
import { MaterialCommunityIcons } from '@expo/vector-icons'
import { LinearGradient } from 'expo-linear-gradient'
import Svg, { Path } from 'react-native-svg'
import { create } from 'zustand'
import { router, usePathname, useFocusEffect } from 'expo-router'
import { Colors, Typography, Space, Radius, Gradient, Shadow, Layout, Weight, themed, useTheme, currentScheme } from './theme'

const web = Platform.OS === 'web'
/** Removes the browser's own focus outline on inputs that draw their own focus state. */
const noOutline = web ? ({ outlineStyle: 'none' } as object) : null

/**
 * Spread onto a <Text> set in Alta (the logo). On the web it tags the text so
 * app/+html.tsx can firm up Alta's hairlines, which thin out below ~28px.
 */
export function displayProps(fontSize: number): object {
  if (!web) return {}
  return { dataSet: { display: fontSize < 24 ? 'sm' : fontSize < 36 ? 'md' : 'lg' } }
}

/**
 * How something clickable answers the mouse on the web (the rules are in
 * app/+html.tsx; phones and tablets have no hover). Spread onto a
 * TouchableOpacity or Pressable: {...hoverProps('card')}.
 *   fill   purple button → deeper purple     tint   light purple button → a shade deeper
 *   danger red-tint button → a shade deeper  dangerfill  solid red (in a confirmation) → deeper red
 *   qglow  "Try it on" and size buttons → brighter glow
 *   sand   sand button → lighter sand        danger / caution / light  their own fill, deepened
 *   line   outlined → tinted inside          ghost / row  a quiet tint behind
 *   chip   pill toggle → tint and ink edge   tab   segment → tint (unless chosen)
 *   card   lifts, sand edge and shadow       raise  photo tile lifts with a shadow
 *   icon   small icon button grows a touch   link  underline   field  ink edge
 *   check  checkbox edge turns ink
 *   own    draws its own hover (a Pressable's `hovered` style): no extra effect
 *   logo   the top-left logo (HomeLink): fades a little
 * Anything clickable left untagged still brightens (dark) or darkens (light) a little.
 *
 * `tip` adds a small label that appears while the mouse rests on it (an icon-only
 * button's name, the credits behind "12 try-ons left"), below it or, near the
 * bottom of the window, above it. Phones and tablets never show it.
 */
export type HoverKind = 'fill' | 'tint' | 'qglow' | 'linkline' | 'danger' | 'dangerfill' | 'caution' | 'light' | 'line' | 'ghost' | 'row' | 'chip' | 'tab' | 'underline' | 'card' | 'raise' | 'icon' | 'link' | 'field' | 'check' | 'own' | 'logo'
export function hoverProps(kind: HoverKind, tip?: string, at: 'below' | 'above' | 'right' = 'below'): object {
  if (!web) return {}
  // data-tipat (one word: no camelCase-to-dash guesswork in the CSS selector).
  return { dataSet: tip ? { hover: kind, tip, tipat: at } : { hover: kind } }
}

/**
 * A paragraph's last two words joined by a no-break space, so a line never ends
 * with one word alone on it (on the web, in the apps, at any width).
 */
export function noWidow(text: string): string {
  return text.replace(/\s+(\S+)\s*$/, '\u00A0$1')
}

// ─── Leaving with unsaved changes ─────────────────────────────────────────────
// A page with a form that isn't saved yet calls useUnsavedChanges(dirty). While
// it is dirty, the tab bars, the top-left logo and the page's own back links
// (through confirmLeave) ask before leaving, and on the web the browser asks
// before a reload or closing the tab.
type LeaveGuard = { title: string; body: string; confirmLabel: string }
const useLeaveGuard = create<{ guard: LeaveGuard | null }>()(() => ({ guard: null }))

export function useUnsavedChanges(dirty: boolean, opts: Partial<LeaveGuard> = {}) {
  const title = opts.title ?? 'Leave without saving?'
  const body = opts.body ?? 'What you entered on this page hasn’t been saved. If you leave now, it’s lost.'
  const confirmLabel = opts.confirmLabel ?? 'Leave without saving'
  useFocusEffect(useCallback(() => {
    if (!dirty) return
    const guard = { title, body, confirmLabel }
    useLeaveGuard.setState({ guard })
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    if (web && typeof window !== 'undefined') window.addEventListener('beforeunload', onUnload)
    return () => {
      if (useLeaveGuard.getState().guard === guard) useLeaveGuard.setState({ guard: null })
      if (web && typeof window !== 'undefined') window.removeEventListener('beforeunload', onUnload)
    }
  }, [dirty, title, body, confirmLabel]))
}

/** true when nothing unsaved is open, or the person chose to leave it. */
export async function confirmLeave(): Promise<boolean> {
  const guard = useLeaveGuard.getState().guard
  if (!guard) return true
  const ok = await confirmDialog({ ...guard, cancelLabel: 'Stay on this page', danger: true })
  if (ok) useLeaveGuard.setState({ guard: null })
  return ok
}

// ─── Motion ──────────────────────────────────────────────────────────────────
/** True when the person asked their device for less motion. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    let live = true
    AccessibilityInfo.isReduceMotionEnabled().then((v) => { if (live) setReduced(v) }).catch(() => {})
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced)
    return () => { live = false; sub?.remove?.() }
  }, [])
  return reduced
}

// ─── Icons ───────────────────────────────────────────────────────────────────
// Thin-line MaterialCommunityIcons matching the reference. Reference semantic
// names here — never the raw glyph — so the icon set stays swappable in one place.
const ICON = {
  tryOn:    'tshirt-crew-outline', // drawn by TryOnGlyph (a T-shirt in corner brackets); the font's glyph is the fallback name
  style:    'hanger',
  premium:  'diamond-stone',
  profile:  'account-outline',
  history:  'history',
  trash:    'trash-can-outline',
  upload:   'tray-arrow-up',
  imageUpload: 'image-plus-outline',

  size:     'arrow-expand',        // resize arrows — "Find my size"
  reveal:   'auto-fix',
  download: 'download',
  crown:    'crown',
  check:    'check',
  close:    'close',
  help:     'help',
  edit:     'pencil-outline',
  logout:   'logout',
  back:     'arrow-left',
  arrowRight: 'arrow-right',
  refresh:  'refresh',
  camera:   'tray-arrow-up',
  star:     'star-four-points',
  plus:     'plus',

  // B2B store app
  company:     'storefront-outline',
  newCustomer: 'account-plus-outline',
  gallery:     'image-multiple-outline',
  photo:       'image-outline',
  shirt:       'tshirt-crew-outline',
  takePhoto:   'camera-outline',
  cameraFlip:  'camera-flip-outline',
  search:      'magnify',
  share:       'share-variant-outline',
  clock:       'clock-outline',
  chevron:     'chevron-right',
  link:        'link-variant',

  // Owner portal
  home:        'home-variant-outline',
  storePlus:   'store-plus-outline',
  bell:        'bell-outline',
  eye:         'eye-outline',
  eyeOff:      'eye-off-outline',
  copy:        'content-copy',
  dots:        'dots-horizontal',
  chevronDown: 'chevron-down',
  chevronLeft: 'chevron-left',
  chevronRight: 'chevron-right',
  arrowUp:     'arrow-up',
  arrowDown:   'arrow-down',
  devices:     'tablet-cellphone',
  tablet:      'tablet',
  credits:     'star-four-points-outline',
  coins:       'database-outline',
  payment:     'credit-card-outline',
  gift:        'gift-outline',
  offer:       'tag-outline',
  shield:      'shield-check-outline',
  alert:       'alert-circle-outline',
  mail:        'email-outline',
  activity:    'storefront-outline',
  filter:      'filter-variant',
  info:        'information-outline',
  success:     'check-circle-outline',
  lock:        'lock-outline',
  google:      'google',
  apple:       'apple',

  // Appearance
  sun:         'white-balance-sunny',
  moon:        'weather-night',

  // Help, connection, the customer-facing result
  helpCircle:  'help-circle-outline',
  offline:     'wifi-off',
  cameraOff:   'camera-off-outline',
  fullscreen:  'fullscreen',
  swap:        'swap-horizontal',
  whatsapp:    'whatsapp',
  flag:        'flag-outline',
  ticket:      'ticket-confirmation-outline',
} as const

export type IconName = keyof typeof ICON

export function Icon({
  name, size = 22, color = Colors.text, style,
}: { name: IconName; size?: number; color?: string; style?: StyleProp<TextStyle> }) {
  useTheme()
  if (name === 'tryOn') return <TryOnGlyph size={size} color={color} style={style} />
  if (name === 'google') return <GoogleGlyph size={size} style={style} />
  return <MaterialCommunityIcons name={ICON[name] as any} size={size} color={color} style={style} />
}

/**
 * The try-on mark: a T-shirt in a camera's corner brackets (the Try On tab,
 * "Try it on"). Drawn here: the icon font has no such glyph.
 */
function TryOnGlyph({ size, color, style }: { size: number; color: string; style?: StyleProp<TextStyle> }) {
  const line = { stroke: color, strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, fill: 'none' }
  return (
    <View style={[{ width: size, height: size }, style as StyleProp<ViewStyle>]} accessibilityElementsHidden importantForAccessibility="no">
      <Svg width={size} height={size} viewBox="0 0 24 24">
        {/* The corner brackets. */}
        <Path d="M2.75 7V2.75H7M17 2.75h4.25V7M2.75 17v4.25H7M21.25 17v4.25H17" {...line} />
        {/* The T-shirt: shoulders, short sleeves, a round neck. */}
        <Path d="M9.6 5.4 6.2 7.1 5 10.3l2.6.9v6.4h8.8v-6.4l2.6-.9-1.2-3.2-3.4-1.7c-.3 1.3-1.3 2.1-2.4 2.1S9.9 6.7 9.6 5.4Z" {...line} />
      </Svg>
    </View>
  )
}

/** Google's G in its own colours, as Google asks for on a sign-in button. */
function GoogleGlyph({ size, style }: { size: number; style?: StyleProp<TextStyle> }) {
  return (
    <View style={[{ width: size, height: size }, style as StyleProp<ViewStyle>]} accessibilityElementsHidden importantForAccessibility="no">
      <Svg width={size} height={size} viewBox="0 0 48 48">
        <Path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
        <Path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
        <Path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
        <Path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
      </Svg>
    </View>
  )
}

/**
 * The logo at the top left of each app, made a link to that app's home page.
 * Already on the home page, a click does nothing (no reload, nothing pushed).
 *   home: the home page's path as usePathname() gives it ('/', '/store', '/owner/home')
 *   to:   where to go (defaults to `home`)
 */
export function HomeLink({ home, to, children, label = 'Home' }: {
  home: string; to?: string; children: ReactNode; label?: string
}) {
  const pathname = usePathname()
  const here = pathname === home
  return (
    <Pressable
      onPress={async () => { if (!here && await confirmLeave()) router.navigate((to ?? home) as never) }}
      accessibilityRole="link" accessibilityLabel={label}
      {...hoverProps('logo')}
      style={({ pressed }) => [{ flexShrink: 1, minWidth: 0, alignSelf: 'center' }, pressed && { opacity: 0.7 }]}
    >
      {children}
    </Pressable>
  )
}

// ─── Title ───────────────────────────────────────────────────────────────────
/** A page title (h1) or a card / dialog heading (h2): Outfit semibold, in sentence case. */
export function Title({ children, size = 'h1', tone = 'dark', align, style, numberOfLines }: {
  children: string; size?: 'h1' | 'h2'; tone?: 'dark' | 'light'
  align?: 'left' | 'center'; style?: StyleProp<TextStyle>; numberOfLines?: number
}) {
  useTheme()
  return (
    <Text
      style={[Typography[size], { color: tone === 'light' ? Colors.textOnDark : Colors.text, textAlign: align }, style]}
      accessibilityRole="header" numberOfLines={numberOfLines}
    >
      {/* The last two words stay together, so a title that wraps never leaves one word alone. */}
      {noWidow(children)}
    </Text>
  )
}

/** Someone without a photo: their initials. */
export function Initials({ name, size = 30, tone = 'dark' }: { name: string; size?: number; tone?: 'dark' | 'light' }) {
  useTheme()
  const letters = name.trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()
  return (
    <Text accessibilityElementsHidden importantForAccessibility="no"
      style={{ ...Weight.semibold, fontSize: size, lineHeight: size * 1.2, letterSpacing: 0.5, color: tone === 'light' ? Colors.textOnDark : Colors.accentInk }}>
      {letters}
    </Text>
  )
}

// ─── Buttons ─────────────────────────────────────────────────────────────────
// Pills. primary = purple, the main thing to do; tint = light purple, a step
// down from it (Upgrade); outline = brown border; quiet = a hairline border
// (Edit, Mark all as read); ghost = text only; light = white on cocoa. quasar =
// NexoQuasar's gradient, for "Try it on"; brand = the same in the logo's own
// colours, for "Reveal / Refresh my style". By consequence:
//   danger   red words on a red tint: can't be undone, or ends something
//            (delete, deactivate, cancel a plan); dangerSolid in its confirmation
//   caution  yellowish orange: interrupts something, and can be undone (pause)
export type ButtonVariant = 'primary' | 'tint' | 'outline' | 'quiet' | 'ghost' | 'danger' | 'dangerSolid' | 'caution' | 'light' | 'quasar' | 'brand'
export type ButtonSize = 'sm' | 'md' | 'lg'

/** How thick the gradient border of a `ring` button is. */
const RING = 2.5
const BTN_H: Record<ButtonSize, number> = { sm: 40, md: 48, lg: 56 }
const BTN_FONT: Record<ButtonSize, number> = { sm: 14, md: 15, lg: 16 }
const BTN_HOVER: Record<ButtonVariant, HoverKind> = {
  primary: 'fill', tint: 'tint', outline: 'line', quiet: 'line', ghost: 'ghost', danger: 'danger', dangerSolid: 'dangerfill', caution: 'caution', light: 'light', quasar: 'qglow', brand: 'qglow',
}

export function PillButton({
  label, onPress: press, variant = 'primary', size = 'lg', icon, trailingIcon, loading = false, disabled: off = false, disabledReason, ring = false, style, accessibilityLabel,
}: {
  label: string
  onPress: () => void
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: IconName
  /** After the label (the arrow on "Sign in"). */
  trailingIcon?: IconName
  loading?: boolean
  disabled?: boolean
  /** Why it is disabled: the button still looks off, but a tap says this instead of doing nothing. */
  disabledReason?: string | null
  /** A border in NexoQuasar's gradient (the size buttons), around a cocoa fill or, on `outline`, the page's own colour. */
  ring?: boolean
  style?: StyleProp<ViewStyle>
  accessibilityLabel?: string
}) {
  useTheme()
  // Explained: it stays pressable, to show the reason.
  const explain = off && !loading && !!disabledReason
  const disabled = off && !explain
  const onPress = explain ? () => toast(disabledReason!, { tone: 'info' }) : press
  const isDisabled = disabled || loading
  // Looks disabled (and says so to screen readers) whether or not a tap explains why.
  const looksOff = isDisabled || explain
  // The main button switched off turns mist, rather than a washed-out purple.
  const muted = variant === 'primary' && !ring && off && !loading
  const FG: Record<ButtonVariant, string> = {
    primary: ring ? Colors.onSecondary : Colors.onAccent, tint: Colors.accentText, outline: Colors.text, quiet: Colors.text, ghost: Colors.text,
    danger: Colors.error, dangerSolid: Colors.onError, caution: Colors.onCaution, light: Colors.onLight, quasar: '#FFFFFF', brand: '#FFFFFF',
  }
  const fg = muted ? Colors.textFaint : FG[variant]
  const height = BTN_H[size]

  const inner: ReactNode = loading
    ? <ActivityIndicator color={fg} />
    : (
      <View style={b.row}>
        {icon && <Icon name={icon} size={size === 'sm' ? 16 : 20} color={fg} />}
        <Text style={[Typography.button, { fontSize: BTN_FONT[size], color: fg }]} numberOfLines={1}>{label}</Text>
        {trailingIcon && <Icon name={trailingIcon} size={size === 'sm' ? 16 : 20} color={fg} />}
      </View>
    )

  const frame = [b.pill, { minHeight: height, paddingHorizontal: size === 'sm' ? Space.base : Space.lg }]
  const a11y = {
    accessibilityRole: 'button' as const,
    accessibilityLabel: accessibilityLabel ?? label,
    accessibilityState: { disabled: looksOff, busy: loading },
    ...(explain ? { accessibilityHint: disabledReason! } : null),
  }

  if (ring) {
    return (
      <TouchableOpacity onPress={onPress} disabled={isDisabled} activeOpacity={0.88} {...a11y} {...hoverProps('qglow')}
        style={[b.pill, looksOff && b.disabled, style]}>
        {/* The gradient shows only as the edge around the button's own fill. */}
        <LinearGradient colors={Gradient.quasar} start={Gradient.start} end={Gradient.end} style={[b.pill, { padding: RING }]}>
          <View style={[frame, b.center, { minHeight: height - RING * 2, backgroundColor: variant === 'outline' ? Colors.bgCard : Colors.secondary }]}>
            {inner}
          </View>
        </LinearGradient>
      </TouchableOpacity>
    )
  }

  if (variant === 'quasar' || variant === 'brand') {
    const brand = variant === 'brand'
    return (
      <TouchableOpacity onPress={onPress} disabled={isDisabled} activeOpacity={0.88} {...a11y} {...hoverProps('qglow')}
        style={[b.pill, b.qglow, looksOff && b.disabled, style]}>
        <LinearGradient colors={brand ? Gradient.brand : Gradient.quasar} locations={brand ? Gradient.brandStops : undefined}
          start={Gradient.start} end={Gradient.end} style={[frame, b.center]}>
          {inner}
        </LinearGradient>
      </TouchableOpacity>
    )
  }

  return (
    <TouchableOpacity onPress={onPress} disabled={isDisabled} activeOpacity={0.82} {...a11y} {...hoverProps(BTN_HOVER[variant])}
      style={[frame, b.center, b[variant], muted ? b.muted : looksOff && b.disabled, style]}>
      {inner}
    </TouchableOpacity>
  )
}

const b = themed(() => StyleSheet.create({
  pill:   { borderRadius: Radius.full, overflow: 'hidden' },
  center: { alignItems: 'center', justifyContent: 'center' },
  row:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Space.sm },
  primary:   { backgroundColor: Colors.accent },
  muted:     { backgroundColor: Colors.bgSubtle },
  tint:      { backgroundColor: Colors.accentTint },
  outline:   { backgroundColor: Colors.bg, borderWidth: 1.2, borderColor: Colors.fieldEdge },
  quiet:     { backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border },
  ghost:     { backgroundColor: 'transparent' },
  danger:    { backgroundColor: Colors.errorBg },
  dangerSolid: { backgroundColor: Colors.error },
  caution:   { backgroundColor: Colors.caution },
  light:     { backgroundColor: '#FFFFFF' },
  disabled:  { opacity: 0.45 },
  qglow: { boxShadow: '0px 8px 20px rgba(110, 50, 210, 0.30)' },
}))

/**
 * The hover underline of a link that has an icon beside its words: one
 * unbroken line under both, drawn by the link (hoverProps('linkline')) rather
 * than by each piece of text, which would underline the icon apart and at
 * another height. `bottom` is how far above the link's bottom edge it runs
 * (the link's own bottom padding, less 2, puts it just under the words).
 */
export function HoverLine({ color, bottom = 0 }: { color: string; bottom?: number }) {
  if (!web) return null
  return (
    <View
      pointerEvents="none" {...({ dataSet: { underline: 'on' } } as object)}
      style={{ position: 'absolute', left: 0, right: 0, bottom, height: 1.5, borderRadius: 1, backgroundColor: color, opacity: 0 }}
    />
  )
}

/** A quiet text action ("Edit", "See all", "Resend code"). */
export function TextLink({ label, onPress, tone = 'ink', icon, style }: {
  label: string; onPress: () => void; tone?: 'ink' | 'accent' | 'muted' | 'danger' | 'light'; icon?: IconName; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const color = tone === 'accent' ? Colors.accentText : tone === 'muted' ? Colors.textMuted : tone === 'danger' ? Colors.error : tone === 'light' ? Colors.textOnDark : Colors.secondary
  return (
    <TouchableOpacity onPress={onPress} accessibilityRole="link" hitSlop={8} {...hoverProps('linkline')} style={[{ flexDirection: 'row', alignItems: 'center', paddingVertical: Space.xs }, style]}>
      {/* Only as wide as the icon and words, so the line is too. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: Space.xs }}>
        {icon && <Icon name={icon} size={16} color={color} />}
        <Text style={[Typography.bodySmall, Weight.semibold, { color }]}>{label}</Text>
        <HoverLine color={color} bottom={-2} />
      </View>
    </TouchableOpacity>
  )
}

// ─── Fields ──────────────────────────────────────────────────────────────────

/** Select characters [start, end) of a text input, on the web and on iPad / phones. */
export function selectInput(input: TextInput | null, start: number, end: number) {
  if (!input) return
  try {
    if (web) {
      const el = input as unknown as HTMLInputElement
      if (start === 0 && end >= el.value.length) el.select()
      else el.setSelectionRange(start, end)
    } else {
      input.setSelection(start, end)
    }
  } catch {
    // An email input on the web can't take a caret range; nothing to do.
  }
}

/**
 * Move focus into a field holding `length` characters, with the caret at the
 * end ('end') or everything selected ('all', so typing replaces it).
 */
export function focusInput(input: TextInput | null, length: number, how: 'end' | 'all' = 'end') {
  if (!input) return
  input.focus()
  // After the focus settles: browsers and Android place the caret themselves first.
  setTimeout(() => selectInput(input, how === 'all' ? 0 : length, length), 0)
}

/**
 * True when a whole emailed code arrived in one go (pasted, or filled in by the
 * keyboard's one-time-code autofill), so focus can move on to the next field.
 * Typed codes don't count: their length isn't fixed for shopper / store codes.
 */
export const wholeCodeArrived = (before: string, after: string) => after.length >= 6 && after.length - before.length >= 6

/**
 * Double-click (web) or double-tap (iPad / phone) selects the whole field, so a
 * whole email, username or password can be replaced, not just one word of it.
 * Spread the result onto the TextInput: `{ ref, onPressIn }`. `forward` also
 * receives the TextInput (e.g. Field's inputRef).
 */
export function useSelectAllOnDoubleTap(value: string | undefined, enabled = true, forward?: Ref<TextInput>) {
  const node = useRef<TextInput | null>(null)
  const valueRef = useRef(value ?? '')
  valueRef.current = value ?? ''
  const detach = useRef<(() => void) | null>(null)
  const ref = useCallback((n: TextInput | null) => {
    detach.current?.()
    detach.current = null
    node.current = n
    if (typeof forward === 'function') forward(n)
    else if (forward) (forward as RefObject<TextInput | null>).current = n
    // Web: the browser selects one word on a double-click; select the field instead.
    const el = n as unknown as HTMLInputElement | null
    if (web && enabled && el?.addEventListener) {
      const all = () => el.select()
      el.addEventListener('dblclick', all)
      detach.current = () => el.removeEventListener('dblclick', all)
    }
  }, [enabled, forward])
  const lastTap = useRef(0)
  const onPressIn = useCallback(() => {
    if (web || !enabled) return
    const now = Date.now()
    if (now - lastTap.current > 350) { lastTap.current = now; return }
    lastTap.current = 0
    // After the system's own double-tap (which selects one word).
    setTimeout(() => selectInput(node.current, 0, valueRef.current.length), 120)
  }, [enabled])
  return { ref, onPressIn }
}

// Label above, a white rounded field on a brown outline (cocoa while focused),
// the error or hint below. A box for several lines keeps rounded corners
// instead of round ends.
export function Field({
  label, error, hint, right, left, optional, containerStyle, inputStyle, tone = 'light', inputRef, ...input
}: TextInputProps & {
  label?: string; error?: string | null; hint?: string; right?: ReactNode; left?: ReactNode; optional?: boolean
  containerStyle?: StyleProp<ViewStyle>; inputStyle?: StyleProp<TextStyle>; tone?: 'light' | 'card'
  /** The TextInput itself, e.g. to move focus into this field (focusInput). */
  inputRef?: Ref<TextInput>
}) {
  const { dark } = useTheme()
  const [focused, setFocused] = useState(false)
  const disabled = input.editable === false
  const doubleTap = useSelectAllOnDoubleTap(input.value, !input.multiline, inputRef)
  const edge = error ? Colors.error : focused ? Colors.borderStrong : Colors.fieldEdge
  return (
    <View style={[f.field, containerStyle]}>
      {!!label && (
        <Text style={f.label}>
          {label}{optional ? <Text style={f.optional}>  Optional</Text> : null}
        </Text>
      )}
      <View style={[
        f.wrap, tone === 'card' && f.wrapCard, input.multiline && f.box, disabled && f.wrapDisabled,
      ]}>
        {left}
        <TextInput
          ref={doubleTap.ref}
          placeholderTextColor={Colors.textFaint}
          keyboardAppearance={dark ? 'dark' : 'light'}
          selectionColor={Colors.primaryDark}
          {...input}
          onPressIn={(e) => { doubleTap.onPressIn(); input.onPressIn?.(e) }}
          onFocus={(e) => { setFocused(true); input.onFocus?.(e) }}
          onBlur={(e) => { setFocused(false); input.onBlur?.(e) }}
          style={[f.input, input.multiline && f.multi, noOutline, inputStyle, input.style]}
          accessibilityLabel={input.accessibilityLabel ?? label}
        />
        {right}
        {/* The outline is its own view, made again (key) when its colour changes: Android
            recolours a rounded border in place without its corners, so a field being typed
            in lost them. The input itself is never remade, which would close the keyboard. */}
        <View key={edge} collapsable={false} style={[f.edge, input.multiline && f.box, { borderColor: edge }]} />
      </View>
      {!!error && (
        <View style={f.msgRow} accessibilityLiveRegion="polite">
          <Icon name="alert" size={14} color={Colors.error} />
          <Text style={f.error}>{error}</Text>
        </View>
      )}
      {!error && !!hint && <Text style={f.hint}>{hint}</Text>}
    </View>
  )
}

export function PasswordField(props: TextInputProps & {
  label: string; error?: string | null; hint?: string; containerStyle?: StyleProp<ViewStyle>; inputRef?: Ref<TextInput>
}) {
  useTheme()
  const [shown, setShown] = useState(false)
  return (
    <Field
      {...props}
      secureTextEntry={!shown}
      autoCapitalize="none"
      autoCorrect={false}
      right={(
        <TouchableOpacity
          onPress={() => setShown((v) => !v)} style={f.eye} {...hoverProps('icon')}
          accessibilityRole="button" accessibilityLabel={shown ? 'Hide password' : 'Show password'}
        >
          <Icon name={shown ? 'eyeOff' : 'eye'} size={20} color={Colors.textMuted} />
        </TouchableOpacity>
      )}
    />
  )
}

const f = themed(() => StyleSheet.create({
  field: { marginTop: Space.base, gap: 6 },
  label: { ...Typography.fieldLabel, ...Weight.semibold },
  optional: { ...Typography.caption, color: Colors.textMuted },
  wrap: {
    flexDirection: 'row', alignItems: 'center', minHeight: 50,
    // The page's own colour (white; near-black in dark) on an outline.
    // The outline (edge) is drawn over the padding.
    backgroundColor: Colors.bg, borderRadius: Radius.full, padding: 1.5,
  },
  edge: { ...StyleSheet.absoluteFill, borderRadius: Radius.full, borderWidth: 1.2, pointerEvents: 'none' },
  wrapCard: { backgroundColor: Colors.bgCard },
  box: { borderRadius: Radius.lg },
  wrapDisabled: { opacity: 0.65 },
  // minWidth 0: a web <input> otherwise won't shrink and pushes past its row.
  input: { flex: 1, minWidth: 0, paddingHorizontal: 20, paddingVertical: 13, ...Typography.body, color: Colors.text },
  multi: { minHeight: 104, textAlignVertical: 'top' },
  eye: { paddingLeft: Space.sm, paddingRight: 18, alignSelf: 'stretch', justifyContent: 'center' },
  msgRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  error: { ...Typography.caption, color: Colors.error, flex: 1 },
  hint: { ...Typography.caption, color: Colors.textMuted },
}))

/** A search field with the magnifier and a clear button. */
export function SearchField({ value, onChangeText, placeholder, tone = 'card', style, ...rest }: TextInputProps & {
  value: string; onChangeText: (v: string) => void; tone?: 'light' | 'card'; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  return (
    <Field
      {...rest}
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      tone={tone}
      containerStyle={[{ marginTop: 0 }, style]}
      inputStyle={{ paddingHorizontal: Space.sm }}
      autoCorrect={false}
      accessibilityLabel={rest.accessibilityLabel ?? placeholder}
      left={<View style={{ paddingLeft: 20 }}><Icon name="search" size={18} color={Colors.textMuted} /></View>}
      right={value ? (
        <TouchableOpacity onPress={() => onChangeText('')} accessibilityLabel="Clear search" hitSlop={8} {...hoverProps('icon')} style={{ paddingHorizontal: Space.md }}>
          <Icon name="close" size={16} color={Colors.textMuted} />
        </TouchableOpacity>
      ) : null}
    />
  )
}

// ─── Notices ─────────────────────────────────────────────────────────────────
// Inline messages: what happened and what to do. One component for errors,
// warnings, information and confirmations.
export type NoticeTone = 'error' | 'warning' | 'info' | 'success'

// Getters, so each read takes the colours of the light / dark scheme in use.
export const NOTICE_TONES: Record<NoticeTone, { fg: string; bg: string; icon: IconName }> = {
  get error()   { return { fg: Colors.error,     bg: Colors.errorBg,       icon: 'alert' as IconName } },
  get warning() { return { fg: Colors.warning,   bg: Colors.warningBg,     icon: 'alert' as IconName } },
  get info()    { return { fg: Colors.accentText, bg: Colors.accentTint, icon: 'info' as IconName } },
  get success() { return { fg: Colors.success,   bg: Colors.successBg,     icon: 'success' as IconName } },
}

export function Notice({ tone = 'error', title, text, actionLabel, onAction, onClose, style }: {
  tone?: NoticeTone; title?: string; text: string; actionLabel?: string; onAction?: () => void
  onClose?: () => void; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const c = NOTICE_TONES[tone]
  return (
    <View style={[n.box, { backgroundColor: c.bg }, style]} accessibilityRole={tone === 'error' ? 'alert' : undefined} accessibilityLiveRegion="polite">
      <Icon name={c.icon} size={18} color={c.fg} style={{ marginTop: 1 }} />
      <View style={{ flex: 1, gap: 2 }}>
        {!!title && <Text style={[n.title, { color: c.fg }]}>{noWidow(title)}</Text>}
        <Text style={[n.text, { color: tone === 'info' ? Colors.text : c.fg }]}>{noWidow(text)}</Text>
        {actionLabel && onAction && (
          <TouchableOpacity onPress={onAction} accessibilityRole="button" {...hoverProps('link')} style={{ alignSelf: 'flex-start', marginTop: Space.xs }}>
            <Text style={[n.action, { color: c.fg }]}>{actionLabel}</Text>
          </TouchableOpacity>
        )}
      </View>
      {onClose && (
        <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Dismiss" {...hoverProps('icon')}>
          <Icon name="close" size={18} color={c.fg} />
        </TouchableOpacity>
      )}
    </View>
  )
}

const n = themed(() => StyleSheet.create({
  box:    { flexDirection: 'row', alignItems: 'flex-start', gap: Space.sm, paddingVertical: Space.md, paddingHorizontal: Space.base, borderRadius: Radius.md },
  title:  { ...Typography.bodySmall, ...Weight.semibold },
  text:   { ...Typography.bodySmall },
  action: { ...Typography.bodySmall, ...Weight.semibold, textDecorationLine: 'underline' },
}))

// ─── Segmented control ───────────────────────────────────────────────────────
// Two to four exclusive options in one mist pill; the chosen one is cocoa.
export function Segmented<T extends string>({ options, value, onChange, size = 'md', disabled, style, accessibilityLabel }: {
  options: readonly { value: T; label: string; hint?: string }[]
  value: T; onChange: (v: T) => void; size?: 'sm' | 'md' | 'lg'; disabled?: boolean
  style?: StyleProp<ViewStyle>; accessibilityLabel?: string
}) {
  useTheme()
  const h = size === 'lg' ? 56 : size === 'md' ? 44 : 36
  return (
    <View style={[sg.row, style]} accessibilityRole="tablist" accessibilityLabel={accessibilityLabel}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <TouchableOpacity
            key={o.value}
            style={[sg.btn, { minHeight: h - 8 }, on && sg.btnOn]}
            {...hoverProps('tab')}
            onPress={() => onChange(o.value)}
            disabled={disabled}
            activeOpacity={0.85}
            accessibilityRole="tab"
            accessibilityState={{ selected: on, disabled }}
            accessibilityLabel={o.hint ? `${o.label}, ${o.hint}` : o.label}
          >
            <Text style={[sg.label, size === 'sm' && { fontSize: 13 }, on && sg.labelOn]} numberOfLines={1}>{o.label}</Text>
            {!!o.hint && <Text style={[sg.hint, on && sg.hintOn]} numberOfLines={1}>{o.hint}</Text>}
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

const sg = themed(() => StyleSheet.create({
  row: { flexDirection: 'row', padding: 4, gap: 4, backgroundColor: Colors.bgSubtle, borderRadius: Radius.full },
  btn: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Space.md, paddingVertical: 6, borderRadius: Radius.full },
  btnOn: { backgroundColor: Colors.secondary, ...Shadow.lift },
  label: { ...Typography.bodySmall, ...Weight.semibold, fontSize: 14, color: Colors.text },
  labelOn: { color: Colors.onSecondary },
  hint: { ...Typography.caption, lineHeight: 14, color: Colors.textMuted },
  hintOn: { color: Colors.onSecondary, opacity: 0.78 },
}))

// ─── Underline tabs ──────────────────────────────────────────────────────────
// A second, lighter choice under a Segmented one: labels on a hairline, the
// chosen one in ink with a bar under it that slides across when it changes.
export function UnderlineTabs<T extends string>({ options, value, onChange, disabled, style, accessibilityLabel }: {
  options: readonly { value: T; label: string; hint?: string }[]
  value: T; onChange: (v: T) => void; disabled?: boolean
  style?: StyleProp<ViewStyle>; accessibilityLabel?: string
}) {
  useTheme()
  const reduced = useReducedMotion()
  const [width, setWidth] = useState(0)
  const index = Math.max(0, options.findIndex((o) => o.value === value))
  const at = useRef(new Animated.Value(index)).current
  useEffect(() => {
    if (reduced) { at.setValue(index); return }
    Animated.spring(at, { toValue: index, useNativeDriver: !web, speed: 18, bounciness: 2 }).start()
  }, [index, reduced, at])
  const tabW = width / Math.max(1, options.length)
  return (
    <View
      style={[ut.row, style]} accessibilityRole="tablist" accessibilityLabel={accessibilityLabel}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <TouchableOpacity
            key={o.value}
            style={ut.tab}
            {...hoverProps('underline')}
            onPress={() => onChange(o.value)}
            disabled={disabled}
            activeOpacity={0.7}
            accessibilityRole="tab"
            accessibilityState={{ selected: on, disabled }}
            accessibilityLabel={o.hint ? `${o.label}, ${o.hint}` : o.label}
          >
            <Text style={[ut.label, on && ut.labelOn]} numberOfLines={1}>{o.label}</Text>
            {!!o.hint && <Text style={ut.hint} numberOfLines={1}>{o.hint}</Text>}
          </TouchableOpacity>
        )
      })}
      {width > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[ut.bar, { width: tabW, transform: [{ translateX: Animated.multiply(at, tabW) }] }]}
        />
      )}
    </View>
  )
}

const ut = themed(() => StyleSheet.create({
  row:     { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: Colors.border },
  tab:     { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', paddingTop: Space.sm, paddingBottom: Space.sm + 2, paddingHorizontal: Space.md },
  label:   { ...Typography.bodySmall, ...Weight.semibold, fontSize: 14, color: Colors.textMuted },
  labelOn: { color: Colors.text },
  hint:    { ...Typography.caption, lineHeight: 14, color: Colors.textMuted },
  bar:     { position: 'absolute', left: 0, bottom: -1, height: 2.5, borderRadius: 2, backgroundColor: Colors.secondary },
}))

// ─── Chips ───────────────────────────────────────────────────────────────────
export function Chip({ label, selected, onPress, icon, count, segment }: {
  label: string; selected?: boolean; onPress: () => void; icon?: IconName; count?: number
  /** Inside a mist track (FilterChips track): no outline of its own. */
  segment?: boolean
}) {
  useTheme()
  return (
    <TouchableOpacity
      onPress={onPress} style={[c.chip, segment && c.segment, selected && c.chipOn]} activeOpacity={0.85} {...hoverProps(segment ? 'tab' : 'chip')}
      accessibilityRole="button" accessibilityState={{ selected: !!selected }}
    >
      {icon && <Icon name={icon} size={14} color={selected ? Colors.onSecondary : Colors.secondary} />}
      <Text style={[c.text, selected && { color: Colors.onSecondary }]}>{label}</Text>
      {count !== undefined && <Text style={[c.count, selected && { color: Colors.onSecondary, opacity: 0.75 }]}>{count}</Text>}
    </TouchableOpacity>
  )
}

/**
 * A row of filters that can be combined. "All" is chosen while nothing else
 * is; the `primary` most-used filters show as chips and the rest sit under
 * "More" (a menu of checkable items); "Clear filters" is a plain link, so it
 * doesn't read as one more filter. `track` sets them in one mist pill, as
 * the segmented control (the store's Notifications).
 */
export type FilterOption = { id: string; label: string; icon?: IconName }

export function FilterChips({ options, primary, selected, onChange, allLabel = 'All', track = false, style }: {
  options: readonly FilterOption[]; primary: number; selected: readonly string[]
  onChange: (next: string[]) => void; allLabel?: string; track?: boolean; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const anchor = useRef<View>(null)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const { width: winW, height: winH } = useWindowDimensions()
  const shown = options.slice(0, primary)
  const more = options.slice(primary)
  const hiddenOn = more.filter((o) => selected.includes(o.id)).length
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id])
  const openMore = () => anchor.current?.measureInWindow((x, y, _w, h) => setMenuAt({ x, y: y + h }))
  const menuW = 240
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={style} contentContainerStyle={fc.row}>
        <View style={[fc.row, track && fc.track]}>
        <Chip label={allLabel} selected={selected.length === 0} onPress={() => onChange([])} segment={track} />
        {shown.map((o) => <Chip key={o.id} label={o.label} icon={o.icon} selected={selected.includes(o.id)} onPress={() => toggle(o.id)} segment={track} />)}
        {more.length > 0 && (
          <View ref={anchor} collapsable={false}>
            <TouchableOpacity
              onPress={openMore} style={[c.chip, track && c.segment, hiddenOn > 0 && c.chipOn]} activeOpacity={0.85} {...hoverProps(track ? 'tab' : 'chip')}
              accessibilityRole="button" accessibilityLabel={`More filters${hiddenOn ? `, ${hiddenOn} chosen` : ''}`}
            >
              <Text style={[c.text, hiddenOn > 0 && { color: Colors.onSecondary }]}>{hiddenOn ? `More · ${hiddenOn}` : 'More'}</Text>
              <Icon name="chevronDown" size={16} color={hiddenOn ? Colors.onSecondary : Colors.secondary} />
            </TouchableOpacity>
          </View>
        )}
        </View>
        {selected.length > 0 && (
          <View style={fc.clearWrap}>
            <View style={fc.sep} />
            <TextLink label="Clear filters" icon="close" tone="muted" onPress={() => onChange([])} />
          </View>
        )}
      </ScrollView>
      {menuAt && (
        <Modal transparent visible animationType="fade" onRequestClose={() => setMenuAt(null)}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenuAt(null)} accessibilityLabel="Close menu" />
          <View
            style={[fc.menu, { width: menuW, left: Math.max(8, Math.min(menuAt.x, winW - menuW - 8)), top: Math.min(menuAt.y + 6, winH - more.length * 46 - 24) }]}
            accessibilityRole="menu"
          >
            {more.map((o) => {
              const on = selected.includes(o.id)
              return (
                <Pressable
                  key={o.id} onPress={() => toggle(o.id)} {...hoverProps('own')}
                  style={(st: any) => [fc.item, st.hovered && { backgroundColor: Colors.bgSubtle }]}
                  accessibilityRole="checkbox" accessibilityState={{ checked: on }}
                >
                  <View style={[cb.box, fc.box, on && cb.boxOn]}>{on && <Icon name="check" size={13} color={Colors.onSecondary} />}</View>
                  {o.icon && <Icon name={o.icon} size={16} color={Colors.textMuted} />}
                  <Text style={fc.itemText}>{o.label}</Text>
                </Pressable>
              )
            })}
          </View>
        </Modal>
      )}
    </>
  )
}

const fc = themed(() => StyleSheet.create({
  row: { flexDirection: 'row', gap: Space.sm, alignItems: 'center' },
  track: { padding: 4, gap: 2, backgroundColor: Colors.bgSubtle, borderRadius: Radius.full },
  clearWrap: { flexDirection: 'row', alignItems: 'center', gap: Space.sm, paddingLeft: Space.xs },
  sep: { width: 1, height: 20, backgroundColor: Colors.border },
  menu: {
    position: 'absolute', backgroundColor: Colors.bgCard, borderRadius: Radius.md, padding: Space.xs,
    borderWidth: 1, borderColor: Colors.borderSubtle, ...Shadow.pop,
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: Space.md, paddingHorizontal: Space.md, minHeight: 42, borderRadius: Radius.sm },
  box: { width: 18, height: 18, borderRadius: 5, marginTop: 0 },
  itemText: { ...Typography.bodySmall, color: Colors.text, flex: 1 },
}))

/** A small read-only tag (status, size, "Tried on"). */
export function Tag({ label, tone = 'neutral', dot }: { label: string; tone?: 'neutral' | NoticeTone | 'dark' | 'accent'; dot?: boolean }) {
  useTheme()
  const t = tone === 'neutral' ? { fg: Colors.text, bg: Colors.bgSubtle }
    : tone === 'accent' ? { fg: Colors.accentText, bg: Colors.accentTint }
    : tone === 'dark' ? { fg: Colors.onSecondary, bg: Colors.secondary }
      : { fg: NOTICE_TONES[tone].fg, bg: NOTICE_TONES[tone].bg }
  return (
    <View style={[c.tag, { backgroundColor: t.bg }]}>
      {dot && <View style={[c.dot, { backgroundColor: t.fg }]} />}
      <Text style={[c.tagText, { color: t.fg }]} numberOfLines={1}>{label}</Text>
    </View>
  )
}

const c = themed(() => StyleSheet.create({
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: Space.base,
    borderRadius: Radius.full, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bgCard,
  },
  segment: { backgroundColor: 'transparent', borderColor: 'transparent' },
  chipOn: { backgroundColor: Colors.secondary, borderColor: Colors.secondary },
  text: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary },
  count: { ...Typography.bodySmall, color: Colors.textMuted },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: Radius.full },
  dot: { width: 6, height: 6, borderRadius: 3 },
  tagText: { ...Typography.caption, ...Weight.semibold },
}))

// ─── Checkbox ────────────────────────────────────────────────────────────────
export function Checkbox({ checked, onChange, label, hint, disabled, children }: {
  checked: boolean; onChange: (v: boolean) => void; label?: string; hint?: string; disabled?: boolean; children?: ReactNode
}) {
  useTheme()
  return (
    <TouchableOpacity
      style={cb.row} onPress={() => onChange(!checked)} disabled={disabled} activeOpacity={0.8} {...hoverProps('check')}
      accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} accessibilityLabel={label}
    >
      <View style={[cb.box, checked && cb.boxOn]}>{checked && <Icon name="check" size={15} color={Colors.onSecondary} />}</View>
      <View style={{ flex: 1, gap: 2 }}>
        {!!label && <Text style={cb.label}>{label}</Text>}
        {!!hint && <Text style={cb.hint}>{hint}</Text>}
        {children}
      </View>
    </TouchableOpacity>
  )
}

const cb = themed(() => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Space.md, paddingVertical: Space.xs },
  box: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 1.5, borderColor: Colors.secondary, marginTop: 1,
    alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgCard,
  },
  boxOn: { backgroundColor: Colors.secondary },
  label: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.text },
  hint: { ...Typography.caption },
}))

/** On / off: a cocoa pill with the white knob inside it, the same on every device. */
export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label: string }) {
  useTheme()
  return (
    <TouchableOpacity onPress={() => onChange(!value)} activeOpacity={0.85} hitSlop={10}
      accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value }} aria-checked={value}
      style={{ width: 46, height: 28, padding: 3, borderRadius: Radius.full, alignItems: value ? 'flex-end' : 'flex-start', backgroundColor: value ? Colors.secondary : Colors.border }}>
      <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: SWITCH_COLORS.thumbColor }} />
    </TouchableOpacity>
  )
}

/** Brand colours for <Switch>: spread them onto it ({...SWITCH_COLORS}).
 *  activeThumbColor / activeTrackColor are the web (react-native-web) names;
 *  without them the "on" state falls back to teal. Getters, so each spread
 *  takes the colours of the light / dark scheme in use. The thumb is white in
 *  light mode and linen in dark, so it shows on either track. */
export const SWITCH_COLORS = {
  get trackColor() { return { true: Colors.secondary, false: Colors.border } },
  get thumbColor() { return currentScheme() === 'dark' ? Colors.textOnDark : '#FFFFFF' },
  get activeTrackColor() { return Colors.secondary },
  get activeThumbColor() { return currentScheme() === 'dark' ? Colors.textOnDark : '#FFFFFF' },
  get ios_backgroundColor() { return Colors.border },
} as any

// ─── Surfaces ────────────────────────────────────────────────────────────────
// plain: the card colour on a hairline (text content) · raised: with the soft
// shadow (images: products, try-ons) · sunken: mist · dark: cocoa. Mist with the
// dot grid is components/Decor's MistCard.
export function Card({ children, variant = 'plain', padded = true, style }: {
  children: ReactNode; variant?: 'plain' | 'raised' | 'sunken' | 'dark'; padded?: boolean; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  return <View style={[cd.base, cd[variant], padded && cd.padded, style]}>{children}</View>
}

const cd = themed(() => StyleSheet.create({
  base:   { borderRadius: Radius.xl, gap: Space.md },
  padded: { padding: Space.lg },
  plain:  { backgroundColor: Colors.bgCard, borderWidth: 1, borderColor: Colors.border },
  raised: { backgroundColor: Colors.bgCard, ...Shadow.card },
  sunken: { backgroundColor: Colors.bgSubtle },
  dark:   { backgroundColor: Colors.bgDark },
}))

export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  useTheme()
  return <View style={[{ height: 1, backgroundColor: Colors.borderSubtle }, style]} />
}

/** A section heading inside a page: sentence case, with an optional link on the right. */
export function SectionHeader({ title, detail, action, style }: {
  title: string; detail?: string; action?: { label: string; onPress: () => void }; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  return (
    <View style={[sh.row, style]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={sh.title} accessibilityRole="header">{title}</Text>
        {!!detail && <Text style={sh.detail}>{detail}</Text>}
      </View>
      {action && <TextLink label={action.label} onPress={action.onPress} />}
    </View>
  )
}

const sh = themed(() => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: Space.md },
  title: { ...Typography.h3 },
  detail: { ...Typography.caption },
}))

// ─── Loading ─────────────────────────────────────────────────────────────────
export function Skeleton({ width = '100%', height = 14, radius = Radius.sm, style, tone = 'light' }: {
  width?: number | `${number}%`; height?: number | `${number}%`; radius?: number; style?: StyleProp<ViewStyle>; tone?: 'light' | 'dark'
}) {
  useTheme()
  const reduced = useReducedMotion()
  const pulse = useRef(new Animated.Value(0.55)).current
  useEffect(() => {
    if (reduced) return
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 750, useNativeDriver: !web }),
      Animated.timing(pulse, { toValue: 0.55, duration: 750, useNativeDriver: !web }),
    ]))
    loop.start()
    return () => loop.stop()
  }, [pulse, reduced])
  return (
    <Animated.View
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[{ width, height, borderRadius: radius, backgroundColor: tone === 'dark' ? 'rgba(255,255,255,0.12)' : Colors.secondarySubtle, opacity: pulse }, style]}
    />
  )
}

/** A whole area waiting for data: a quiet spinner, optionally with a line of text. */
export function Loading({ label, tone = 'light', style }: { label?: string; tone?: 'light' | 'dark'; style?: StyleProp<ViewStyle> }) {
  useTheme()
  return (
    <View style={[{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: Space.md, padding: Space.xl, backgroundColor: tone === 'dark' && currentScheme() === 'light' ? Colors.bgDark : Colors.bg }, style]}
      accessibilityRole="progressbar" accessibilityLabel={label ?? 'Loading'}>
      <ActivityIndicator color={tone === 'dark' ? Colors.primaryLight : Colors.primaryDark} />
      {!!label && <Text style={[Typography.bodySmall, { color: tone === 'dark' ? Colors.textOnDarkMuted : Colors.textMuted, textAlign: 'center' }]}>{label}</Text>}
    </View>
  )
}

// ─── Empty states ────────────────────────────────────────────────────────────
// An empty screen is an invitation to act: say what goes here and offer the
// action that fills it.
export function EmptyState({ icon, title, body, action, secondary, tone = 'light', style }: {
  icon?: IconName; title: string; body?: string
  action?: { label: string; onPress: () => void; icon?: IconName }
  secondary?: { label: string; onPress: () => void }
  tone?: 'light' | 'dark'; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  const dark = tone === 'dark'
  return (
    <View style={[es.wrap, style]}>
      {icon && (
        <View style={[es.icon, dark && { backgroundColor: 'rgba(255,255,255,0.12)' }]}>
          <Icon name={icon} size={26} color={dark ? Colors.primaryLight : Colors.accentInk} />
        </View>
      )}
      <Text style={[es.title, dark && { color: Colors.textOnDark }]}>{title}</Text>
      {!!body && <Text style={[es.body, dark && { color: Colors.textOnDarkMuted }]}>{noWidow(body)}</Text>}
      {action && (
        <PillButton label={action.label} icon={action.icon} onPress={action.onPress} size="md"
          variant={dark ? 'light' : 'primary'} style={{ marginTop: Space.sm, minWidth: 200 }} />
      )}
      {secondary && <TextLink label={secondary.label} onPress={secondary.onPress} tone={dark ? 'light' : 'ink'} />}
    </View>
  )
}

const es = themed(() => StyleSheet.create({
  wrap:  { alignItems: 'center', paddingVertical: Space.xxl, paddingHorizontal: Space.lg, gap: Space.sm },
  icon:  { width: 56, height: 56, borderRadius: 28, backgroundColor: Colors.primarySubtle, alignItems: 'center', justifyContent: 'center', marginBottom: Space.xs },
  title: { ...Typography.h3, textAlign: 'center' },
  body:  { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center', maxWidth: 380 },
}))

// ─── Page frame ──────────────────────────────────────────────────────────────
// One scrolling column, centred, at one of the Layout widths, with gutters
// that grow with the window (16 → 24 → 32).
export type PageWidth = 'reading' | 'app' | 'wide'

export function usePageGutter() {
  const { width } = useWindowDimensions()
  return Layout.gutter(width)
}

export function Page({ children, width = 'app', gap = Space.lg, scroll = true, style, contentStyle, tone = 'light', footer, ...rest }: {
  children: ReactNode; width?: PageWidth; gap?: number; scroll?: boolean; tone?: 'light' | 'dark'
  style?: StyleProp<ViewStyle>; contentStyle?: StyleProp<ViewStyle>
  /** Set at the very end of the page (the legal footer): after the content, or at the bottom of a short page. */
  footer?: ReactNode
} & Omit<ScrollViewProps, 'style' | 'contentContainerStyle'>) {
  useTheme()
  const gutter = usePageGutter()
  const column = [{ width: '100%' as const, maxWidth: Layout[width] + gutter * 2, alignSelf: 'center' as const, paddingHorizontal: gutter, gap }, contentStyle]
  // In dark mode a dark page is simply the page: the stage colour is for cards.
  const bg = { backgroundColor: tone === 'dark' && currentScheme() === 'light' ? Colors.bgDark : Colors.bg }
  if (!scroll) return <View style={[{ flex: 1 }, bg, style]}><View style={[column, { flex: 1, paddingTop: Space.base }]}>{children}</View></View>
  return (
    <ScrollView style={[{ flex: 1 }, bg, style]}
      contentContainerStyle={[{ paddingTop: Space.base, paddingBottom: Space.xxl }, column, footer ? pg.withFooter : null]}
      keyboardShouldPersistTaps="handled" {...rest}>
      {footer ? (
        <>
          {/* The content keeps its own spacing; the footer comes after it, at the bottom of a short page. */}
          <View style={{ gap }}>{children}</View>
          <View style={[pg.footer, FOOTER_PIN]}>{footer}</View>
        </>
      ) : children}
    </ScrollView>
  )
}

const pg = themed(() => StyleSheet.create({
  withFooter: { flexGrow: 1, paddingBottom: Space.lg },
  footer: { paddingTop: Space.lg },
}))

/**
 * Holds the legal footer at the bottom of a short page: just above the tabs on a
 * phone or tablet, at the end of the window on a computer. The scroll content
 * around it must have flexGrow: 1. On a longer page it follows the content.
 */
export const FOOTER_PIN = { marginTop: 'auto' } as const

/**
 * The top of a page: the title and a line of context, with the actions on the
 * right, level with the middle of the two. On a phone the actions move below,
 * unless `inline` keeps them beside a short title (Customers).
 */
export function PageHeader({ title, subtitle, actions, back, inline, tone = 'dark', style }: {
  title: string; subtitle?: string; actions?: ReactNode; back?: { label: string; onPress: () => void }
  inline?: boolean; tone?: 'dark' | 'light'; style?: StyleProp<ViewStyle>
}) {
  useTheme()
  return (
    <View style={[ph.wrap, style]}>
      {back && <TextLink label={back.label} icon="back" tone={tone === 'light' ? 'light' : 'muted'} onPress={back.onPress} style={{ alignSelf: 'flex-start' }} />}
      <View style={[ph.row, inline && ph.rowInline]}>
        <View style={[ph.grow, inline && ph.growInline]}>
          <Title tone={tone}>{title}</Title>
          {!!subtitle && <Text style={[ph.sub, tone === 'light' && { color: Colors.textOnDarkMuted }]}>{noWidow(subtitle)}</Text>}
        </View>
        {actions && <View style={ph.actions}>{actions}</View>}
      </View>
    </View>
  )
}

const ph = themed(() => StyleSheet.create({
  wrap:    { gap: Space.xs },
  row:     { flexDirection: 'row', alignItems: 'center', gap: Space.base, flexWrap: 'wrap' },
  // minWidth: on Android/iOS a wrapping row shrinks its items instead of wrapping
  // them, so without a floor the title and context squeeze into a one-letter
  // column next to the actions on a phone; with it, the actions move below.
  grow:    { flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 200, gap: Space.xs },
  rowInline:  { flexWrap: 'nowrap' },
  growInline: { flexBasis: 0, minWidth: 0 },
  // textWrap (web): when the line must break, both lines come out about as long.
  sub:     { ...Typography.body, color: Colors.textMuted, maxWidth: 620, ...({ textWrap: 'balance' } as object) },
  actions: { flexDirection: 'row', gap: Space.sm, alignItems: 'center', flexShrink: 1, maxWidth: '100%' },
}))

// ─── Header pieces ───────────────────────────────────────────────────────────
/**
 * The credits counter in the top bars, on the purple tint: "1,000 try-ons left"
 * (store), or the number in a purple disc and "credit" (shopper, `disc`). A red
 * tint when running low, with a red edge when there are none left. `tip` shows
 * on hover (web).
 */
export function CreditPill({ label, count, disc, icon, empty, low, tip, onPress, accessibilityLabel }: {
  label: string
  /** The number, set apart from the words in `label`. */
  count?: string
  disc?: boolean; icon?: IconName; empty?: boolean; low?: boolean; tip?: string; onPress: () => void; accessibilityLabel?: string
}) {
  useTheme()
  const color = empty || low ? Colors.error : Colors.accentText
  const inDisc = disc && !!count
  return (
    <TouchableOpacity
      style={[hp.pill, inDisc && hp.pillDisc, low && hp.pillLow, empty && hp.pillEmpty]} onPress={onPress} activeOpacity={0.85} {...hoverProps('tint', tip)}
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
    >
      {icon && <Icon name={icon} size={14} color={color} />}
      {inDisc
        ? <View style={[hp.disc, (empty || low) && { backgroundColor: Colors.error }]}><Text style={[hp.discText, (empty || low) && { color: Colors.onError }]}>{count}</Text></View>
        : !!count && <Text style={[hp.count, { color }]} numberOfLines={1}>{count}</Text>}
      <Text style={[hp.text, { color }]} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  )
}

const hp = themed(() => StyleSheet.create({
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 38,
    backgroundColor: Colors.accentTint, borderRadius: Radius.full, borderWidth: 1, borderColor: Colors.accentTint,
    paddingHorizontal: 14,
  },
  pillDisc: { paddingLeft: 5, gap: Space.sm },
  pillLow: { backgroundColor: Colors.errorBg, borderColor: Colors.errorLine },
  pillEmpty: { backgroundColor: Colors.errorBg, borderColor: Colors.error },
  // Grows sideways for two and three digits.
  disc: { minWidth: 26, height: 26, borderRadius: 13, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.accent },
  discText: { ...Weight.semibold, fontSize: 13, lineHeight: 17, color: Colors.onAccent },
  count: { ...Typography.bodySmall, ...Weight.semibold, fontSize: 14 },
  text: { ...Typography.bodySmall, ...Weight.medium },
}))

// ─── Phones / tablets vs computers ───────────────────────────────────────────
/**
 * A phone or tablet: the iPad / Android apps, or a web browser on a touch
 * device. iPadOS Safari (and Chrome's device mode) report a Mac, so a Mac with
 * any touch point counts as a tablet (real Macs report none); so does any
 * browser whose main pointer is a finger. Touch-screen laptops keep a fine
 * main pointer and stay computers.
 */
export function isTouchDevice(): boolean {
  if (!web) return true
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/iPad|iPhone|iPod|Android|Mobile|Silk|Kindle/i.test(ua)) return true
  if (/Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 0) return true
  return !!window.matchMedia?.('(pointer: coarse)').matches
}

/**
 * The computer layout: tabs in the top bar, sidebars, toasts at the bottom
 * edge. Only a web browser on a computer, from Layout.desktop wide — every
 * phone and tablet (iPad Pro included) keeps the bottom tab bar.
 */
export function useDesktopLayout(minWidth: number = Layout.desktop): boolean {
  const { width, height } = useWindowDimensions()
  // Checked again on every resize: Chrome's device mode, rotating, or a
  // tablet's "desktop site" switch change it without a reload.
  const touch = useMemo(isTouchDevice, [width, height])
  return !touch && width >= minWidth
}

// ─── Tab bars ────────────────────────────────────────────────────────────────
// Phones and tablets (every iPad, in the app or the browser): the bottom bar,
// white for stores and `mist` for shoppers, the current tab a cocoa box holding
// its icon and name, both white. A computer's browser (useDesktopLayout): the same
// tabs sit in the top bar beside the wordmark.
export type TabItem = { name: string; title: string; short?: string; icon: IconName }

type TabBarState = { index: number; routes: { key: string; name: string }[] }
type TabBarNav = { navigate: (name: string) => void; emit?: (e: any) => any }

export function AppTabBar({ state, navigation, items, desktop, insetBottom, brand, right, badges, aliases, mist, compactBelow = 0 }: {
  state: TabBarState; navigation: TabBarNav; items: TabItem[]; desktop: boolean; insetBottom: number
  brand?: ReactNode; right?: ReactNode; badges?: Record<string, number>
  /** Top bar: under this window width the tabs drop their icons and close up, so the row still fits. */
  compactBelow?: number
  /** The bottom bar on mist (the shopper app) rather than white. */
  mist?: boolean
  /** Screens outside the bar that belong to a tab, so it stays shown as chosen (a customer's folder → Customers). */
  aliases?: Record<string, string>
}) {
  useTheme()
  const compact = useWindowDimensions().width < compactBelow
  const routeName = state.routes[state.index]?.name
  const current = aliases?.[routeName] ?? routeName
  const go = async (name: string, key: string) => {
    if (routeName !== name && !(await confirmLeave())) return
    const event = navigation.emit?.({ type: 'tabPress', target: key, canPreventDefault: true })
    if (routeName !== name && !event?.defaultPrevented) navigation.navigate(name)
  }
  const routes = items
    .map((it) => ({ it, route: state.routes.find((r) => r.name === it.name) }))
    .filter((x): x is { it: TabItem; route: { key: string; name: string } } => !!x.route)

  if (desktop) {
    return (
      <View style={tb.top}>
        <View style={[tb.topInner, compact && tb.topInnerCompact]}>
          {brand}
          <View style={tb.topNav} accessibilityRole="tablist">
            {routes.map(({ it, route }) => {
              const on = current === it.name
              return (
                <Pressable
                  key={route.key} onPress={() => go(it.name, route.key)}
                  accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={it.title}
                  style={(st: any) => [tb.topItem, compact && tb.topItemCompact, on ? tb.topItemOn : st.hovered && tb.topItemHover]} {...hoverProps('own')}
                >
                  {!compact && <Icon name={it.icon} size={18} color={on ? Colors.onSecondary : Colors.textMuted} />}
                  <Text style={[tb.topText, on && { color: Colors.onSecondary }]}>{it.title}</Text>
                  {!!badges?.[it.name] && <Badge n={badges[it.name]} inline />}
                </Pressable>
              )
            })}
          </View>
          <View style={tb.topRight}>{right}</View>
        </View>
      </View>
    )
  }

  return (
    <View style={[tb.bottom, mist && tb.bottomMist, { paddingBottom: Space.sm + insetBottom }]} accessibilityRole="tablist">
      {routes.map(({ it, route }) => {
        const on = current === it.name
        return (
          <TouchableOpacity
            key={route.key} style={tb.item} onPress={() => go(it.name, route.key)} activeOpacity={0.8}
            accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={it.title}
          >
            {/* collapsable={false} and the key: an unselected capsule has no background, so Android
                leaves it out of the native view tree; when it later gets one, the radius was not
                sent with it and the capsule drew square. Keep the view, and remake it on change. */}
            <View key={on ? 'on' : 'off'} collapsable={false} style={[tb.capsule, on && tb.capsuleOn]}>
              <View>
                <Icon name={it.icon} size={22} color={on ? Colors.onSecondary : Colors.textMuted} />
                {!!badges?.[it.name] && <Badge n={badges[it.name]} />}
              </View>
              <Text style={[tb.label, on && tb.labelOn]} numberOfLines={1}>{it.short ?? it.title}</Text>
            </View>
          </TouchableOpacity>
        )
      })}
    </View>
  )
}

export function Badge({ n, inline }: { n: number; inline?: boolean }) {
  useTheme()
  if (n <= 0) return null
  return (
    <View style={[tb.badge, inline ? tb.badgeInline : tb.badgeFloat]} accessibilityLabel={`${n} unread`}>
      <Text style={tb.badgeText}>{n > 9 ? '9+' : String(n)}</Text>
    </View>
  )
}

const tb = themed(() => StyleSheet.create({
  // A straight edge across the whole width, drawn by a hairline (not only a
  // shadow, which Android may not draw): no rounded corners for the page
  // behind to show through.
  bottom: {
    flexDirection: 'row', backgroundColor: Colors.bgCard, paddingTop: Space.sm, paddingHorizontal: Space.sm,
    borderTopWidth: 1, borderTopColor: Colors.border, ...Shadow.nav,
  },
  bottomMist: { backgroundColor: Colors.bgSubtle, borderTopColor: Colors.bgSubtle },
  item: { flex: 1, alignItems: 'center' },
  // 6 px sides: the longest label ("Notifications", ~71 px) still fits a 360 px-wide phone's quarter.
  capsule: { alignItems: 'center', justifyContent: 'center', gap: 2, minWidth: 64, maxWidth: 96, paddingHorizontal: 6, paddingVertical: 7, borderRadius: Radius.lg },
  capsuleOn: { backgroundColor: Colors.secondary, ...Shadow.lift },
  label: { ...Typography.caption, ...Weight.medium, fontSize: 11, lineHeight: 14, color: Colors.textMuted },
  labelOn: { ...Weight.semibold, color: Colors.onSecondary },

  top: { backgroundColor: Colors.bg, borderBottomWidth: 1, borderBottomColor: Colors.borderSubtle },
  topInner: {
    flexDirection: 'row', alignItems: 'center', gap: Space.xl, width: '100%', maxWidth: Layout.wide + 64,
    alignSelf: 'center', paddingHorizontal: Space.xl, paddingVertical: Space.md,
  },
  topInnerCompact: { gap: Space.base, paddingHorizontal: Space.lg },
  topItemCompact: { paddingHorizontal: 10, gap: 6 },
  topNav: { flexDirection: 'row', gap: Space.xs, flex: 1 },
  topItem: { flexDirection: 'row', alignItems: 'center', gap: Space.sm, paddingHorizontal: Space.base, minHeight: 40, borderRadius: Radius.full },
  topItemOn: { backgroundColor: Colors.secondary, ...Shadow.lift },
  topItemHover: { backgroundColor: Colors.bgSubtle },
  topText: { ...Typography.bodySmall, ...Weight.semibold, fontSize: 14, color: Colors.text },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },

  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, backgroundColor: Colors.error, alignItems: 'center', justifyContent: 'center' },
  badgeFloat: { position: 'absolute', top: -5, right: -10, borderWidth: 2, borderColor: Colors.bgCard },
  badgeInline: { marginLeft: 'auto' },
  badgeText: { color: Colors.onError, fontSize: 10, lineHeight: 13, ...Weight.semibold },
}))

/** react-navigation screenOptions for the shared tab bar. */
export function tabScreenOptions(desktop: boolean) {
  return { headerShown: false, tabBarPosition: (desktop ? 'top' : 'bottom') as 'top' | 'bottom' }
}

// ─── Toasts ──────────────────────────────────────────────────────────────────
// Short confirmations ("Invite sent") and failures that need no decision.
type ToastTone = 'success' | 'error' | 'info'
type ToastItem = { id: number; title?: string; text: string; tone: ToastTone; action?: { label: string; onPress: () => void } }
const useToasts = create<{ items: ToastItem[] }>()(() => ({ items: [] }))
let toastId = 0
export function toast(text: string, opts: { tone?: ToastTone; title?: string; action?: ToastItem['action']; ms?: number } = {}) {
  const id = ++toastId
  // The same message again (e.g. "Store ID copied." twice) replaces the one on
  // screen and restarts its time, rather than stacking a copy above it.
  const same = (t: ToastItem) => t.text === text && t.title === opts.title
  useToasts.setState((s) => ({ items: [...s.items.filter((t) => !same(t)).slice(-2), { id, text, title: opts.title, tone: opts.tone ?? 'success', action: opts.action }] }))
  setTimeout(() => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) })), opts.ms ?? 6000)
}
const dropToast = (id: number) => useToasts.setState((s) => ({ items: s.items.filter((x) => x.id !== id) }))

// A modal (a drawer, a sheet) covers the app and the root host under it, so it
// carries its own <ToastHost inModal />: while one is open, toasts show there,
// on top, and the root host stays empty (never twice, never under a shade).
const useModalHosts = create<{ open: number }>()(() => ({ open: 0 }))

export function ToastHost({ inModal = false }: { inModal?: boolean }) {
  useTheme()
  const items = useToasts((s) => s.items)
  const modalHosts = useModalHosts((s) => s.open)
  useEffect(() => {
    if (!inModal) return
    useModalHosts.setState((st) => ({ open: st.open + 1 }))
    return () => useModalHosts.setState((st) => ({ open: Math.max(0, st.open - 1) }))
  }, [inModal])
  // Above the bottom tab bar on phones and tablets.
  const desktop = useDesktopLayout()
  if (!items.length || (!inModal && modalHosts > 0)) return null
  return (
    <View style={[t.wrap, { bottom: desktop || inModal ? Space.xl : 104, pointerEvents: 'box-none' }]}>
      {items.map((it) => (
        <View key={it.id} style={t.toast} accessibilityLiveRegion="polite" accessibilityRole={it.tone === 'error' ? 'alert' : undefined}>
          <Icon name={it.tone === 'error' ? 'alert' : it.tone === 'info' ? 'info' : 'success'} size={18}
            color={it.tone === 'error' ? '#F3B7AC' : it.tone === 'info' ? Colors.primaryLight : '#A8D8BA'} />
          <View style={{ flex: 1, gap: 2 }}>
            {!!it.title && <Text style={[t.text, Weight.semibold]}>{it.title}</Text>}
            <Text style={t.text}>{noWidow(it.text)}</Text>
          </View>
          {it.action && (
            <TouchableOpacity onPress={() => { it.action!.onPress(); dropToast(it.id) }} accessibilityRole="button" {...hoverProps('link')}>
              <Text style={t.action}>{it.action.label}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity onPress={() => dropToast(it.id)} accessibilityLabel="Dismiss" hitSlop={10} {...hoverProps('icon')}>
            <Icon name="close" size={16} color={Colors.textOnDarkMuted} />
          </TouchableOpacity>
        </View>
      ))}
    </View>
  )
}

const t = themed(() => StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center', gap: Space.sm, paddingHorizontal: Space.base, zIndex: 1000 },
  toast: {
    flexDirection: 'row', alignItems: 'center', gap: Space.md, maxWidth: 520, width: '100%',
    backgroundColor: Colors.bgDark, borderRadius: Radius.lg, paddingHorizontal: Space.base, paddingVertical: Space.md, ...Shadow.pop,
  },
  text: { ...Typography.bodySmall, color: Colors.textOnDark },
  action: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.primaryLight },
}))

// ─── Dialogs (promise-based) ─────────────────────────────────────────────────
type DialogReq = {
  title: string; body?: string; confirmLabel: string; cancelLabel?: string; danger?: boolean; caution?: boolean
  input?: { label: string; initial: string; keyboardType?: TextInputProps['keyboardType']; validate?: (v: string) => string | null }
  resolve: (v: string | null) => void
}
const useDialog = create<{ req: DialogReq | null }>()(() => ({ req: null }))

/** true when confirmed. `danger` / `caution` colour the confirm button as on ButtonVariant. */
export function confirmDialog(o: { title: string; body?: string; confirmLabel: string; cancelLabel?: string; danger?: boolean; caution?: boolean }): Promise<boolean> {
  return new Promise((resolve) => useDialog.setState({ req: { ...o, resolve: (v) => resolve(v !== null) } }))
}
/** The entered value, or null when cancelled. */
export function promptDialog(o: { title: string; body?: string; confirmLabel: string; input: NonNullable<DialogReq['input']> }): Promise<string | null> {
  return new Promise((resolve) => useDialog.setState({ req: { ...o, resolve } }))
}

export function DialogHost() {
  useTheme()
  const req = useDialog((s) => s.req)
  const [value, setValue] = useState('')
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => { setValue(req?.input?.initial ?? ''); setErr(null) }, [req])
  if (!req) return null
  const close = (v: string | null) => { useDialog.setState({ req: null }); req.resolve(v) }
  const submit = () => {
    if (req.input) {
      const problem = req.input.validate?.(value.trim()) ?? null
      if (problem) { setErr(problem); return }
      close(value.trim())
    } else close('ok')
  }
  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => close(null)}>
      <View style={dg.scrim}>
        <View style={dg.dialog} accessibilityRole="alert" accessibilityViewIsModal>
          <Title size="h2">{req.title}</Title>
          {!!req.body && <Text style={dg.body}>{noWidow(req.body)}</Text>}
          {req.input && (
            <Field
              label={req.input.label} value={value} onChangeText={(v) => { setValue(v); setErr(null) }}
              keyboardType={req.input.keyboardType} autoCapitalize="none" autoCorrect={false} autoFocus error={err}
              onSubmitEditing={submit}
            />
          )}
          <View style={dg.actions}>
            <PillButton label={req.cancelLabel ?? 'Cancel'} variant="ghost" size="sm" onPress={() => close(null)} />
            <PillButton label={req.confirmLabel} variant={req.danger ? 'dangerSolid' : req.caution ? 'caution' : 'primary'} size="sm" onPress={submit} />
          </View>
        </View>
      </View>
    </Modal>
  )
}

/** A centred modal sheet with a title row and a close button (pickers, confirmations). */
export function Sheet({ visible, title, onClose, children, width = 520, closeDisabled }: {
  visible: boolean; title: string; onClose: () => void; children: ReactNode; width?: number; closeDisabled?: boolean
}) {
  useTheme()
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={closeDisabled ? undefined : onClose}>
      <View style={dg.scrim}>
        <View style={[dg.sheet, { maxWidth: width }]} accessibilityViewIsModal>
          <View style={dg.sheetHead}>
            <Title size="h2" style={{ flex: 1 }}>{title}</Title>
            {!closeDisabled && (
              <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close" style={dg.close} {...hoverProps('icon')}>
                <Icon name="close" size={20} color={Colors.text} />
              </TouchableOpacity>
            )}
          </View>
          {children}
        </View>
      </View>
      <ToastHost inModal />
    </Modal>
  )
}

const dg = themed(() => StyleSheet.create({
  scrim: { flex: 1, backgroundColor: Colors.scrim, alignItems: 'center', justifyContent: 'center', padding: Space.base },
  dialog: { width: '100%', maxWidth: 440, backgroundColor: Colors.bgCard, borderRadius: Radius.xl, padding: Space.lg, ...Shadow.pop },
  // wordBreak: long links (test-mode invite links) wrap instead of overflowing on the web.
  body: { ...Typography.bodySmall, color: Colors.textMuted, marginTop: Space.sm, lineHeight: 21, ...({ wordBreak: 'break-word' } as object) },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Space.sm, marginTop: Space.lg },
  sheet: { width: '100%', maxHeight: '90%', backgroundColor: Colors.bgCard, borderRadius: Radius.xl, padding: Space.lg, gap: Space.base, ...Shadow.pop },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: Space.md },
  close: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.bgSubtle },
}))
