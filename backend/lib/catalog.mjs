import { readFileSync } from 'fs'
import { fileURLToPath } from 'url'
import path from 'path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Backend-owned data lives in backend/data/ (products.json + pre-generated demo try-on images).
export const PRODUCTS_PATH = path.resolve(__dirname, '../data/products.json')
export const TRYON_DIR = path.resolve(__dirname, '../data/tryon')

export function loadProducts() {
  return JSON.parse(readFileSync(PRODUCTS_PATH, 'utf-8'))
}

export function getProductById(id) {
  return loadProducts().find((p) => p.id === id)
}

/** The catalog, or null when products.json can't be read (the Style report then has no picks). */
export function catalogOrNull() {
  try {
    const products = loadProducts()
    return Array.isArray(products) && products.length ? products : null
  } catch (err) {
    console.error('[Atelier] products.json could not be read:', err?.message)
    return null
  }
}

/**
 * The catalog as prompt lines for the Style Assistant, one product per line,
 * the id first: the model copies an id from here, and nothing else is a product.
 */
export function catalogPromptLines(products) {
  return products.map((p) => [
    p.id, p.name, p.category,
    `colours: ${(p.colors ?? []).join(', ')}`,
    p.fit ? `${p.fit} fit` : null, p.fabric, (p.styleTags ?? []).join(', '),
  ].filter(Boolean).join(' | ')).map((l) => `- ${l}`).join('\n')
}

export const MAX_PICKS = 4

const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '')

/**
 * Keeps only the picks that name a real product. Everything shown comes from
 * products.json, never from the model: a pick is matched by id (or, failing
 * that, by exact name), unknown ones are dropped, a colour the product isn't
 * made in is left off, and repeats are removed. Returns the kept picks and
 * what was dropped (for the log).
 * @returns {{ picks: { id: string, name: string, category: string, color?: string, why?: string }[], dropped: string[] }}
 */
export function groundPicks(raw, products) {
  if (!Array.isArray(raw) || !products?.length) return { picks: [], dropped: [] }
  const byId = new Map(products.map((p) => [norm(p.id), p]))
  const byName = new Map(products.map((p) => [norm(p.name), p]))
  const picks = []
  const dropped = []
  const seen = new Set()
  for (const r of raw) {
    const ref = typeof r === 'string' ? r : r?.id ?? r?.name
    const p = byId.get(norm(ref)) ?? byName.get(norm(r?.name ?? ref))
    if (!p) { dropped.push(String(ref ?? '?').slice(0, 60)); continue }
    if (seen.has(p.id)) continue
    seen.add(p.id)
    const color = (p.colors ?? []).find((c) => norm(c) === norm(r?.color))
    const why = typeof r?.why === 'string' ? r.why.trim().slice(0, 200) : ''
    picks.push({ id: p.id, name: p.name, category: p.category, ...(color ? { color } : {}), ...(why ? { why } : {}) })
    if (picks.length >= MAX_PICKS) break
  }
  return { picks, dropped }
}
