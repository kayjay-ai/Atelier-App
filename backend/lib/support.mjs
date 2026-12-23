import { isMissingSchema } from './db.mjs'
import { sendEmail } from './email.mjs'

// =============================================================================
// Support tickets ("Raise a ticket" in Help & support; database/migrations/
// support-tickets.sql). The person raises one inside the app (routes/support.mjs)
// and gets a confirmation email with its number (ATL-1001). The admin portal sees
// it in support_tickets and replies through POST /api/admin/tickets/:id/reply
// (routes/admin.mjs), so the reply is emailed from here and saved with the ticket.
//
// Env: SUPPORT_TICKETS_EMAIL, the support team's inbox. It gets a notice of each
// new ticket (Reply-To: the person, so a reply from the inbox reaches them), and
// it is the Reply-To of every email the person gets, so their replies come back
// to it. Blank: no notice; the person's replies go to NOTIFY_REPLY_TO, else the sender.
// =============================================================================

export const TICKET_CATEGORIES = {
  question: 'A question',
  problem: 'Something isn’t working',
  payment: 'Payments or credits',
  account: 'My account',
  feedback: 'Feedback or an idea',
  other: 'Something else',
}
export const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed']
export const TICKET_SOURCES = ['shopper', 'store', 'owner']
// How support sees `source`: the admin portal shows 'owner' as "Company admin" too.
export const SOURCE_LABELS = { shopper: 'Shopper app', store: 'Store app', owner: 'Company admin' }

export const SUBJECT_MIN = 3
export const SUBJECT_MAX = 120
export const MESSAGE_MIN = 10
export const MESSAGE_MAX = 3000
export const REPLY_MAX = 5000

export const ticketRef = (number) => `ATL-${number}`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isTicketId = (id) => typeof id === 'string' && UUID.test(id)

const supportInbox = () => (process.env.SUPPORT_TICKETS_EMAIL || '').trim()

/** Text from the app: trimmed, line breaks kept, other control characters dropped. */
function clean(s, max) {
  if (typeof s !== 'string') return ''
  return s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, max)
}

/**
 * The ticket the app sent, checked. Body: { category, subject, message, platform?, appVersion? }.
 * @returns {{ value: object } | { error: string, field: string }}
 */
export function parseTicketInput(body) {
  const b = body || {}
  if (!Object.hasOwn(TICKET_CATEGORIES, b.category)) return { error: 'Choose what your ticket is about.', field: 'category' }
  const subject = clean(b.subject, SUBJECT_MAX).replace(/\s+/g, ' ')
  if (subject.length < SUBJECT_MIN) return { error: 'Add a short subject.', field: 'subject' }
  const message = clean(b.message, MESSAGE_MAX)
  if (message.length < MESSAGE_MIN) return { error: 'Tell us a little more, so we can help.', field: 'message' }
  const platform = typeof b.platform === 'string' && /^[a-z]{2,10}( [\w.]{1,20})?$/i.test(b.platform) ? b.platform : null
  const appVersion = typeof b.appVersion === 'string' && /^[\w.+-]{1,30}$/.test(b.appVersion) ? b.appVersion : null
  return { value: { category: b.category, subject, message, platform, appVersion } }
}

/** A row as the admin endpoints give it: the row, plus its ATL- reference. */
const withRef = (row) => (row ? { ...row, ref: ticketRef(row.number) } : row)

/**
 * Save a ticket and email the confirmation (and the team's notice).
 * `source` comes from who is calling (routes/support.mjs), never from the app.
 * @returns {Promise<{ ticket?: object, confirmationEmail?: string, error?: string, missingSchema?: boolean }>}
 */
export async function createTicket(db, { user, source, companyId = null, storeId = null, input }) {
  const { data: row, error } = await db.from('support_tickets').insert({
    user_id: user.id, email: user.email, source, company_id: companyId, store_id: storeId,
    category: input.category, subject: input.subject, message: input.message,
    platform: input.platform, app_version: input.appVersion,
  }).select('id, number, status, created_at').single()
  if (error) return { error: error.message, missingSchema: isMissingSchema(error) }

  const ref = ticketRef(row.number)
  const topic = TICKET_CATEGORIES[input.category]
  const inbox = supportInbox()

  const confirmation = await sendEmail({
    to: user.email,
    replyTo: inbox || undefined,
    subject: `We’ve got your request (${ref})`,
    body: [
      `Thanks for contacting Atelier support. Your ticket number is ${ref}.`,
      'We’ll reply to this email address. To add anything, reply to this email and keep the ticket number in the subject.',
      `Your ticket\nTopic: ${topic}\nSubject: ${input.subject}`,
      `What you wrote:\n${input.message}`,
    ].join('\n\n'),
  }).catch((err) => ({ status: 'failed', error: err?.message }))
  if (confirmation.status === 'failed') console.warn(`[Atelier] ticket ${ref} confirmation email failed:`, confirmation.error)

  const { error: markErr } = await db.from('support_tickets').update({ confirmation_email: confirmation.status }).eq('id', row.id)
  if (markErr) console.warn(`[Atelier] ticket ${ref}: couldn’t save the confirmation status:`, markErr.message)

  if (inbox) {
    const notice = await sendEmail({
      to: inbox,
      replyTo: user.email,
      subject: `[${ref}] ${input.subject}`,
      body: [
        `New support ticket ${ref} — ${topic}`,
        [
          `From: ${user.email}`,
          `Where: ${SOURCE_LABELS[source]}${storeId ? ` (store ${storeId})` : companyId ? ` (company ${companyId})` : ''}`,
          ...(input.platform ? [`Device: ${input.platform}${input.appVersion ? `, app ${input.appVersion}` : ''}`] : []),
          `Account: ${user.id}`,
        ].join('\n'),
        `Subject: ${input.subject}`,
        input.message,
        `Reply to this email to answer ${user.email} directly, or answer from the admin portal so the reply is saved with the ticket.`,
      ].join('\n\n'),
    }).catch((err) => ({ status: 'failed', error: err?.message }))
    if (notice.status === 'failed') console.warn(`[Atelier] ticket ${ref} team notice failed:`, notice.error)
  }

  console.info(`[Atelier] support ticket ${ref} (${source}/${input.category}) by ${user.id}`)
  return {
    ticket: { id: row.id, number: row.number, ref, status: row.status, createdAt: row.created_at },
    confirmationEmail: confirmation.status,
  }
}

const LIST_COLUMNS = 'id, number, email, source, company_id, store_id, category, subject, status, confirmation_email, last_reply_at, resolved_at, created_at, updated_at'

/**
 * The admin portal's ticket list, newest first. Filters: status, source, category.
 * @returns {Promise<{ tickets?: object[], total?: number, error?: string, missingSchema?: boolean }>}
 */
export async function listTickets(db, { status, source, category, limit = 50, offset = 0 } = {}) {
  let q = db.from('support_tickets').select(LIST_COLUMNS, { count: 'exact' })
  if (TICKET_STATUSES.includes(status)) q = q.eq('status', status)
  if (TICKET_SOURCES.includes(source)) q = q.eq('source', source)
  if (Object.hasOwn(TICKET_CATEGORIES, category)) q = q.eq('category', category)
  const n = Math.min(200, Math.max(1, Math.floor(Number(limit)) || 50))
  const from = Math.max(0, Math.floor(Number(offset)) || 0)
  const { data, count, error } = await q.order('created_at', { ascending: false }).range(from, from + n - 1)
  if (error) return { error: error.message, missingSchema: isMissingSchema(error) }
  return { tickets: (data ?? []).map(withRef), total: count ?? null }
}

/** One ticket with its replies (oldest first), or { ticket: null }. */
export async function getTicket(db, id) {
  const { data: ticket, error } = await db.from('support_tickets').select('*').eq('id', id).maybeSingle()
  if (error) return { error: error.message, missingSchema: isMissingSchema(error) }
  if (!ticket) return { ticket: null }
  const { data: messages, error: msgErr } = await db.from('support_ticket_messages')
    .select('id, author, sent_by, body, email_status, created_at').eq('ticket_id', id).order('created_at', { ascending: true })
  if (msgErr) return { error: msgErr.message, missingSchema: isMissingSchema(msgErr) }
  return { ticket: withRef(ticket), messages: messages ?? [] }
}

/** The columns a status change sets (resolved_at follows the status). */
function statusPatch(status) {
  const now = new Date().toISOString()
  return { status, updated_at: now, resolved_at: status === 'resolved' || status === 'closed' ? now : null }
}

/** Change a ticket's status. @returns {Promise<{ ticket?: object|null, error?: string, missingSchema?: boolean }>} */
export async function setTicketStatus(db, id, status) {
  const { data, error } = await db.from('support_tickets').update(statusPatch(status)).eq('id', id).select(LIST_COLUMNS).maybeSingle()
  if (error) return { error: error.message, missingSchema: isMissingSchema(error) }
  return { ticket: withRef(data) }
}

/**
 * Email support's reply to the person, then save it with the ticket. Nothing is
 * saved when the email didn't go out, so trying again never makes a duplicate.
 * `status` (default: in_progress, unless the ticket is already resolved or closed).
 * @returns {Promise<{ ticket?: object|null, message?: object, emailStatus?: string, error?: string, missingSchema?: boolean }>}
 */
export async function replyToTicket(db, id, { message, sentBy = null, status }) {
  const found = await getTicket(db, id)
  if (found.error || !found.ticket) return found
  const t = found.ticket
  const next = TICKET_STATUSES.includes(status) ? status : (t.status === 'open' ? 'in_progress' : t.status)

  const sent = await sendEmail({
    to: t.email,
    replyTo: supportInbox() || undefined,
    subject: `Re: ${t.subject} [${t.ref}]`,
    body: [
      message,
      next === 'resolved' || next === 'closed'
        ? `We’ve marked ticket ${t.ref} as resolved. If you still need help, reply to this email and we’ll pick it up again.`
        : `Ticket ${t.ref}. To add anything, reply to this email.`,
    ].join('\n\n'),
  }).catch((err) => ({ status: 'failed', error: err?.message }))
  if (sent.status !== 'sent') return { emailStatus: sent.status, error: sent.error || 'the reply email was not sent' }

  const { data: saved, error: saveErr } = await db.from('support_ticket_messages').insert({
    ticket_id: id, author: 'support', sent_by: sentBy, body: message, email_status: sent.status,
  }).select('id, author, sent_by, body, email_status, created_at').single()
  // The email is out: report a failed save, but as sent (the portal must not send it again).
  if (saveErr) console.error(`[Atelier] ticket ${t.ref}: reply emailed but not saved:`, saveErr.message)

  const now = new Date().toISOString()
  const patch = next === t.status ? { updated_at: now } : statusPatch(next)
  const { data: updated, error: updErr } = await db.from('support_tickets')
    .update({ ...patch, last_reply_at: now }).eq('id', id).select(LIST_COLUMNS).maybeSingle()
  if (updErr) console.error(`[Atelier] ticket ${t.ref}: reply emailed but the ticket wasn’t updated:`, updErr.message)

  return { ticket: withRef(updated) ?? t, message: saved ?? null, emailStatus: sent.status, saved: !saveErr }
}
