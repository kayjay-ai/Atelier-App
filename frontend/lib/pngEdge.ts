import { Inflate } from 'fflate'

// Does this PNG have see-through edges (a cut-out, or a picture with rounded
// corners)? Only its first row of pixels is read, so the start of the file is
// enough and a large screenshot costs nothing.

/** How much of the file firstRowSeeThrough needs: far more than one row takes up. */
export const PNG_HEAD_BYTES = 96 * 1024

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const RGBA = 6

export function firstRowSeeThrough(head: Uint8Array): boolean {
  if (head.length < 33 || SIGNATURE.some((b, i) => head[i] !== b)) return false
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const width = view.getUint32(16)
  // Android writes 8-bit RGBA whenever a picture has transparency, and RGB when it has none.
  if (head[24] !== 8 || head[25] !== RGBA || !width) return false

  const row = new Uint8Array(1 + width * 4) // the filter byte, then the pixels
  let got = 0
  const inflate = new Inflate((chunk) => {
    const take = chunk.subarray(0, row.length - got)
    row.set(take, got)
    got += take.length
  })
  try {
    let skip = 2 // the zlib header, before the compressed data itself
    for (let at = 8; at + 8 <= head.length && got < row.length;) {
      const size = view.getUint32(at)
      const type = String.fromCharCode(...head.subarray(at + 4, at + 8))
      if (type === 'IEND') break
      if (type === 'IDAT') {
        const data = head.subarray(at + 8, Math.min(at + 8 + size, head.length))
        inflate.push(data.subarray(Math.min(skip, data.length)))
        skip = Math.max(0, skip - data.length)
      }
      at += size + 12
    }
  } catch {
    return false
  }
  if (got < row.length) return false

  // Undo the row's filter for the alpha values. There is no row above the first,
  // so "up" adds nothing and "Paeth" is the pixel to the left.
  const filter = row[0]
  let left = 0
  for (let i = 4; i < row.length; i += 4) {
    const add = filter === 1 || filter === 4 ? left : filter === 3 ? left >> 1 : 0
    const alpha = (row[i] + add) & 255
    if (alpha < 250) return true
    left = alpha
  }
  return false
}
