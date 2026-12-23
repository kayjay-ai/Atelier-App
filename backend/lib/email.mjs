import { lookup } from 'node:dns/promises'
import nodemailer from 'nodemailer'

// =============================================================================
// Transactional email. Two senders, tried in this order:
//   1. Resend (RESEND_API_KEY + NOTIFY_FROM_EMAIL): used once NOTIFY_FROM_EMAIL
//      is an address on a domain verified in Resend. Until then leave
//      NOTIFY_FROM_EMAIL blank: Resend only delivers to its own account owner.
//   2. SMTP (SMTP_USER + SMTP_PASS; Gmail by default): sends from SMTP_USER.
// When the first fails, the second is tried. With neither set nothing is sent
// and the result says 'skipped'; outside production (NODE_ENV !== 'production')
// a skipped email is printed to the server log for local testing.
// =============================================================================

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

const fromName = () => (process.env.EMAIL_FROM_NAME || 'Atelier').replace(/["<>\r\n]/g, '').trim() || 'Atelier'
const resendReady = () => !!(process.env.RESEND_API_KEY && process.env.NOTIFY_FROM_EMAIL)
const smtpReady = () => !!(process.env.SMTP_USER && process.env.SMTP_PASS)

/** True when at least one sender is set up. */
export function emailConfigured() {
  return resendReady() || smtpReady()
}

/** The senders that are set up, in the order they're tried. */
export function emailProviders() {
  return [resendReady() && 'resend', smtpReady() && 'smtp'].filter(Boolean)
}

/** "Atelier <a@b.com>", unless the setting already carries a name. */
function withName(address) {
  return /</.test(address) ? address : `${fromName()} <${address}>`
}

// ── Message ──────────────────────────────────────────────────────────────────

/**
 * The email in plain text and in a simple branded HTML layout (inline styles:
 * email clients ignore stylesheets).
 */
export function renderEmail({ subject, body, link, code }) {
  const paragraphs = String(body ?? '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  const text = [
    ...(code ? [`Your code: ${code}`] : []),
    ...paragraphs,
    ...(link?.url ? [`${link.label}: ${link.url}`] : []),
    '— Atelier',
  ].join('\n\n')

  const p = (s) => `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:#423D3A">${escapeHtml(s).replace(/\n/g, '<br>')}</p>`
  const codeBlock = code
    ? `<div style="margin:0 0 24px;padding:18px 0;background:#F2EFE8;border-radius:12px;text-align:center;font-size:32px;line-height:36px;letter-spacing:10px;font-weight:600;color:#2A2725;font-family:'Courier New',monospace">${escapeHtml(code)}</div>`
    : ''
  const button = link?.url
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px"><tr><td style="border-radius:999px;background:#423D3A">` +
      `<a href="${escapeHtml(link.url)}" style="display:inline-block;padding:13px 28px;font-size:15px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:999px">${escapeHtml(link.label)}</a>` +
      `</td></tr></table>` +
      `<p style="margin:0 0 16px;font-size:12px;line-height:18px;color:#6F6865">Or paste this link into your browser:<br><span style="word-break:break-all">${escapeHtml(link.url)}</span></p>`
    : ''
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject ?? '')}</title></head>` +
    `<body style="margin:0;padding:0;background:#FAF8F5;font-family:Helvetica,Arial,sans-serif">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAF8F5"><tr><td align="center" style="padding:32px 16px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">` +
    `<tr><td style="padding:0 4px 20px;color:#423D3A">` +
      `<div style="font-family:Helvetica,Arial,sans-serif;font-size:11px;line-height:14px;letter-spacing:4px">NEXOQUASAR</div>` +
      `<div style="font-family:Georgia,'Times New Roman',serif;font-size:26px;line-height:32px;letter-spacing:4px">ATELIER</div>` +
      `</td></tr>` +
    `<tr><td style="background:#FFFFFF;border:1px solid #E5E0D8;border-radius:16px;padding:32px 28px">` +
    codeBlock + paragraphs.map(p).join('') + button +
    `</td></tr>` +
    `<tr><td style="padding:20px 4px 0;font-size:12px;line-height:18px;color:#6F6865">This email was sent by Atelier, the virtual try-on app.</td></tr>` +
    `</table></td></tr></table></body></html>`
  return { text, html }
}

// ── Quasar layout ────────────────────────────────────────────────────────────
// The NexoQuasar Atelier layout of the company welcome email: the NexoQuasar
// Q mark, a two-tone headline, a details card, numbered steps and the
// "Intelligently yours." sign-off. White page, Quasar palette (not the app's
// sand and charcoal). The mark is served by the web app at /email/nexoquasar-q.png.

const Q = {
  ink: '#16141F', body: '#3A3646', muted: '#6B6779', line: '#E4E0F0', wash: '#F6F2FE',
  purple: '#7C2AE8', indigo: '#5B5BE0', teal: '#14B8A6', green: '#22C58B',
}
const STEP_COLORS = [Q.purple, Q.indigo, Q.teal, Q.green]
const SANS = "Helvetica,Arial,sans-serif"

/**
 * An email in the NexoQuasar Atelier layout. Every string is plain text (escaped
 * here). `assetBase` is the public web app URL the logo is served from.
 * @param {{ subject: string, preheader?: string, assetBase?: string, greeting?: string,
 *   headline: string, accent?: string, paragraphs?: string[], note?: { from: string, text: string } | null,
 *   details?: { title: string, rows: { label: string, value: string, strong?: boolean }[] } | null,
 *   stepsTitle?: string, steps?: { title: string, text: string }[], link?: { url: string, label: string } | null,
 *   linkNote?: string, hint?: { lead: string, text: string } | null, footnotes?: string[], reason?: string }} m
 */
export function renderQuasarEmail(m) {
  const e = (s) => escapeHtml(s ?? '').replace(/\n/g, '<br>')
  const paragraphs = (m.paragraphs ?? []).filter(Boolean)
  const steps = m.steps ?? []
  const rows = m.details?.rows?.filter((r) => r.value) ?? []

  const text = [
    m.greeting,
    [m.headline, m.accent].filter(Boolean).join(' '),
    ...paragraphs,
    ...(m.note?.text ? [`A note from ${m.note.from}:\n“${m.note.text}”`] : []),
    ...(rows.length ? [`${m.details.title}\n` + rows.map((r) => `${r.label}: ${r.value}`).join('\n')] : []),
    ...(steps.length ? [`${m.stepsTitle ?? 'Next steps'}\n` + steps.map((s, i) => `${i + 1}. ${s.title}: ${s.text}`).join('\n')] : []),
    ...(m.link?.url ? [`${m.link.label}: ${m.link.url}`] : []),
    m.linkNote,
    ...(m.hint ? [`${m.hint.lead} ${m.hint.text}`] : []),
    ...(m.footnotes ?? []),
    'Fashion. Personalization. Intelligently yours.\nwww.quasarinnovates.com',
    m.reason,
  ].filter(Boolean).join('\n\n')

  const base = String(m.assetBase ?? '').replace(/\/$/, '')
  const logo =
    `<table role="presentation" cellpadding="0" cellspacing="0"><tr>` +
    (base ? `<td style="padding-right:12px;vertical-align:middle"><img src="${escapeHtml(base)}/email/nexoquasar-q.png" width="52" height="52" alt="" style="display:block;border:0;width:52px;height:52px"></td>` : '') +
    `<td style="vertical-align:middle;font-family:${SANS}">` +
    `<div style="font-size:11px;line-height:14px;letter-spacing:5px;color:${Q.purple}">NEXOQUASAR</div>` +
    `<div style="font-size:32px;line-height:36px;letter-spacing:7px;font-weight:300;color:${Q.purple}">ATELIER</div>` +
    `</td></tr></table>`

  const p = (s) => `<p style="margin:0 0 18px;font-size:16px;line-height:27px;color:${Q.body}">${e(s)}</p>`
  const headline =
    `<h1 style="margin:0 0 28px;font-family:'Arial Black','Helvetica Neue',Arial,sans-serif;font-weight:900;font-size:30px;line-height:38px;color:${Q.ink}">` +
    e(m.headline) + (m.accent ? `<br><span style="color:${Q.purple}">${e(m.accent)}</span>` : '') + `</h1>`
  const note = m.note?.text
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 22px"><tr>` +
      `<td style="background:${Q.wash};border-left:3px solid ${Q.purple};border-radius:0 12px 12px 0;padding:14px 18px">` +
      `<div style="font-size:11px;line-height:16px;letter-spacing:3px;font-weight:700;color:${Q.purple};text-transform:uppercase">A note from ${e(m.note.from)}</div>` +
      `<div style="margin-top:6px;font-size:15px;line-height:24px;font-style:italic;color:${Q.ink}">“${e(m.note.text)}”</div>` +
      `</td></tr></table>`
    : ''
  const details = rows.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 32px;border:1px solid ${Q.line};border-radius:16px"><tr><td style="padding:22px 28px 14px">` +
      `<div style="margin:0 0 12px;font-size:12px;line-height:16px;letter-spacing:4px;font-weight:700;color:${Q.purple};text-transform:uppercase">${e(m.details.title)}</div>` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">` +
      rows.map((r) =>
        `<tr><td width="130" style="padding:6px 12px 6px 0;vertical-align:top;font-size:15px;line-height:22px;color:${Q.body}">${e(r.label)}</td>` +
        (r.strong
          ? `<td style="padding:4px 0;vertical-align:top;font-family:'Arial Black',Arial,sans-serif;font-weight:900;font-size:20px;line-height:26px;letter-spacing:2px;color:${Q.purple}">${e(r.value)}</td>`
          : `<td style="padding:6px 0;vertical-align:top;font-size:16px;line-height:22px;color:${Q.ink};word-break:break-word">${e(r.value)}</td>`) +
        `</tr>`).join('') +
      `</table></td></tr></table>`
    : ''
  const stepList = steps.length
    ? `<div style="margin:0 0 14px;font-size:17px;line-height:24px;font-weight:700;color:${Q.ink}">${e(m.stepsTitle ?? 'Next steps')}</div>` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 28px">` +
      steps.map((s, i) => {
        const c = STEP_COLORS[i % STEP_COLORS.length]
        return `<tr><td width="46" style="padding:0 0 14px;vertical-align:top">` +
          `<div style="width:32px;height:32px;border:2px solid ${c};border-radius:50%;text-align:center;font-size:14px;line-height:32px;font-weight:700;color:${Q.ink}">${i + 1}</div></td>` +
          `<td style="padding:0 0 14px;vertical-align:top"><div style="font-size:16px;line-height:22px;font-weight:700;color:${Q.ink}">${e(s.title)}</div>` +
          `<div style="font-size:14px;line-height:21px;color:${Q.body}">${e(s.text)}</div></td></tr>`
      }).join('') +
      `</table>`
    : ''
  const button = m.link?.url
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px"><tr>` +
      `<td bgcolor="${Q.purple}" style="border-radius:999px;background:${Q.purple};background-image:linear-gradient(90deg,${Q.purple},${Q.indigo})">` +
      `<a href="${escapeHtml(m.link.url)}" style="display:inline-block;padding:15px 34px;font-size:16px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:999px">${e(m.link.label)}</a>` +
      `</td></tr></table>` +
      (m.linkNote ? `<p style="margin:0 0 10px;font-size:14px;line-height:21px;color:${Q.body}">${e(m.linkNote)}</p>` : '') +
      `<p style="margin:0 0 28px;font-size:12px;line-height:18px;color:${Q.muted}">Or paste this link into your browser:<br>` +
      `<a href="${escapeHtml(m.link.url)}" style="color:${Q.purple};word-break:break-all">${escapeHtml(m.link.url)}</a></p>`
    : ''
  const hint = m.hint
    ? `<p style="margin:0 0 28px;text-align:center;font-size:15px;line-height:24px;color:${Q.body}"><strong style="color:${Q.ink}">${e(m.hint.lead)}</strong> ${e(m.hint.text)}</p>`
    : ''
  const footnotes = (m.footnotes ?? []).filter(Boolean)
    .map((s) => `<p style="margin:0 0 12px;font-size:14px;line-height:22px;color:${Q.body}">${e(s)}</p>`).join('')
  const signOff =
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:28px 0 32px"><tr><td align="right" style="font-size:20px;line-height:30px;color:${Q.ink}">` +
    `Fashion.<br>Personalization.<br><strong style="color:${Q.purple}">Intelligently yours.</strong>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0 0 auto"><tr><td style="border:1px solid ${Q.ink};border-radius:999px">` +
    `<a href="https://www.quasarinnovates.com" style="display:inline-block;padding:12px 26px;font-size:15px;line-height:20px;color:${Q.ink};text-decoration:none">www.quasarinnovates.com</a>` +
    `</td></tr></table></td></tr></table>`
  const reason = m.reason ? `<p style="margin:0;font-size:12px;line-height:19px;color:${Q.muted}">${e(m.reason)}</p>` : ''
  const preheader = m.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${e(m.preheader)}</div>`
    : ''

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(m.subject ?? '')}</title></head>` +
    `<body style="margin:0;padding:0;background:#FFFFFF;font-family:${SANS}">` + preheader +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF"><tr><td align="center" style="padding:36px 20px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;font-family:${SANS}">` +
    `<tr><td style="padding:0 0 40px">${logo}</td></tr>` +
    `<tr><td>` +
    (m.greeting ? `<p style="margin:0 0 22px;font-size:16px;line-height:24px;color:${Q.body}">${e(m.greeting)}</p>` : '') +
    headline + paragraphs.map(p).join('') + note + details + stepList + button + hint + footnotes + signOff + reason +
    `</td></tr></table></td></tr></table></body></html>`
  return { text, html }
}

// ── Senders ──────────────────────────────────────────────────────────────────

async function viaResend({ to, subject, text, html, replyTo }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: withName(process.env.NOTIFY_FROM_EMAIL), to: [to], subject, html, text,
      ...(replyTo ? { reply_to: replyTo } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`)
}

let transport = null
let transportKey = ''
async function smtpTransport() {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com'
  const port = Number(process.env.SMTP_PORT) || 465
  // Resolve the server with the system resolver (cached by the OS): nodemailer's
  // own DNS queries can take seconds on some networks. TLS still checks `host`.
  let address = host
  try {
    address = (await lookup(host, { family: 4 })).address
  } catch {}
  const config = {
    host: address, port,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
    tls: { servername: host },
    // Gmail shows app passwords in groups of four; the spaces aren't part of it.
    auth: { user: process.env.SMTP_USER, pass: String(process.env.SMTP_PASS).replace(/\s+/g, '') },
    connectionTimeout: 15_000, dnsTimeout: 10_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  }
  const key = JSON.stringify(config)
  if (!transport || key !== transportKey) {
    transport?.close()
    transport = nodemailer.createTransport(config)
    transportKey = key
  }
  return transport
}

async function viaSmtp({ to, subject, text, html, replyTo }) {
  // Gmail only sends as the signed-in account (or an alias set up in Gmail).
  const from = process.env.SMTP_FROM || process.env.SMTP_USER
  await (await smtpTransport()).sendMail({
    from: withName(from), to, subject, text, html,
    ...(replyTo ? { replyTo } : {}),
  })
}

const SENDERS = { resend: viaResend, smtp: viaSmtp }

/** One address for a Reply-To header ("a@b.com" or "Name <a@b.com>", no line breaks), or ''. */
const ADDRESS = '[^\\s<>@,;"]+@[^\\s<>@,;"]+\\.[^\\s<>@,;"]+'
const REPLY_TO = new RegExp(`^(?:${ADDRESS}|[^<>\\r\\n,;"]*<${ADDRESS}>)$`)
function cleanAddress(a) {
  const s = String(a ?? '').trim()
  return REPLY_TO.test(s) ? s : ''
}

/**
 * Send one email. `body` is plain text (paragraphs separated by blank lines);
 * `link` adds a button under it; `code` shows a one-time code in large type.
 * `rendered` ({ text, html }, e.g. from renderQuasarEmail) replaces the default layout.
 * `replyTo` is where the recipient's reply goes (default NOTIFY_REPLY_TO, else the sender).
 * @returns {Promise<{ status: 'sent'|'failed'|'skipped', error: string|null, provider?: string }>}
 */
export async function sendEmail({ to, subject, body, link, code, rendered, replyTo }) {
  if (!to) return { status: 'skipped', error: 'recipient has no email address' }
  const reply = cleanAddress(replyTo) || cleanAddress(process.env.NOTIFY_REPLY_TO)
  const { text, html } = rendered ?? renderEmail({ subject, body, link, code })
  const providers = emailProviders()
  if (!providers.length) {
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[Atelier] (email not configured — not sent) to=${to} subject="${subject}"\n${text}`)
    }
    return { status: 'skipped', error: 'email not configured (SMTP_USER / SMTP_PASS, or RESEND_API_KEY / NOTIFY_FROM_EMAIL)' }
  }
  const errors = []
  for (const provider of providers) {
    try {
      await SENDERS[provider]({ to, subject, text, html, replyTo: reply })
      if (errors.length) console.warn(`[Atelier] email sent by ${provider} after: ${errors.join(' | ')}`)
      return { status: 'sent', error: null, provider }
    } catch (err) {
      errors.push(`${provider}: ${String(err?.message ?? err).slice(0, 300)}`)
    }
  }
  return { status: 'failed', error: errors.join(' | ') }
}
