import dns from 'dns'
import http from 'http'
import https from 'https'
import net from 'net'
import zlib from 'zlib'

// =============================================================================
// fetch() for user-supplied URLs (/api/garment/from-url, a try-on garment URL).
// Refuses anything that isn't a public http(s) address: localhost, private
// ranges, link-local (cloud metadata at 169.254.169.254), and the same
// addresses written as IPv6 (::ffff:127.0.0.1, NAT64, 6to4). Guarantees:
//   • the address checked is the address connected to (the lookup runs inside
//     the connection), so a DNS answer that changes between check and connect
//     (DNS rebinding) can't reach the server's own network;
//   • every redirect hop is checked again (at most 4);
//   • the whole exchange, body included, has a deadline and a size cap, so a
//     huge or never-ending response can't tie the server up.
// Returns a standard Response with the body already read (at most maxBytes).
// =============================================================================

export class UnsafeUrlError extends Error {}

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_BYTES = 15 * 1024 * 1024
const MAX_REDIRECTS = 4

function isPrivateIPv4(ip) {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true // unparseable: refuse
  const [a, b] = parts
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)    // carrier-grade NAT
    || (a === 169 && b === 254)              // link-local / cloud metadata
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)                // IETF protocol assignments, TEST-NET-1
    || (a === 192 && b === 88 && parts[2] === 99) // 6to4 relay
    || (a === 198 && (b === 18 || b === 19)) // benchmarking
    || (a === 198 && b === 51 && parts[2] === 100) // TEST-NET-2
    || (a === 203 && b === 0 && parts[2] === 113)  // TEST-NET-3
    || a >= 224                              // multicast + reserved + broadcast
}

/** The 8 groups of an IPv6 address as numbers, or null when it isn't one. */
function ipv6Groups(ip) {
  let s = ip.toLowerCase().replace(/%.*$/, '') // drop a zone id (fe80::1%eth0)
  // A trailing dotted IPv4 (::ffff:1.2.3.4) becomes two hex groups.
  const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (dotted) {
    const p = dotted[2].split('.').map(Number)
    if (p.some((n) => n > 255)) return null
    s = `${dotted[1]}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0
  if (fill < 0) return null
  const groups = [...head, ...Array(fill).fill('0'), ...tail]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  return groups.map((g) => parseInt(g, 16))
}

const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`

function isPrivateIPv6(ip) {
  const g = ipv6Groups(ip)
  if (!g) return true // unparseable: refuse
  const zeros = (from, to) => g.slice(from, to).every((x) => x === 0)
  if (zeros(0, 8)) return true                                   // ::
  if (zeros(0, 7) && g[7] === 1) return true                     // ::1
  if (zeros(0, 5) && g[5] === 0xffff) return isPrivateIPv4(v4From(g[6], g[7])) // ::ffff:a.b.c.d (IPv4-mapped)
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return isPrivateIPv4(v4From(g[6], g[7])) // ::ffff:0:a.b.c.d
  if (zeros(0, 6)) return isPrivateIPv4(v4From(g[6], g[7]))      // ::a.b.c.d (IPv4-compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b) return true              // 64:ff9b::/96 and /48 (NAT64) — never needed for a product page
  if (g[0] === 0x2002) return isPrivateIPv4(v4From(g[1], g[2]))  // 6to4 carries an IPv4 address
  if (g[0] === 0x2001 && g[1] === 0) return true                 // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true             // documentation
  if (g[0] === 0x100 && zeros(1, 4)) return true                 // discard prefix 100::/64
  if ((g[0] & 0xfe00) === 0xfc00) return true                    // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true                    // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true                    // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true                    // ff00::/8 multicast
  return false
}

/** True when an IP address is not a public internet address (unparseable counts as private). */
export function isPrivateIP(ip) {
  if (net.isIPv4(ip)) return isPrivateIPv4(ip)
  if (net.isIPv6(ip)) return isPrivateIPv6(ip)
  return true
}

/** Throws UnsafeUrlError unless the URL is http(s) on a public host. Does not resolve DNS (the connection does, see below). */
export function assertPublicUrl(raw) {
  let u
  try { u = new URL(raw) } catch { throw new UnsafeUrlError('Invalid URL') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UnsafeUrlError('Only http(s) links are allowed')
  if (u.username || u.password) throw new UnsafeUrlError('Links with credentials are not allowed')
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new UnsafeUrlError('Private address')
  }
  if (net.isIP(host) && isPrivateIP(host)) throw new UnsafeUrlError('Private address')
  const port = u.port ? Number(u.port) : null
  if (port !== null && port !== 80 && port !== 443 && port < 1024) throw new UnsafeUrlError('Port not allowed')
  return u
}

/**
 * dns.lookup that refuses private answers. Used as the socket's lookup, so the
 * address checked is the address connected to.
 */
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err)
    const list = (addresses ?? []).filter((a) => a?.address)
    if (!list.length) return callback(new UnsafeUrlError('Could not resolve host'))
    if (list.some((a) => isPrivateIP(a.address))) return callback(new UnsafeUrlError('Private address'))
    if (options?.all) return callback(null, list)
    return callback(null, list[0].address, list[0].family)
  })
}

const DECODERS = {
  gzip: () => zlib.createGunzip(),
  'x-gzip': () => zlib.createGunzip(),
  deflate: () => zlib.createInflate(),
  br: () => zlib.createBrotliDecompress(),
}

/** One request, no redirects followed. Resolves { status, headers, body } with the body capped. */
function requestOnce(url, { headers, deadline, maxBytes }) {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return reject(new Error('Timed out'))
    const lib = url.protocol === 'https:' ? https : http
    let settled = false
    const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value) } }
    const req = lib.request(url, {
      method: 'GET',
      headers: { 'Accept-Encoding': 'gzip, deflate, br', ...headers },
      lookup: publicLookup,
      agent: false,
    }, (res) => {
      const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase()
      const decoder = DECODERS[encoding]?.()
      const stream = decoder ? res.pipe(decoder) : res
      const chunks = []
      let size = 0
      stream.on('data', (chunk) => {
        size += chunk.length
        if (size > maxBytes) {
          req.destroy()
          decoder?.destroy()
          return done(reject, new Error(`Response is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`))
        }
        chunks.push(chunk)
      })
      stream.on('end', () => done(resolve, { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
      stream.on('error', (err) => done(reject, err))
      res.on('error', (err) => done(reject, err))
    })
    const timer = setTimeout(() => {
      req.destroy()
      done(reject, new Error('Timed out'))
    }, remaining)
    req.on('error', (err) => done(reject, err))
    req.end()
  })
}

function toHeaders(raw) {
  const h = new Headers()
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (v === undefined) continue
    for (const one of Array.isArray(v) ? v : [v]) {
      try { h.append(k, String(one)) } catch { /* a header fetch's Headers rejects: skip it */ }
    }
  }
  return h
}

/**
 * GET a public URL, following up to 4 checked redirects.
 * @param {string} url
 * @param {{ headers?: Record<string,string>, timeoutMs?: number, maxBytes?: number }} [options]
 *   timeoutMs covers every hop and the whole body (default 10 s); maxBytes caps the body (default 15 MB).
 * @returns {Promise<Response>}
 */
export async function safeFetch(url, { headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const deadline = Date.now() + timeoutMs
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const u = assertPublicUrl(current)
    const res = await requestOnce(u, { headers, deadline, maxBytes })
    const location = res.headers.location
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(String(location), u).href
      continue
    }
    const noBody = res.status === 204 || res.status === 304 || res.status < 200
    return new Response(noBody ? null : res.body, { status: res.status < 200 || res.status > 599 ? 502 : res.status, headers: toHeaders(res.headers) })
  }
  throw new UnsafeUrlError('Too many redirects')
}

/** Lower-case host without "www." — the key used by blocked_domains. */
export function domainOf(raw) {
  try { return new URL(raw).hostname.toLowerCase().replace(/^www\./, '') } catch { return null }
}
