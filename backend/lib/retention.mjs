import { isMissingSchema } from './db.mjs'

// =============================================================================
// System logs follow a rolling window of up to 180 days (privacy policy and
// Customer Data Protection Terms, Dec 17, 2026). The daily job
// (jobs/daily.mjs) deletes rows older than that from the log tables below.
//
// Not logs, so kept: billing and accounting records (credit ledgers, payments,
// purchases, subscriptions, plan events: eight years, per the privacy policy),
// consent and terms acceptances (the record of what was agreed), and people's
// own content (try-on history, customer folders: their own retention rules).
// Notification feeds expire by themselves (expires_at).
// =============================================================================

export const LOG_RETENTION_DAYS = 180
const DAY_MS = 86_400_000

/** The log tables and the timestamp each is aged by. */
export const LOG_TABLES = [
  { table: 'app_events', column: 'created_at' },      // lifecycle and compliance events
  { table: 'usage_events', column: 'created_at' },    // every AI call
  { table: 'notifications', column: 'sent_at' },      // emails and tablet messages sent
  { table: 'b2b_owner_audit', column: 'created_at' }, // owner portal access and actions
]

/**
 * Delete log rows older than the window. Returns { [table]: rowsDeleted | 'not set up' }.
 * Every table is tried; if any failed, throws once at the end naming them.
 */
export async function purgeOldLogs(db, { now = Date.now(), days = LOG_RETENTION_DAYS } = {}) {
  const cutoff = new Date(now - days * DAY_MS).toISOString()
  const report = {}
  const failed = []
  for (const { table, column } of LOG_TABLES) {
    const { count, error } = await db.from(table).delete({ count: 'exact' }).lt(column, cutoff)
    if (!error) report[table] = count ?? 0
    else if (isMissingSchema(error)) report[table] = 'not set up'
    else failed.push(`${table}: ${error.message}`)
  }
  if (failed.length) throw new Error(`log clean-up failed — ${failed.join('; ')}`)
  return report
}
