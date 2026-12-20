import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { View, Animated, Easing, Platform, StyleSheet, type LayoutChangeEvent } from 'react-native'
import Svg, { Path, Circle, Ellipse, Rect, Line, Defs, RadialGradient, Stop, type PathProps } from 'react-native-svg'
import { Colors, useTheme } from '../lib/theme'
import { useReducedMotion } from '../lib/ui'
import { STAGE_ART, type ArtScene, type ArtShape } from './stageArt'

// The left half of the sign-in pages on a computer: an illustration for who
// is signing in, that leans with the mouse.
//   personal  the dress form on its stand: try it on, find your size
//   company   a rail of garments that sway as the mouse passes: the store's own app
//   owner     one hub (the Q's star) linked to every store, with credits and
//             news flowing out along the lines: every store in one view
// The drawings are the designer's (docs/design/stage/*.svg), split into the
// parts that move by scripts/stage-art.mjs (components/stageArt.ts). They sit
// in the middle of the stage. Layers move by different amounts (depth) and a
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
type Art = { left: number; top: number; w: number; h: number; k: number; vb: ViewBox }

const SCENE_OF: Record<StageAudience, keyof typeof STAGE_ART> = { personal: 'personal', company: 'store', owner: 'owner' }

// The band the drawing fits in, between the lockup (top) and the words (bottom).
const BAND_TOP = 150
const BAND_BOTTOM = 200
const MAX_HEIGHT = 780 // past this the drawing gets heavy on very tall screens

function fit(box: { w: number; h: number }, vb: ViewBox): Art {
  const band = Math.max(220, box.h - BAND_TOP - BAND_BOTTOM)
  const k = Math.min(band / vb[3], (box.w - 64) / vb[2], MAX_HEIGHT / vb[3])
  const w = vb[2] * k, h = vb[3] * k
  // In the middle of the stage, and of the band.
  return { left: (box.w - w) / 2, top: BAND_TOP + (band - h) / 2, w, h, k, vb }
}

/** A point of the drawing as a transform origin ("x% y%") on its board. */
const origin = (art: Art, x: number, y: number) =>
  `${((x - art.vb[0]) / art.vb[2]) * 100}% ${((y - art.vb[1]) / art.vb[3]) * 100}%`

/** A point of the drawing in px on its board. */
const at = (art: Art, x: number, y: number) => ({ x: (x - art.vb[0]) * art.k, y: (y - art.vb[1]) * art.k })

export function AuthStage({ audience }: { audience: StageAudience }) {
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

  const art = box ? fit(box, STAGE_ART[SCENE_OF[current]].viewBox) : null
  return (
    <View ref={ref} onLayout={onLayout} pointerEvents="none" style={StyleSheet.absoluteFill}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {box && art && (
        <>
          <Light px={px} py={py} w={box.w} h={box.h} color={glow.light} cx={art.left + art.w / 2} cy={art.top + art.h / 2} />
          {leaving && <Scene key={`out-${leaving}`} kind={leaving} box={box} px={px} py={py} reduced={reduced} leaving />}
          <Scene key={current} kind={current} box={box} px={px} py={py} reduced={reduced} />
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
function Scene({ kind, box, px, py, reduced, leaving }: {
  kind: StageAudience; box: { w: number; h: number }; px: Animated.Value; py: Animated.Value; reduced: boolean; leaving?: boolean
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
  const art = fit(box, scene.viewBox)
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

function Personal({ art, scene, px, layer, reduced }: DrawingProps) {
  const idle = useLoop(7000, !reduced)
  const lean = deg(mix(px, 2.6, wave(idle), reduced ? 0 : 0.8))
  const { ground, form, sparkles } = scene.parts
  return (
    <>
      <Animated.View style={layer(6, 0, 0.5)}><Piece art={art} shapes={ground} /></Animated.View>
      <Animated.View style={layer(18, 0.1, 0.7)}>
        <Piece art={art} shapes={form} style={{ transformOrigin: origin(art, FORM_BASE.x, FORM_BASE.y), transform: [{ rotate: lean }] }} />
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
  return (
    <>
      <Animated.View style={layer(6, 0, 0.5)}><Piece art={art} shapes={ground} /></Animated.View>
      <Animated.View style={layer(18, 0.1, 0.7)}>
        <Piece art={art} shapes={rail} />
        {GARMENTS.map((g, i) => {
          const swing = deg(mix(px, g.amp, wave(idle, g.phase), reduced ? 0 : 1.0))
          // Hung on the rail one after another as the scene comes in.
          const on = between(enter, 0.3 + i * 0.08, 0.5 + i * 0.08, 0, 1)
          return (
            <Piece key={g.part} art={art} shapes={scene.parts[g.part]} style={{
              opacity: on, transformOrigin: origin(art, g.x, RAIL_Y),
              transform: [{ translateY: on.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }, { rotate: swing }],
            }} />
          )
        })}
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
        {STORES.map((st, i) => {
          const on = between(enter, 0.35 + i * 0.1, 0.6 + i * 0.1, 0, 1)
          return (
            <Piece key={st.part} art={art} shapes={scene.parts[st.part]} style={{
              opacity: on, transformOrigin: origin(art, st.x, st.y),
              transform: [
                { scale: on.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) },
                // Each store floats gently, in its own time.
                { translateY: reduced ? 0 : wave(bob, i * 0.33).interpolate({ inputRange: [-1, 1], outputRange: [-5, 5] }) },
              ],
            }} />
          )
        })}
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
      </Animated.View>
      <Animated.View style={layer(34, 0.5, 1)}><Sparkles art={art} shapes={sparkles} reduced={reduced} /></Animated.View>
    </>
  )
}
