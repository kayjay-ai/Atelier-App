import { ReactNode, forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { View, Animated, Easing, Platform, StyleSheet, type LayoutChangeEvent } from 'react-native'
import Svg, { Path, Circle, Rect, Defs, RadialGradient, Stop, type PathProps } from 'react-native-svg'
import { Colors, useTheme } from '../lib/theme'
import { useReducedMotion } from '../lib/ui'

// The left half of the sign-in pages on a computer: a line drawing for who
// is signing in, in the palette's ink, that leans with the mouse.
//   personal  a dress form trying on one outfit after another, a tape
//             measure, the Q's star: try it on, find your size
//   company   a shop's awning over a rail of garments that sway as the mouse
//             passes: the store's own app
//   owner     one hub (the Q's star) linked to every store, with credits and
//             news flowing out along the lines: every store in one view
// The lines draw themselves in (web) as if sketched. Layers move by
// different amounts (depth), a soft sand light follows the mouse, but only while the mouse is over the stage: over the form the
// drawing eases back to the middle and waits. No pictures; everything is drawn here, so it takes the
// scheme's colours. It only draws: it never takes a click or a key.

export type StageAudience = 'personal' | 'company' | 'owner'

// Every drawing is laid out on a 400 × 440 board.
const BW = 400
const BH = 440
const INK_TOP = 40, INK_BOTTOM = 430 // where the scenes' lines begin and end, top to bottom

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
 * A line that draws itself in while `draw` runs from at[0] to at[1]; a fill
 * comes in over the second half. Without `draw` (or off the web) it's plain.
 * One stroke per path: a path with several "M" parts dashes unevenly.
 */
function DrawPath({ d, draw, at = [0, 1], fill = 'none', ...rest }:
  { d: string; draw?: Animated.Value; at?: [number, number]; fill?: string } & Omit<PathProps, 'd' | 'fill'>) {
  const len = useMemo(() => (draw ? pathLength(d) : 0), [d, draw])
  if (!draw || !len) return <Path d={d} fill={fill} {...rest} />
  const [a, b] = at
  return (
    <AnimatedPath
      d={d} fill={fill} strokeDasharray={[len, len]}
      strokeDashoffset={draw.interpolate({ inputRange: [a, b], outputRange: [len, 0], extrapolate: 'clamp' })}
      fillOpacity={fill !== 'none' ? draw.interpolate({ inputRange: [a + (b - a) * 0.5, b], outputRange: [0, 1], extrapolate: 'clamp' }) : undefined}
      {...rest}
    />
  )
}

/** A circle as a path (so it can draw itself in). */
const ring = (cx: number, cy: number, r: number) =>
  `M${cx - r},${cy} a${r},${r} 0 1,0 ${2 * r},0 a${r},${r} 0 1,0 ${-2 * r},0`

/** The Q's four-point star, centred on (x, y). */
const star = (x: number, y: number, r: number) =>
  `M${x},${y - r} Q${x},${y} ${x + r},${y} Q${x},${y} ${x},${y + r} Q${x},${y} ${x - r},${y} Q${x},${y} ${x},${y - r} Z`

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
function useInk() {
  const { dark } = useTheme()
  return {
    dark,
    ink: dark ? Colors.primary : Colors.secondary,          // the drawing's main line
    accent: dark ? Colors.primaryLight : Colors.primaryDark, // tape, stitching, stars
    soft: dark ? 'rgba(207,176,145,0.32)' : 'rgba(86,68,57,0.26)', // the backdrop's lines
    fill: dark ? Colors.bgCard : '#FFFFFF',                  // inside shapes
    glow: dark ? 'rgba(207,176,145,0.16)' : 'rgba(255,255,255,0.85)',
  }
}

// ─── Stage ───────────────────────────────────────────────────────────────────
type Art = { left: number; top: number; k: number }

export function AuthStage({ audience }: { audience: StageAudience }) {
  const ref = useRef<View>(null)
  const reduced = useReducedMotion()
  const { px, py } = usePointer(ref, !reduced)
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const c = useInk()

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

  // The drawing fills the height between the lockup (top) and the words
  // (bottom), a little right of the stage's centre, towards the middle of the
  // screen. Its lines run from about INK_TOP to INK_BOTTOM on the board, so the
  // board's empty margins may run past the band.
  let art: Art | null = null
  if (box) {
    const top = 120, bottom = box.h - 190
    // At most 2.2× (about 970px tall): past that the lines get heavy.
    const k = Math.max(0.5, Math.min((bottom - top) / (INK_BOTTOM - INK_TOP), (box.w - 24) / BW, 2.2))
    const w = BW * k
    const left = Math.max(8, Math.min(box.w * 0.57 - w / 2, box.w + 24 - w))
    art = { left, top: (top + bottom) / 2 - ((INK_TOP + INK_BOTTOM) / 2) * k, k }
  }

  return (
    <View ref={ref} onLayout={onLayout} pointerEvents="none" style={StyleSheet.absoluteFill}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {box && art && (
        <>
          <Light px={px} py={py} w={box.w} h={box.h} color={c.glow}
            cx={art.left + (BW / 2) * art.k} cy={art.top + ((INK_TOP + INK_BOTTOM) / 2) * art.k} />
          {leaving && <Scene key={`out-${leaving}`} kind={leaving} art={art} px={px} py={py} reduced={reduced} leaving />}
          <Scene key={current} kind={current} art={art} px={px} py={py} reduced={reduced} />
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

type SceneProps = { kind: StageAudience; art: Art; px: Animated.Value; py: Animated.Value; reduced: boolean; leaving?: boolean }

/** One drawing: comes in (sketched in, layer by layer), or fades out when it is replaced. */
function Scene({ kind, art, px, py, reduced, leaving }: SceneProps) {
  const enter = useRef(new Animated.Value(leaving ? 1 : 0)).current
  const out = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (leaving) {
      Animated.timing(out, { toValue: 0, duration: 420, easing: Easing.in(Easing.quad), useNativeDriver: false }).start()
    } else {
      Animated.timing(enter, { toValue: 1, duration: reduced ? 300 : 2200, delay: 60, easing: Easing.inOut(Easing.cubic), useNativeDriver: false }).start()
    }
  }, [leaving]) // eslint-disable-line react-hooks/exhaustive-deps

  const layer = (depth: number, from: number, to: number) => ({
    position: 'absolute' as const, left: art.left, top: art.top, width: BW * art.k, height: BH * art.k,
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
      <Drawing art={art} px={px} layer={layer} reduced={reduced} draw={reduced ? undefined : enter} enter={enter} />
    </Animated.View>
  )
}

type LayerStyle = (depth: number, from: number, to: number) => { transform: any[] } & object
type DrawingProps = { art: Art; px: Animated.Value; layer: LayerStyle; reduced: boolean; draw?: Animated.Value; enter: Animated.Value }

/** A board-sized SVG (the 400 × 440 drawing space) at the board's scale. */
function Board({ k, children }: { k: number; children: ReactNode }) {
  return <Svg width={BW * k} height={BH * k} viewBox={`0 0 ${BW} ${BH}`}>{children}</Svg>
}

/** An overlay the size of the board, faded by `opacity`. */
function Over({ opacity, children }: { opacity: Animated.AnimatedInterpolation<number>; children: ReactNode }) {
  return <Animated.View style={[StyleSheet.absoluteFill, { opacity }]}>{children}</Animated.View>
}

/** A twinkling star, placed on the board. */
function Sparkle({ x, y, r, k, phase, reduced, color }: { x: number; y: number; r: number; k: number; phase: number; reduced: boolean; color: string }) {
  const loop = useLoop(2600, !reduced)
  const w = wave(loop, phase)
  const size = r * 2 * k
  return (
    <Animated.View style={{
      position: 'absolute', left: (x - r) * k, top: (y - r) * k, width: size, height: size,
      opacity: reduced ? 0.9 : w.interpolate({ inputRange: [-1, 1], outputRange: [0.35, 1] }),
      transform: [
        { scale: reduced ? 1 : w.interpolate({ inputRange: [-1, 1], outputRange: [0.7, 1.12] }) },
      ],
    }}>
      <Svg width={size} height={size} viewBox={`${x - r} ${y - r} ${r * 2} ${r * 2}`}>
        <Path d={star(x, y, r)} fill={color} />
      </Svg>
    </Animated.View>
  )
}

// ─── Personal: the dress form tries things on ────────────────────────────────
const OUTFIT_MS = 12600
// The outfit changes at these points of the loop, cross-fading.
const CHANGE = [0.3, 0.633, 0.967]
const FADE = 0.05

function outfitOpacity(loop: Animated.Value, i: 0 | 1 | 2) {
  const [a, b, c] = CHANGE
  if (i === 0) return loop.interpolate({ inputRange: [0, a - FADE, a, c - FADE, c, 1], outputRange: [1, 1, 0, 0, 1, 1] })
  if (i === 1) return loop.interpolate({ inputRange: [0, a - FADE, a, b - FADE, b, 1], outputRange: [0, 0, 1, 1, 0, 0] })
  return loop.interpolate({ inputRange: [0, b - FADE, b, c - FADE, c, 1], outputRange: [0, 0, 1, 1, 0, 0] })
}

function Personal({ art, px, layer, reduced, draw, enter }: DrawingProps) {
  const c = useInk()
  const { k } = art
  const idle = useLoop(7000, !reduced)
  const outfits = useLoop(OUTFIT_MS, !reduced)
  // The form leans toward the mouse a little, and breathes.
  const lean = deg(Animated.add(Animated.multiply(px, new Animated.Value(2.6)), Animated.multiply(wave(idle), new Animated.Value(reduced ? 0 : 0.8))))
  const mid = layer(18, 0.15, 0.75)
  const dressed = between(enter, 0.62, 0.85, 0, 1)
  return (
    <>
      <Animated.View style={layer(8, 0, 0.55)}>
        <Board k={k}>
          {/* The mirror */}
          <DrawPath d="M96,428 V178 A104,104 0 0 1 304,178 V428" draw={draw} at={[0, 0.5]} stroke={c.soft} strokeWidth={1.5} />
          <DrawPath d="M112,428 V182 A88,88 0 0 1 288,182 V428" draw={draw} at={[0.08, 0.55]} stroke={c.soft} strokeWidth={1} opacity={0.6} />
          <DrawPath d="M56,430 H344" draw={draw} at={[0, 0.3]} stroke={c.soft} strokeWidth={1.2} />
        </Board>
      </Animated.View>

      <Animated.View style={{ ...mid, transformOrigin: '50% 97%', transform: [...mid.transform, { rotate: lean }] }}>
        <Board k={k}>
          {/* Stand */}
          <DrawPath d="M200,312 V394" draw={draw} at={[0.15, 0.35]} stroke={c.ink} strokeWidth={2.2} strokeLinecap="round" />
          <DrawPath d="M200,394 L162,424" draw={draw} at={[0.3, 0.42]} stroke={c.ink} strokeWidth={2} strokeLinecap="round" />
          <DrawPath d="M200,394 L238,424" draw={draw} at={[0.3, 0.42]} stroke={c.ink} strokeWidth={2} strokeLinecap="round" />
          <DrawPath d="M200,394 V428" draw={draw} at={[0.3, 0.42]} stroke={c.ink} strokeWidth={2} strokeLinecap="round" />
          {/* The form */}
          <DrawPath
            d="M186,132 C164,134 142,142 138,162 C134,186 152,210 168,236 C158,262 146,286 150,306 Q200,326 250,306 C254,286 242,262 232,236 C248,210 266,186 262,162 C258,142 236,134 214,132 Q200,128 186,132 Z"
            draw={draw} at={[0.18, 0.7]} fill={c.fill} stroke={c.ink} strokeWidth={1.8} strokeLinejoin="round"
          />
          <DrawPath d="M188,120 L186,132" draw={draw} at={[0.55, 0.62]} stroke={c.ink} strokeWidth={1.6} />
          <DrawPath d="M212,120 L214,132" draw={draw} at={[0.55, 0.62]} stroke={c.ink} strokeWidth={1.6} />
          <DrawPath d={`M184,118 a16,5 0 1,0 32,0 a16,5 0 1,0 -32,0`} draw={draw} at={[0.58, 0.7]} fill={c.fill} stroke={c.ink} strokeWidth={1.6} />
        </Board>

        <Over opacity={between(enter, 0.35, 0.45, 0, 1)}>
          <Board k={k}><Rect x={193} y={340} width={14} height={8} rx={2} fill={c.ink} /></Board>
        </Over>
        {/* Three outfits in turn: a wrap dress, a blazer, an evening gown. */}
        <Over opacity={reduced ? dressed : Animated.multiply(dressed, outfitOpacity(outfits, 0)) as any}>
          <Board k={k}>
            <Path d="M166,142 L200,196 L234,142" stroke={c.accent} strokeWidth={1.4} fill="none" strokeLinejoin="round" />
            <Path d="M168,236 Q200,246 232,236" stroke={c.accent} strokeWidth={1.6} fill="none" />
            <Path d="M232,238 Q244,252 238,268 M232,238 Q236,256 246,264" stroke={c.accent} strokeWidth={1.2} fill="none" strokeLinecap="round" />
            <Path d="M184,246 Q178,280 170,310 M216,246 Q222,280 230,310" stroke={c.accent} strokeWidth={1} fill="none" opacity={0.7} />
          </Board>
        </Over>
        {!reduced && (
          <>
            <Over opacity={Animated.multiply(dressed, outfitOpacity(outfits, 1)) as any}>
              <Board k={k}>
                <Path d="M180,133 L192,172 L200,204" stroke={c.accent} strokeWidth={1.4} fill="none" strokeLinejoin="round" />
                <Path d="M220,133 L208,172 L200,204" stroke={c.accent} strokeWidth={1.4} fill="none" strokeLinejoin="round" />
                <Path d="M192,172 L180,168 M208,172 L220,168" stroke={c.accent} strokeWidth={1.2} fill="none" />
                <Circle cx={200} cy={218} r={2.2} fill={c.accent} />
                <Circle cx={200} cy={236} r={2.2} fill={c.accent} />
                <Path d="M158,256 H178 M222,256 H242" stroke={c.accent} strokeWidth={1.2} />
                <Path d="M152,290 Q200,304 248,290" stroke={c.accent} strokeWidth={1.4} fill="none" />
              </Board>
            </Over>
            <Over opacity={Animated.multiply(dressed, outfitOpacity(outfits, 2)) as any}>
              <Board k={k}>
                <Path d="M146,170 Q173,156 200,174 Q227,156 254,170" stroke={c.accent} strokeWidth={1.5} fill="none" />
                <Path d="M168,236 Q150,300 124,376 Q200,394 276,376 Q250,300 232,236 Q200,246 168,236 Z" fill={c.fill} stroke={c.accent} strokeWidth={1.4} strokeLinejoin="round" />
                <Path d="M188,248 Q182,318 166,382 M212,248 Q218,318 234,382 M200,250 V388" stroke={c.accent} strokeWidth={1} fill="none" opacity={0.7} />
              </Board>
            </Over>
          </>
        )}

        {/* The tape measure: size guidance */}
        <Over opacity={dressed}>
          <Board k={k}>
            <Path d="M140,180 Q200,204 260,180 C270,192 266,208 258,220" stroke={c.accent} strokeWidth={2} strokeDasharray="3 5" fill="none" strokeLinecap="round" />
          </Board>
        </Over>
      </Animated.View>

      <Animated.View style={layer(34, 0.5, 1)}>
        <Sparkle x={302} y={128} r={16} k={k} phase={0} reduced={reduced} color={c.accent} />
        <Sparkle x={100} y={238} r={11} k={k} phase={0.35} reduced={reduced} color={c.accent} />
        <Sparkle x={294} y={300} r={8} k={k} phase={0.7} reduced={reduced} color={c.accent} />
        <Sparkle x={132} y={108} r={7} k={k} phase={0.5} reduced={reduced} color={c.accent} />
      </Animated.View>
    </>
  )
}

// ─── Store: the rail of garments ─────────────────────────────────────────────
// Each hanger is drawn with its hook at (0, 0), on a -40…40 × -14…146 board.
const HANGERS: { x: number; body: string; detail: string; amp: number; phase: number }[] = [
  { x: 124, amp: 3.6, phase: 0,
    body: 'M-20,22 L-27,36 L-20,40 L-19,96 H19 L20,40 L27,36 L20,22 Q0,30 -20,22 Z', detail: 'M0,28 V96' },
  { x: 162, amp: 4.4, phase: 0.2,
    body: 'M-17,22 L-13,48 L-30,124 H30 L13,48 L17,22 Q0,32 -17,22 Z', detail: 'M-13,48 Q0,53 13,48' },
  { x: 200, amp: 3.0, phase: 0.45,
    body: 'M-21,22 L-23,138 H23 L21,22 Q0,30 -21,22 Z', detail: 'M0,28 V138 M5,52 h0.1 M5,74 h0.1 M5,96 h0.1' },
  { x: 238, amp: 4.8, phase: 0.65,
    body: 'M-20,22 L-30,34 L-22,42 L-19,82 H19 L22,42 L30,34 L20,22 Q0,30 -20,22 Z', detail: 'M-10,58 H10' },
  { x: 276, amp: 4.0, phase: 0.85,
    body: 'M-15,22 L-26,108 H26 L15,22 Q0,30 -15,22 Z', detail: 'M13,34 Q22,42 29,54 M22,52 h14 v18 h-14 Z' },
]

function Hanger({ h, i, art, px, idle, reduced, enter }: {
  h: typeof HANGERS[number]; i: number; art: Art; px: Animated.Value; idle: Animated.Value; reduced: boolean; enter: Animated.Value
}) {
  const c = useInk()
  const { k } = art
  const swing = deg(Animated.add(
    Animated.multiply(px, new Animated.Value(h.amp)),
    Animated.multiply(wave(idle, h.phase), new Animated.Value(reduced ? 0 : 1.4)),
  ))
  // Hung on the rail one after another as the scene comes in.
  const on = between(enter, 0.42 + i * 0.07, 0.6 + i * 0.07, 0, 1)
  return (
    <Animated.View style={{
      position: 'absolute', left: (h.x - 40) * k, top: (168 - 14) * k, width: 80 * k, height: 160 * k,
      opacity: on, transformOrigin: '50% 8.75%',
      transform: [{ translateY: on.interpolate({ inputRange: [0, 1], outputRange: [-14 * k, 0] }) }, { rotate: swing }],
    }}>
      <Svg width={80 * k} height={160 * k} viewBox="-40 -14 80 160">
        <Path d={h.body} fill={c.fill} stroke={c.ink} strokeWidth={1.5} strokeLinejoin="round" />
        <Path d={h.detail} stroke={c.accent} strokeWidth={1.5} strokeLinecap="round" fill="none" />
        <Path d="M0,10 V0 C0,-8 8,-9 8,-3" stroke={c.ink} strokeWidth={1.5} fill="none" strokeLinecap="round" />
        <Path d="M0,10 L-20,22 H20 Z" stroke={c.ink} strokeWidth={1.4} fill="none" strokeLinejoin="round" />
      </Svg>
    </Animated.View>
  )
}

function Store({ art, px, layer, reduced, draw, enter }: DrawingProps) {
  const c = useInk()
  const { k } = art
  const idle = useLoop(5200, !reduced)
  const scallops = Array.from({ length: 8 }, () => 'a19,13 0 0 0 38,0').join(' ')
  return (
    <>
      <Animated.View style={layer(8, 0, 0.55)}>
        <Board k={k}>
          {/* The shop: awning and window */}
          <DrawPath d="M72,116 H328 Q334,116 334,122 V422 Q334,428 328,428 H72 Q66,428 66,422 V122 Q66,116 72,116 Z" draw={draw} at={[0, 0.5]} stroke={c.soft} strokeWidth={1.2} />
          <DrawPath d="M60,70 H340 L352,104 H48 Z" draw={draw} at={[0.05, 0.35]} fill={c.fill} stroke={c.soft} strokeWidth={1.4} strokeLinejoin="round" />
          <DrawPath d={`M48,104 ${scallops}`} draw={draw} at={[0.15, 0.45]} fill={c.fill} stroke={c.soft} strokeWidth={1.4} />
          {Array.from({ length: 7 }, (_, i) => (
            <DrawPath key={i} d={`M${95 + i * 35},70 L${86 + i * 38},104`} draw={draw} at={[0.3 + i * 0.02, 0.4 + i * 0.02]} stroke={c.soft} strokeWidth={1} />
          ))}
          <DrawPath d="M40,430 H360" draw={draw} at={[0, 0.3]} stroke={c.soft} strokeWidth={1.2} />
        </Board>
      </Animated.View>

      <Animated.View style={layer(18, 0.15, 0.7)}>
        <Board k={k}>
          <DrawPath d="M92,418 V168" draw={draw} at={[0.15, 0.35]} stroke={c.ink} strokeWidth={2} />
          <DrawPath d="M308,418 V168" draw={draw} at={[0.15, 0.35]} stroke={c.ink} strokeWidth={2} />
          <DrawPath d="M70,420 H114" draw={draw} at={[0.12, 0.25]} stroke={c.ink} strokeWidth={2} strokeLinecap="round" />
          <DrawPath d="M286,420 H330" draw={draw} at={[0.12, 0.25]} stroke={c.ink} strokeWidth={2} strokeLinecap="round" />
          <DrawPath d="M84,168 H316" draw={draw} at={[0.3, 0.45]} stroke={c.ink} strokeWidth={2.4} strokeLinecap="round" />
        </Board>
        {HANGERS.map((h, i) => <Hanger key={h.x} h={h} i={i} art={art} px={px} idle={idle} reduced={reduced} enter={enter} />)}
      </Animated.View>

      <Animated.View style={layer(40, 0.55, 1)}>
        <Sparkle x={330} y={140} r={12} k={k} phase={0.1} reduced={reduced} color={c.accent} />
        <Sparkle x={62} y={300} r={8} k={k} phase={0.6} reduced={reduced} color={c.accent} />
      </Animated.View>
    </>
  )
}

// ─── Owner: one hub, every store ─────────────────────────────────────────────
const HUB = { x: 200, y: 232 }
const RING = 150
const NODES = [-90, -18, 54, 126, 198].map((a) => {
  const r = (a * Math.PI) / 180
  return { x: HUB.x + RING * Math.cos(r), y: HUB.y + RING * Math.sin(r), cos: Math.cos(r), sin: Math.sin(r) }
})
const FLOW_MS = 3400

/** A little shopfront: awning, walls, door. */
const shopfront = (x: number, y: number) =>
  `M${x - 11},${y - 6} H${x + 11} L${x + 13},${y - 1} H${x - 13} Z M${x - 10},${y - 1} V${y + 10} H${x + 10} V${y - 1} M${x - 3},${y + 10} V${y + 3} H${x + 3} V${y + 10}`

function Flow({ n, art, loop, phase, color }: { n: typeof NODES[number]; art: Art; loop: Animated.Value; phase: number; color: string }) {
  const { k } = art
  const t = shifted(loop, phase)
  const from = { x: HUB.x + n.cos * 46, y: HUB.y + n.sin * 46 }
  const to = { x: n.x - n.cos * 28, y: n.y - n.sin * 28 }
  const d = 6
  return (
    <Animated.View style={{
      position: 'absolute', left: -d / 2, top: -d / 2, width: d, height: d, borderRadius: d / 2, backgroundColor: color,
      opacity: t.interpolate({ inputRange: [0, 0.12, 0.82, 1], outputRange: [0, 1, 1, 0] }),
      transform: [
        { translateX: t.interpolate({ inputRange: [0, 1], outputRange: [from.x * k, to.x * k] }) },
        { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [from.y * k, to.y * k] }) },
      ],
    }} />
  )
}

function Owner({ art, layer, reduced, draw, enter }: DrawingProps) {
  const c = useInk()
  const { k } = art
  const flow = useLoop(FLOW_MS, !reduced)
  const pulse = useLoop(3000, !reduced)
  const hubRing = 44 * k
  return (
    <>
      <Animated.View style={layer(8, 0, 0.55)}>
        <Board k={k}>
          <DrawPath d={ring(HUB.x, HUB.y, 90)} draw={draw} at={[0.05, 0.45]} stroke={c.soft} strokeWidth={1} opacity={0.6} />
          <DrawPath d={ring(HUB.x, HUB.y, 190)} draw={draw} at={[0, 0.5]} stroke={c.soft} strokeWidth={1} opacity={0.35} />
          <Circle cx={HUB.x} cy={HUB.y} r={RING} stroke={c.soft} strokeWidth={1.2} strokeDasharray="2 6" fill="none" />
        </Board>
      </Animated.View>

      <Animated.View style={layer(18, 0.15, 0.75)}>
        <Board k={k}>
          {NODES.map((n, i) => (
            <DrawPath key={`l${i}`} d={`M${HUB.x + n.cos * 44},${HUB.y + n.sin * 44} L${n.x - n.cos * 26},${n.y - n.sin * 26}`}
              draw={draw} at={[0.35 + i * 0.04, 0.55 + i * 0.04]} stroke={c.soft} strokeWidth={1.4} />
          ))}
          {NODES.map((n, i) => (
            <DrawPath key={`n${i}`} d={ring(n.x, n.y, 25)} draw={draw} at={[0.5 + i * 0.04, 0.72 + i * 0.04]} fill={c.fill} stroke={c.ink} strokeWidth={1.5} />
          ))}
          <DrawPath d={ring(HUB.x, HUB.y, 44)} draw={draw} at={[0.1, 0.4]} stroke={c.soft} strokeWidth={1.2} />
          <DrawPath d={ring(HUB.x, HUB.y, 36)} draw={draw} at={[0.15, 0.45]} fill={c.fill} stroke={c.ink} strokeWidth={1.8} />
        </Board>
        {/* The stores and the star come in once their circles are drawn */}
        <Over opacity={between(enter, 0.7, 0.92, 0, 1)}>
          <Board k={k}>
            {NODES.map((n, i) => (
              <Path key={`s${i}`} d={shopfront(n.x, n.y + 1)} stroke={c.ink} strokeWidth={1.3} fill="none" strokeLinejoin="round" />
            ))}
          </Board>
        </Over>
        <Over opacity={between(enter, 0.4, 0.6, 0, 1)}>
          <Board k={k}><Path d={star(HUB.x, HUB.y, 17)} fill={c.accent} /></Board>
        </Over>
        {!reduced && (
          <Over opacity={between(enter, 0.8, 1, 0, 1)}>
            {/* A ring that breathes out from the hub */}
            <Animated.View style={{
              position: 'absolute', left: HUB.x * k - hubRing, top: HUB.y * k - hubRing, width: hubRing * 2, height: hubRing * 2,
              borderRadius: hubRing, borderWidth: 1.2, borderColor: c.accent,
              opacity: pulse.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.55, 0, 0] }),
              transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.2] }) }],
            }} />
            {NODES.map((n, i) => (
              <View key={`f${i}`} style={StyleSheet.absoluteFill}>
                <Flow n={n} art={art} loop={flow} phase={i * 0.19} color={c.accent} />
                <Flow n={n} art={art} loop={flow} phase={i * 0.19 + 0.5} color={c.accent} />
              </View>
            ))}
          </Over>
        )}
      </Animated.View>

      <Animated.View style={layer(34, 0.5, 1)}>
        <Sparkle x={300} y={92} r={10} k={k} phase={0.2} reduced={reduced} color={c.accent} />
        <Sparkle x={92} y={410} r={8} k={k} phase={0.7} reduced={reduced} color={c.accent} />
      </Animated.View>
    </>
  )
}
