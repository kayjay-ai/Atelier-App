import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { View, Text, Animated, Easing, Platform, StyleSheet, type LayoutChangeEvent } from 'react-native'
import { say } from '../lib/wording'
import Svg, { Path, Circle, Ellipse, Rect, Line, Defs, RadialGradient, Stop, type PathProps } from 'react-native-svg'
import { Colors, Typography, Weight, themed, useTheme } from '../lib/theme'
import { useReducedMotion } from '../lib/ui'
import { STAGE_ART, type ArtScene, type ArtShape } from './stageArt'

// The left half of the sign-in pages on a computer: an illustration for who
// is signing in, that leans with the mouse.
//   personal  the dress form on its stand: try it on, find your size
//   company   a rail of garments that sway as the mouse passes: the store's own app
//   owner     one hub (the Q's star) linked to every store, with credits and
//             news flowing out along the lines: every store in one view
// The drawings are the designer's (docs/design/stage/*.svg), split into the
// parts that move by scripts/stage-art.mjs (components/stageArt.ts). Small
// labels around each one (NOTES) point at its parts, and the drawing with its
// labels sits towards the form, so the middle of the page isn't empty; on a
// stage too narrow for them, the drawing is alone in the middle. Layers move by different amounts (depth) and a
// soft light follows the mouse, but only while the mouse is over the stage:
// over the form the drawing eases back to the middle and waits. It only
// draws: it never takes a click or a key.

export type StageAudience = 'personal' | 'company' | 'owner'

// ─── Motion helpers ──────────────────────────────────────────────────────────
const web = Platform.OS === 'web'
const SIN_IN = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]
const SIN_OUT = SIN_IN.map((t) => Math.sin(t * Math.PI * 2))
// Animated sets collapsable={false} on what it animates. On the web,
// react-native-svg hands every prop to the <path> element and React warns
// about a boolean attribute, so it is dropped here (native ignores it anyway).
const PlainPath = forwardRef<Path, PathProps & { collapsable?: boolean }>(
  function PlainPath({ collapsable: _collapsable, ...props }, ref) { return <Path ref={ref} {...props} /> },
)
const AnimatedPath = Animated.createAnimatedComponent(PlainPath)

/** A slow 0→1 loop, for breathing, swaying, flowing and twinkling. */
function useLoop(ms: number, on: boolean) {
  const v = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (!on) return
    const a = Animated.loop(Animated.timing(v, { toValue: 1, duration: ms, easing: Easing.linear, useNativeDriver: false }))
    a.start()
    return () => a.stop()
  }, [on, ms, v])
  return v
}

/** `loop` shifted by `phase` (0…1), still 0…1. */
const shifted = (loop: Animated.Value, phase: number) =>
  phase ? Animated.modulo(Animated.add(loop, new Animated.Value(phase)), 1) : loop

/** A sine wave (-1…1) from a loop, shifted by `phase` (0…1). */
const wave = (loop: Animated.Value, phase = 0) =>
  shifted(loop, phase).interpolate({ inputRange: SIN_IN, outputRange: SIN_OUT })

/** Degrees as a rotate value (any number, not only -1…1). */
const deg = (v: Animated.AnimatedInterpolation<number> | Animated.AnimatedAddition<number>) =>
  v.interpolate({ inputRange: [-1, 1], outputRange: ['-1deg', '1deg'] })

const between = (v: Animated.Value, a: number, b: number, from: number, to: number) =>
  v.interpolate({ inputRange: [a, b], outputRange: [from, to], extrapolate: 'clamp' })

/** a·x + b·y, for leaning with the mouse while swaying on a loop. */
const mix = (x: Animated.Value, a: number, y: Animated.AnimatedInterpolation<number>, b: number) =>
  Animated.add(Animated.multiply(x, new Animated.Value(a)), Animated.multiply(y, new Animated.Value(b)))

// A path's length, to draw it in with a dash (web only: elsewhere it fades in).
const SVG_NS = 'http://www.w3.org/2000/svg'
let measurer: SVGPathElement | null = null
const lengths = new Map<string, number>()
function pathLength(d: string): number {
  if (!web || typeof document === 'undefined') return 0
  const known = lengths.get(d)
  if (known !== undefined) return known
  let n = 0
  try {
    if (!measurer) {
      const svg = document.createElementNS(SVG_NS, 'svg')
      svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true')
      svg.style.position = 'absolute'; svg.style.visibility = 'hidden'; svg.style.pointerEvents = 'none'
      measurer = document.createElementNS(SVG_NS, 'path') as SVGPathElement
      svg.appendChild(measurer)
      document.body.appendChild(svg)
    }
    measurer.setAttribute('d', d)
    n = Math.ceil(measurer.getTotalLength()) + 2
  } catch { n = 0 }
  lengths.set(d, n)
  return n
}

/**
 * Where the mouse is over the stage, -1…1 each way, eased. Off the stage
 * (over the form) it eases back to 0, the middle. Web only; elsewhere 0.
 */
function usePointer(stage: React.RefObject<View | null>, on: boolean) {
  const px = useRef(new Animated.Value(0)).current
  const py = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (!on || !web || typeof window === 'undefined') return
    let tx = 0, ty = 0, cx = 0, cy = 0, raf = 0
    const clamp = (n: number) => Math.max(-1, Math.min(1, n))
    const step = () => {
      cx += (tx - cx) * 0.07
      cy += (ty - cy) * 0.07
      px.setValue(cx); py.setValue(cy)
      raf = Math.abs(tx - cx) + Math.abs(ty - cy) > 0.0008 ? requestAnimationFrame(step) : 0
    }
    const kick = () => { if (!raf) raf = requestAnimationFrame(step) }
    const move = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      const el = stage.current as unknown as HTMLElement | null
      const r = el?.getBoundingClientRect?.()
      if (!r || !r.width) return
      // Only follow the cursor while it is over the drawing's half. Over the
      // sign-in form, the drawing eases back to the middle and waits.
      const over = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
      tx = over ? clamp(((e.clientX - r.left) / r.width) * 2 - 1) : 0
      ty = over ? clamp(((e.clientY - r.top) / r.height) * 2 - 1) : 0
      kick()
    }
    const leave = () => { tx = 0; ty = 0; kick() }
    window.addEventListener('pointermove', move, { passive: true })
    document.documentElement.addEventListener('pointerleave', leave)
    return () => {
      window.removeEventListener('pointermove', move)
      document.documentElement.removeEventListener('pointerleave', leave)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [on, stage, px, py])
  return { px, py }
}

// ─── Colours ─────────────────────────────────────────────────────────────────
// The drawings are in the light palette. In the dark scheme each colour takes
// its place on the dark side of the brand sheet: paper turns to the card,
// cocoa lines turn to sand.
function useTint() {
  const { dark } = useTheme()
  return useMemo(() => {
    if (!dark) return (c: string) => c
    const map: Record<string, string> = {
      WHITE: Colors.bgCard, '#FFFFFF': Colors.bgCard, '#FFF': Colors.bgCard,
      '#F4E7DD': '#2E2620', '#ECE4E1': '#3A3029', '#DED7D4': '#4A3E35',
      '#564439': '#A88C74', '#28201A': '#CFB091', BLACK: '#CFB091',
    }
    return (c: string) => map[c.toUpperCase()] ?? c
  }, [dark])
}

/** Glow behind the drawing, and the dots that flow along the owner's lines. */
function useGlow() {
  const { dark } = useTheme()
  return {
    light: dark ? 'rgba(207,176,145,0.16)' : 'rgba(255,255,255,0.85)',
    accent: dark ? '#F4E7DD' : '#CFB091',
  }
}

// ─── Stage ───────────────────────────────────────────────────────────────────
type ViewBox = [number, number, number, number]
/** Where the drawing sits on the stage (px) and its scale from SVG units. */
type Art = { left: number; top: number; w: number; h: number; k: number; vb: ViewBox; notes: boolean }

const SCENE_OF: Record<StageAudience, keyof typeof STAGE_ART> = { personal: 'personal', company: 'store', owner: 'owner' }

// The band the drawing fits in, between the lockup (top) and the words (bottom).
const BAND_TOP = 150
const BAND_BOTTOM = 200
const MAX_HEIGHT = 780 // past this the drawing gets heavy on very tall screens

// ─── Notes ───────────────────────────────────────────────────────────────────
// A tailor's notes around each drawing: a dot on a part of it, a fine line out
// to the side, and a small label at `to` (SVG units, the label's near edge). A
// note with `part` rides with that part (it leans, swings or floats with it).
// They fill the stage between the drawing and the form.
type Note = { part?: string; x: number; y: number; to: number; text: string }

const NOTES: Record<StageAudience, Note[]> = {
  personal: [
    { x: 1120, y: 1300, to: 420, text: 'In your palette' },
    { x: 2475, y: 1000, to: 3700, text: 'Shoulder · 42 cm' },
    { x: 1185, y: 2700, to: 420, text: say('Worth it', 'Worth buying') },
    { x: 2450, y: 2520, to: 3700, text: 'Size M · a good fit' },
  ],
  company: [
    { part: 'garment1', x: 745, y: 1480, to: 350, text: 'Try on · 1 credit' },
    { part: 'garment5', x: 3505, y: 1300, to: 4050, text: 'Size M · a good fit' },
    { part: 'garment2', x: 1300, y: 2800, to: 350, text: 'Saved for Priya' },
    { part: 'garment5', x: 3690, y: 2650, to: 4050, text: 'Sent on WhatsApp' },
  ],
  owner: [
    { part: 'storeTop', x: 1401, y: 1380, to: 650, text: say('Plan renewed', 'Payment received') },
    { part: 'storeTop', x: 2589, y: 1380, to: 3300, text: 'Bandra · Active' },
    { part: 'storeLeft', x: 355, y: 3260, to: -50, text: 'Low credits' },
    { part: 'storeRight', x: 3634, y: 3260, to: 4050, text: '4 devices online' },
  ],
}
const NOTE_W = 180 // the most a label may take (px)
/** About how wide a label is (px), to place the drawing: 12px Outfit plus its padding. */
const noteWidth = (n: Note) => Math.min(NOTE_W, Math.ceil(n.text.length * 5.9) + 26)
const NOTE_H = 26
const NOTE_MARGIN = 32 // the least space left at either side of the stage

function fit(box: { w: number; h: number }, kind: StageAudience, overhang = 0): Art {
  const vb = STAGE_ART[SCENE_OF[kind]].viewBox
  const band = Math.max(220, box.h - BAND_TOP - BAND_BOTTOM)
  const full = Math.min(band / vb[3], (box.w - 64) / vb[2], MAX_HEIGHT / vb[3])
  // The drawing and its notes together at scale k, as far out as the labels reach (px).
  const reach = (k: number) => {
    let from = 0, to = vb[2] * k
    for (const n of NOTES[kind]) {
      const edge = (n.to - vb[0]) * k
      if (n.to < n.x) from = Math.min(from, edge - noteWidth(n))
      else to = Math.max(to, edge + noteWidth(n))
    }
    return { from, to }
  }
  // Smaller, so the notes fit beside it, but never below 70% of its size.
  // `overhang`: the empty edge of the form's half, past the stage's right edge.
  const room = box.w + overhang - NOTE_MARGIN * 2
  let k = full
  for (let i = 0; i < 12 && reach(k).to - reach(k).from > room && k > full * 0.7; i++) k *= 0.97
  const { from, to } = reach(k)
  const notes = to - from <= room
  if (!notes) k = full
  const w = vb[2] * k, h = vb[3] * k
  const top = BAND_TOP + (band - h) / 2
  // Too narrow for the notes: the drawing alone, in the middle of the stage.
  if (!notes) return { left: (box.w - w) / 2, top, w, h, k, vb, notes }
  // With them: nearer the form than the lockup, so the middle isn't empty.
  const spare = box.w + overhang - (to - from)
  const before = Math.min(spare - NOTE_MARGIN, Math.max(NOTE_MARGIN, spare * 0.8))
  return { left: before - from, top, w, h, k, vb, notes }
}

/** A point of the drawing as a transform origin ("x% y%") on its board. */
const origin = (art: Art, x: number, y: number) =>
  `${((x - art.vb[0]) / art.vb[2]) * 100}% ${((y - art.vb[1]) / art.vb[3]) * 100}%`

/** A point of the drawing in px on its board. */
const at = (art: Art, x: number, y: number) => ({ x: (x - art.vb[0]) * art.k, y: (y - art.vb[1]) * art.k })

/**
 * `overhang`: how far past its right edge the drawing and its notes may reach
 * (px), into the empty side of the form's half, so the middle isn't left bare.
 */
export function AuthStage({ audience, overhang = 0 }: { audience: StageAudience; overhang?: number }) {
  const ref = useRef<View>(null)
  const reduced = useReducedMotion()
  const { px, py } = usePointer(ref, !reduced)
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const glow = useGlow()

  // Cross-fade when the switch above the form changes who is signing in.
  const [current, setCurrent] = useState(audience)
  const [leaving, setLeaving] = useState<StageAudience | null>(null)
  useEffect(() => {
    if (audience === current) return
    setLeaving(current)
    setCurrent(audience)
    const t = setTimeout(() => setLeaving(null), 520)
    return () => clearTimeout(t)
  }, [audience]) // eslint-disable-line react-hooks/exhaustive-deps

  const onLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout
    setBox({ w: width, h: height })
  }

  const art = box ? fit(box, current, overhang) : null
  return (
    <View ref={ref} onLayout={onLayout} pointerEvents="none" style={StyleSheet.absoluteFill}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {box && art && (
        <>
          <Light px={px} py={py} w={box.w} h={box.h} color={glow.light} cx={art.left + art.w / 2} cy={art.top + art.h / 2} />
          {leaving && <Scene key={`out-${leaving}`} kind={leaving} box={box} overhang={overhang} px={px} py={py} reduced={reduced} leaving />}
          <Scene key={current} kind={current} box={box} overhang={overhang} px={px} py={py} reduced={reduced} />
        </>
      )}
    </View>
  )
}

/**
 * A soft round light that follows the mouse across the stage. At rest (and
 * whenever the mouse is over the form) it sits behind the drawing's middle
 * (cx, cy), so the light and the drawing settle on the same spot.
 */
function Light({ px, py, w, h, cx, cy, color }: {
  px: Animated.Value; py: Animated.Value; w: number; h: number; cx: number; cy: number; color: string
}) {
  const size = Math.max(w, h) * 0.9
  return (
    <Animated.View style={{
      position: 'absolute', width: size, height: size, left: cx - size / 2, top: cy - size / 2,
      transform: [
        { translateX: px.interpolate({ inputRange: [-1, 1], outputRange: [-w * 0.32, w * 0.32] }) },
        { translateY: py.interpolate({ inputRange: [-1, 1], outputRange: [-h * 0.22, h * 0.22] }) },
      ],
    }}>
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id="atelierStageLight" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor={color} stopOpacity={1} />
            <Stop offset="1" stopColor={color} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Circle cx={size / 2} cy={size / 2} r={size / 2} fill="url(#atelierStageLight)" />
      </Svg>
    </Animated.View>
  )
}

type LayerStyle = (depth: number, from: number, to: number) => { transform: any[] } & object
type DrawingProps = {
  art: Art; scene: ArtScene; px: Animated.Value; layer: LayerStyle; reduced: boolean; enter: Animated.Value
}

/** One drawing: comes in layer by layer, or fades out when it is replaced. */
function Scene({ kind, box, overhang, px, py, reduced, leaving }: {
  kind: StageAudience; box: { w: number; h: number }; overhang: number; px: Animated.Value; py: Animated.Value; reduced: boolean; leaving?: boolean
}) {
  const enter = useRef(new Animated.Value(leaving ? 1 : 0)).current
  const out = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (leaving) {
      Animated.timing(out, { toValue: 0, duration: 420, easing: Easing.in(Easing.quad), useNativeDriver: false }).start()
    } else {
      Animated.timing(enter, { toValue: 1, duration: reduced ? 300 : 1800, delay: 60, easing: Easing.inOut(Easing.cubic), useNativeDriver: false }).start()
    }
  }, [leaving]) // eslint-disable-line react-hooks/exhaustive-deps

  const scene = STAGE_ART[SCENE_OF[kind]]
  const art = fit(box, kind, overhang)
  // A layer moves with the mouse by `depth` px (the nearer, the more) and
  // comes in (fades up) while `enter` runs from `from` to `to`.
  const layer: LayerStyle = (depth, from, to) => ({
    position: 'absolute' as const, left: art.left, top: art.top, width: art.w, height: art.h,
    opacity: between(enter, from, Math.min(1, from + (to - from) * 0.35), 0, 1),
    transform: [
      { translateX: px.interpolate({ inputRange: [-1, 1], outputRange: [-depth, depth] }) },
      { translateY: py.interpolate({ inputRange: [-1, 1], outputRange: [-depth * 0.6, depth * 0.6] }) },
      { translateY: reduced ? 0 : between(enter, from, to, 10 + depth * 0.3, 0) },
    ],
  })
  const Drawing = kind === 'personal' ? Personal : kind === 'company' ? Store : Owner
  return (
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: out }]}>
      <Drawing art={art} scene={scene} px={px} layer={layer} reduced={reduced} enter={enter} />
    </Animated.View>
  )
}

// ─── Drawing the designer's shapes ───────────────────────────────────────────
const TAGS = { path: Path, circle: Circle, ellipse: Ellipse, rect: Rect, line: Line } as const

function Shapes({ shapes }: { shapes: ArtShape[] }) {
  const tint = useTint()
  return (
    <>
      {shapes.map((s, i) => {
        const Tag = TAGS[s.tag] as any
        const { fill, stroke, ...rest } = s.attrs
        // Unfilled shapes stay unfilled (the SVGs set fill="none" on the root).
        return <Tag key={i} {...rest} fill={fill ? tint(String(fill)) : 'none'} stroke={stroke ? tint(String(stroke)) : undefined} />
      })}
    </>
  )
}

/** Some of a drawing's shapes, on a board the size of the drawing. */
function Piece({ art, shapes, style }: { art: Art; shapes: ArtShape[] | undefined; style?: any }) {
  if (!shapes?.length) return null
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]}>
      <Svg width={art.w} height={art.h} viewBox={art.vb.join(' ')}>
        <Shapes shapes={shapes} />
      </Svg>
    </Animated.View>
  )
}

/**
 * A drawing's notes on a board the size of the drawing (so it can take a
 * part's style and move with it). `part` picks the notes that ride with that
 * part; none, the ones that ride with nothing. They come in one by one, after
 * the drawing. `upright` turns the labels back so a leaning part keeps its
 * words level.
 */
function Notes({ art, kind, part, enter, style, upright }: {
  art: Art; kind: StageAudience; part?: string; enter: Animated.Value; style?: any
  upright?: Animated.AnimatedInterpolation<string>
}) {
  useTheme()
  const tint = useTint()
  if (!art.notes) return null
  const all = NOTES[kind]
  const mine = all.filter((n) => n.part === part)
  if (!mine.length) return null
  const ink = tint('#564439')
  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]}>
      {mine.map((n) => {
        const i = all.indexOf(n)
        const ax = (n.x - art.vb[0]) * art.k, ay = (n.y - art.vb[1]) * art.k
        const tx = (n.to - art.vb[0]) * art.k
        const right = tx > ax
        const start = 0.6 + i * 0.08
        const on = between(enter, start, start + 0.12, 0, 1)
        return (
          <Animated.View key={n.text} style={[StyleSheet.absoluteFill, { opacity: on }]}>
            <View style={[st.line, { left: Math.min(ax, tx), width: Math.abs(tx - ax), top: ay - 0.5, backgroundColor: ink }]} />
            <View style={[st.dot, { left: ax - 3.5, top: ay - 3.5, backgroundColor: ink, borderColor: Colors.bgCard }]} />
            <Animated.View style={[
              st.slot, right ? { left: tx, alignItems: 'flex-start' } : { right: art.w - tx, alignItems: 'flex-end' },
              { top: ay - NOTE_H / 2, transform: [{ translateX: on.interpolate({ inputRange: [0, 1], outputRange: [right ? -8 : 8, 0] }) }] },
            ]}>
              <Animated.View style={[st.note, upright && { transform: [{ rotate: upright }] }]}>
                <Text style={st.noteText} numberOfLines={1}>{n.text}</Text>
              </Animated.View>
            </Animated.View>
          </Animated.View>
        )
      })}
    </Animated.View>
  )
}

const st = themed(() => StyleSheet.create({
  line: { position: 'absolute', height: 1, opacity: 0.45 },
  dot: { position: 'absolute', width: 7, height: 7, borderRadius: 4, borderWidth: 1.5 },
  slot: { position: 'absolute', width: NOTE_W, height: NOTE_H, justifyContent: 'center' },
  note: {
    height: NOTE_H, paddingHorizontal: 11, borderRadius: NOTE_H / 2, justifyContent: 'center',
    backgroundColor: Colors.bgCard, borderWidth: 1, borderColor: Colors.borderSubtle,
  },
  noteText: { ...Typography.caption, ...Weight.medium, color: Colors.text },
}))

/** The middle of a four-point star path (its points are all x,y pairs). */
function starCentre(d: string): [number, number] {
  const n = (d.match(/-?\d*\.?\d+/g) ?? []).map(Number)
  const xs = n.filter((_, i) => i % 2 === 0), ys = n.filter((_, i) => i % 2 === 1)
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
}

/** The Q's stars in a drawing, each twinkling in its own time. */
function Sparkles({ art, shapes, reduced }: { art: Art; shapes: ArtShape[] | undefined; reduced: boolean }) {
  return <>{(shapes ?? []).map((s, i) => <Twinkle key={i} art={art} shape={s} phase={(i * 0.37) % 1} reduced={reduced} />)}</>
}

function Twinkle({ art, shape, phase, reduced }: { art: Art; shape: ArtShape; phase: number; reduced: boolean }) {
  const loop = useLoop(2600, !reduced)
  const w = wave(loop, phase)
  const [cx, cy] = useMemo(() => starCentre(String(shape.attrs.d)), [shape])
  return (
    <Piece art={art} shapes={[shape]} style={{
      transformOrigin: origin(art, cx, cy),
      opacity: reduced ? 0.9 : w.interpolate({ inputRange: [-1, 1], outputRange: [0.35, 1] }),
      transform: [{ scale: reduced ? 1 : w.interpolate({ inputRange: [-1, 1], outputRange: [0.7, 1.12] }) }],
    }} />
  )
}

// ─── Personal: the dress form leans with the mouse ───────────────────────────
// It leans about its base (between the wheels).
const FORM_BASE = { x: 1834, y: 4500 }

function Personal({ art, scene, px, layer, reduced, enter }: DrawingProps) {
  const idle = useLoop(7000, !reduced)
  const tilt = mix(px, 2.6, wave(idle), reduced ? 0 : 0.8)
  const lean = deg(tilt)
  const leanStyle = { transformOrigin: origin(art, FORM_BASE.x, FORM_BASE.y), transform: [{ rotate: lean }] }
  const { ground, form, sparkles } = scene.parts
  return (
    <>
      <Animated.View style={layer(6, 0, 0.5)}><Piece art={art} shapes={ground} /></Animated.View>
      <Animated.View style={layer(18, 0.1, 0.7)}>
        <Piece art={art} shapes={form} style={leanStyle} />
        {/* The notes lean with the form; their words stay level. */}
        <Notes art={art} kind="personal" enter={enter} style={leanStyle} upright={deg(Animated.multiply(tilt, -1))} />
      </Animated.View>
      <Animated.View style={layer(34, 0.45, 1)}><Sparkles art={art} shapes={sparkles} reduced={reduced} /></Animated.View>
    </>
  )
}

// ─── Store: the rail of garments ─────────────────────────────────────────────
// Each garment swings from its hook on the rail (y 874).
const RAIL_Y = 874
const GARMENTS = [
  { part: 'garment1', x: 1133, amp: 2.4, phase: 0 },
  { part: 'garment2', x: 1679.5, amp: 3.0, phase: 0.2 },
  { part: 'garment3', x: 2214.5, amp: 2.2, phase: 0.45 },
  { part: 'garment4', x: 2771.5, amp: 3.2, phase: 0.65 },
  { part: 'garment5', x: 3299.5, amp: 2.6, phase: 0.85 },
]

function Store({ art, scene, px, layer, reduced, enter }: DrawingProps) {
  const idle = useLoop(5200, !reduced)
  const { ground, rail, sparkles } = scene.parts
  const swings = GARMENTS.map((g, i) => {
    const swing = deg(mix(px, g.amp, wave(idle, g.phase), reduced ? 0 : 1.0))
    // Hung on the rail one after another as the scene comes in.
    const on = between(enter, 0.3 + i * 0.08, 0.5 + i * 0.08, 0, 1)
    return {
      opacity: on, transformOrigin: origin(art, g.x, RAIL_Y),
      transform: [{ translateY: on.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }, { rotate: swing }],
    }
  })
  return (
    <>
      <Animated.View style={layer(6, 0, 0.5)}><Piece art={art} shapes={ground} /></Animated.View>
      <Animated.View style={layer(18, 0.1, 0.7)}>
        <Piece art={art} shapes={rail} />
        {GARMENTS.map((g, i) => (
          <Piece key={g.part} art={art} shapes={scene.parts[g.part]} style={swings[i]} />
        ))}
        {/* Each note hangs from its garment like a tag and swings with it. */}
        {GARMENTS.map((g, i) => <Notes key={g.part} art={art} kind="company" part={g.part} enter={enter} style={swings[i]} />)}
      </Animated.View>
      <Animated.View style={layer(34, 0.5, 1)}><Sparkles art={art} shapes={sparkles} reduced={reduced} /></Animated.View>
    </>
  )
}

// ─── Owner: one hub, every store ─────────────────────────────────────────────
const HUB = { x: 1989.5, y: 2677.5, r: 271.5 }
const STORE_R = 622
const STORES = [
  { part: 'storeTop', x: 1995, y: 1564 },
  { part: 'storeLeft', x: 977, y: 3260 },
  { part: 'storeRight', x: 3012, y: 3260 },
]
const FLOW_MS = 3400

/** A dot that runs from the hub's edge to a store's, again and again. */
function Flow({ art, store, loop, phase, color }: { art: Art; store: typeof STORES[number]; loop: Animated.Value; phase: number; color: string }) {
  const t = shifted(loop, phase)
  const len = Math.hypot(store.x - HUB.x, store.y - HUB.y)
  const ux = (store.x - HUB.x) / len, uy = (store.y - HUB.y) / len
  const from = at(art, HUB.x + ux * HUB.r, HUB.y + uy * HUB.r)
  const to = at(art, store.x - ux * STORE_R, store.y - uy * STORE_R)
  const d = Math.max(6, 44 * art.k)
  return (
    <Animated.View style={{
      position: 'absolute', left: -d / 2, top: -d / 2, width: d, height: d, borderRadius: d / 2, backgroundColor: color,
      opacity: t.interpolate({ inputRange: [0, 0.12, 0.82, 1], outputRange: [0, 1, 1, 0] }),
      transform: [
        { translateX: t.interpolate({ inputRange: [0, 1], outputRange: [from.x, to.x] }) },
        { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [from.y, to.y] }) },
      ],
    }} />
  )
}

/** A line that draws itself in while `draw` runs from span[0] to span[1] (web); elsewhere plain. */
function DrawLine({ shape, draw, span }: { shape: ArtShape; draw?: Animated.Value; span: [number, number] }) {
  const tint = useTint()
  const { x1, y1, x2, y2, stroke, strokeWidth } = shape.attrs as Record<string, any>
  const d = `M${x1},${y1} L${x2},${y2}`
  const len = useMemo(() => (draw ? pathLength(d) : 0), [d, draw])
  const color = tint(String(stroke))
  if (!draw || !len) return <Path d={d} stroke={color} strokeWidth={strokeWidth} />
  return (
    <AnimatedPath d={d} stroke={color} strokeWidth={strokeWidth} strokeDasharray={[len, len]}
      strokeDashoffset={draw.interpolate({ inputRange: span, outputRange: [len, 0], extrapolate: 'clamp' })} />
  )
}

function Owner({ art, scene, layer, reduced, enter }: DrawingProps) {
  const glow = useGlow()
  const flow = useLoop(FLOW_MS, !reduced)
  const bob = useLoop(6400, !reduced)
  const pulse = useLoop(3000, !reduced)
  const { ground, links, hub, sparkles } = scene.parts
  const hubC = at(art, HUB.x, HUB.y)
  const hubR = HUB.r * art.k
  const floats = STORES.map((st, i) => {
    const on = between(enter, 0.35 + i * 0.1, 0.6 + i * 0.1, 0, 1)
    return {
      opacity: on, transformOrigin: origin(art, st.x, st.y),
      transform: [
        { scale: on.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) },
        // Each store floats gently, in its own time.
        { translateY: reduced ? 0 : wave(bob, i * 0.33).interpolate({ inputRange: [-1, 1], outputRange: [-5, 5] }) },
      ],
    }
  })
  return (
    <>
      <Animated.View style={layer(6, 0, 0.5)}><Piece art={art} shapes={ground} /></Animated.View>
      {/* Lines, stores and hub move together, so the lines stay joined. */}
      <Animated.View style={layer(18, 0.05, 0.7)}>
        <View style={StyleSheet.absoluteFill}>
          <Svg width={art.w} height={art.h} viewBox={art.vb.join(' ')}>
            {(links ?? []).map((l, i) => (
              <DrawLine key={i} shape={l} draw={reduced ? undefined : enter} span={[0.1 + i * 0.08, 0.45 + i * 0.08]} />
            ))}
          </Svg>
        </View>
        {STORES.map((st, i) => <Piece key={st.part} art={art} shapes={scene.parts[st.part]} style={floats[i]} />)}
        {!reduced && (
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: between(enter, 0.8, 1, 0, 1) }]}>
            {/* A ring that breathes out from the hub */}
            <Animated.View style={{
              position: 'absolute', left: hubC.x - hubR, top: hubC.y - hubR, width: hubR * 2, height: hubR * 2,
              borderRadius: hubR, borderWidth: 1.5, borderColor: glow.accent,
              opacity: pulse.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.6, 0, 0] }),
              transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.9] }) }],
            }} />
            {STORES.map((st, i) => (
              <View key={st.part} style={StyleSheet.absoluteFill}>
                <Flow art={art} store={st} loop={flow} phase={i * 0.27} color={glow.accent} />
                <Flow art={art} store={st} loop={flow} phase={i * 0.27 + 0.5} color={glow.accent} />
              </View>
            ))}
          </Animated.View>
        )}
        <Piece art={art} shapes={hub} style={{
          opacity: between(enter, 0.15, 0.4, 0, 1),
          transformOrigin: origin(art, HUB.x, HUB.y),
          transform: [{ scale: between(enter, 0.15, 0.45, 0.85, 1) }],
        }} />
        {/* Each store's notes float with it. */}
        {STORES.map((st, i) => <Notes key={st.part} art={art} kind="owner" part={st.part} enter={enter} style={floats[i]} />)}
      </Animated.View>
      <Animated.View style={layer(34, 0.5, 1)}><Sparkles art={art} shapes={sparkles} reduced={reduced} /></Animated.View>
    </>
  )
}
