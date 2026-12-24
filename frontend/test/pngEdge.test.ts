import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { firstRowSeeThrough, PNG_HEAD_BYTES } from '../lib/pngEdge.ts'

// A minimal PNG: `alphaAt(x, y)`, noisy colours, each row filtered with `filter`.
function png(width: number, height: number, alphaAt: (x: number, y: number) => number, { filter = 0, colorType = 6, idat = 1 << 30 } = {}) {
  const raw = Buffer.alloc(height * (1 + width * 4))
  let noise = 7
  for (let y = 0, o = 0; y < height; y++) {
    raw[o++] = filter
    const px = Array.from({ length: width * 4 }, (_, i) => (i % 4 === 3 ? alphaAt(i >> 2, y) : (noise = (noise * 1103515245 + 12345) & 0x7fffffff) >> 16 & 255))
    // Only the first row has to be right for these tests: the row above it is all zeros.
    for (let i = 0; i < px.length; i++) {
      const left = i >= 4 ? px[i - 4] : 0
      raw[o++] = (px[i] - (filter === 1 || filter === 4 ? left : filter === 3 ? left >> 1 : 0)) & 255
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = colorType
  const z = deflateSync(raw)
  const parts = []
  for (let i = 0; i < z.length; i += idat) parts.push(chunk('IDAT', z.subarray(i, i + idat)))
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('sRGB', Buffer.from([0])), ...parts, chunk('IEND', Buffer.alloc(0))]))
}

const solid = () => 255
const rounded = (x: number) => (x < 40 || x > 1040 ? 0 : 255)

test('PNG edges: see-through corners are found, solid pictures are not, whatever the row filter', () => {
  for (const filter of [0, 1, 2, 3, 4]) {
    assert.equal(firstRowSeeThrough(png(1080, 4, rounded, { filter })), true, `filter ${filter}`)
    assert.equal(firstRowSeeThrough(png(1080, 4, solid, { filter })), false, `filter ${filter}`)
  }
})

test('PNG edges: the start of a large file is enough, also split into small chunks', () => {
  for (const [alphaAt, want] of [[rounded, true], [solid, false]] as const) {
    const big = png(4000, 60, alphaAt, { idat: 8192 })
    assert.ok(big.length > PNG_HEAD_BYTES)
    assert.equal(firstRowSeeThrough(big.subarray(0, PNG_HEAD_BYTES)), want)
  }
  assert.equal(firstRowSeeThrough(png(50, 3, () => 0, { idat: 1 })), true)
})

test('PNG edges: anything else is left alone', () => {
  assert.equal(firstRowSeeThrough(new Uint8Array()), false)
  assert.equal(firstRowSeeThrough(new Uint8Array(200).fill(255)), false)
  assert.equal(firstRowSeeThrough(png(50, 3, () => 0, { colorType: 2 })), false)
  assert.equal(firstRowSeeThrough(png(1080, 4, rounded).subarray(0, 60)), false)
})
