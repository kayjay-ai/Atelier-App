// Builds components/stageArt.ts from the sign-in illustrations in
// docs/design/stage (owner.svg, personal.svg, store.svg).
//
//   node scripts/stage-art.mjs           write components/stageArt.ts
//   node scripts/stage-art.mjs --list    print every shape and the part it went to
//
// Each drawing is split into the parts that move on their own (a store, the
// hub, one garment, a sparkle…), so components/AuthStage.tsx can animate them.
// A shape goes to a part by where it sits; OVERRIDES fixes the few that sit
// between two parts. After a designer changes an SVG, run with --list, check
// the parts, then write.

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const SRC = join(here, '..', '..', 'docs', 'design', 'stage')
const OUT = join(here, '..', 'components', 'stageArt.ts')
const list = process.argv.includes('--list')

// ── Parsing (Figma exports: one self-closing element a line) ─────────────────
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
function parse(file) {
  const text = readFileSync(join(SRC, file), 'utf8')
  const els = []
  for (const m of text.matchAll(/<(path|circle|ellipse|rect|line)\s([^>]*?)\/>/g)) {
    const attrs = {}
    for (const a of m[2].matchAll(/([a-zA-Z][\w-]*)="([^"]*)"/g)) {
      const v = a[2]
      attrs[camel(a[1])] = /^-?\d+(\.\d+)?$/.test(v) && a[1] !== 'd' ? Number(v) : v
    }
    els.push({ tag: m[1], attrs })
  }
  return els
}

/** The middle of a shape (a path: the average of its points). */
function centre({ tag, attrs: a }) {
  if (tag === 'circle' || tag === 'ellipse') return [a.cx, a.cy]
  if (tag === 'rect') return [a.x + a.width / 2, a.y + a.height / 2]
  if (tag === 'line') return [(a.x1 + a.x2) / 2, (a.y1 + a.y2) / 2]
  const toks = a.d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e-?\d+)?/g)
  const pts = []
  let x = 0, y = 0, cmd = 'M', i = 0
  const num = () => Number(toks[i++])
  const arity = { M: 2, L: 2, T: 2, C: 6, S: 4, Q: 4, H: 1, V: 1, A: 7, Z: 0 }
  while (i < toks.length) {
    if (/[a-zA-Z]/.test(toks[i])) cmd = toks[i++]
    const up = cmd.toUpperCase(), rel = cmd !== up
    if (up === 'Z') continue
    const n = arity[up]
    const v = Array.from({ length: n }, num)
    if (up === 'H') x = rel ? x + v[0] : v[0]
    else if (up === 'V') y = rel ? y + v[0] : v[0]
    else {
      for (let j = 0; j < n - 1; j += 2) {
        if (up === 'A' && j < 5) continue
        const px = rel ? x + v[j] : v[j], py = rel ? y + v[j + 1] : v[j + 1]
        pts.push([px, py])
      }
      const last = pts[pts.length - 1]
      x = last[0]; y = last[1]
    }
    pts.push([x, y])
    if (up === 'M') cmd = rel ? 'l' : 'L'
  }
  const sx = pts.reduce((s, p) => s + p[0], 0), sy = pts.reduce((s, p) => s + p[1], 0)
  return [sx / pts.length, sy / pts.length]
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const nearest = (p, centres) => Object.entries(centres).sort((a, b) => dist(p, a[1]) - dist(p, b[1]))[0][0]
// The Q's four-point star: one move, eight curves, closed.
const isSparkle = (e) => e.tag === 'path' && !e.attrs.stroke && /^M[^A-Za-z]*(C[^A-Za-z]*){8}Z$/.test(e.attrs.d)

// ── The three drawings ───────────────────────────────────────────────────────
const SCENES = {
  owner: {
    file: 'owner.svg',
    viewBox: [200, 880, 3590, 3420],
    // The hub and the three stores (circle centres).
    centres: { hub: [1989.5, 2677.5], storeTop: [1995, 1564], storeLeft: [977, 3260], storeRight: [3012, 3260] },
    part(e, i, s) {
      if (e.tag === 'ellipse') return 'ground'
      // The long lines join the hub to the stores; short ones are a store's door handle.
      if (e.tag === 'line' && Math.hypot(e.attrs.x2 - e.attrs.x1, e.attrs.y2 - e.attrs.y1) > 500) return 'links'
      if (isSparkle(e)) return 'sparkles'
      return nearest(centre(e), s.centres)
    },
  },
  personal: {
    file: 'personal.svg',
    viewBox: [690, 380, 2290, 4320],
    part(e) {
      if (e.tag === 'ellipse') return 'ground'
      if (isSparkle(e)) return 'sparkles'
      return 'form'
    },
  },
  store: {
    file: 'store.svg',
    viewBox: [220, 570, 3970, 3520],
    // The five garments, by the x of their hook.
    hooks: { garment1: 1133, garment2: 1679.5, garment3: 2214.5, garment4: 2771.5, garment5: 3299.5 },
    part(e, i, s) {
      if (e.tag === 'ellipse') return 'ground'
      if (isSparkle(e)) return 'sparkles'
      if (e.attrs.fill === '#564439') return 'rail' // poles, rail, feet, finials
      const x = centre(e)[0]
      return Object.entries(s.hooks).sort((a, b) => Math.abs(x - a[1]) - Math.abs(x - b[1]))[0][0]
    },
  },
}

// Shapes that sit between two garments, by their index in the file (see --list).
const OVERRIDES = {
  store: {
    52: 'garment1', // the first garment's right sleeve fold
    80: 'garment4', // the fourth garment's left sleeve fold
  },
}

const out = {}
for (const [name, scene] of Object.entries(SCENES)) {
  const els = parse(scene.file)
  const parts = {}
  els.forEach((e, i) => {
    const part = OVERRIDES[name]?.[i] ?? scene.part(e, i, scene)
    ;(parts[part] ??= []).push(e)
    if (list) {
      const [cx, cy] = centre(e)
      console.log(`${name}#${String(i).padStart(3)}  ${part.padEnd(10)} ${e.tag.padEnd(7)} (${Math.round(cx)}, ${Math.round(cy)})  ${(e.attrs.d ?? '').slice(0, 40)}`)
    }
  })
  out[name] = { viewBox: scene.viewBox, parts }
}

if (list) process.exit(0)

const body = `// Generated by scripts/stage-art.mjs from docs/design/stage/*.svg. Don't edit by hand:
// change the SVGs, then run \`node scripts/stage-art.mjs\` in frontend/.

export type ArtShape = { tag: 'path' | 'circle' | 'ellipse' | 'rect' | 'line'; attrs: Record<string, string | number> }
export type ArtScene = { viewBox: [number, number, number, number]; parts: Record<string, ArtShape[]> }

export const STAGE_ART: Record<'owner' | 'personal' | 'store', ArtScene> = ${JSON.stringify(out)}
`
writeFileSync(OUT, body)
console.log(`Wrote ${OUT}`)
