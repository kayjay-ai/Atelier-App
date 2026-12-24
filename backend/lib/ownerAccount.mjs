import { serviceDb, isMissingSchema } from './db.mjs'
import { authAdmin } from './auth.mjs'
import { sendEmail } from './email.mjs'
import { OwnerError, audit, confirmDeleteAccountCode, endAllOwnerSessions } from './ownerAuth.mjs'
import { authUserFor, deleteStoreFolders } from './ownerStores.mjs'
import { cancelAutopay } from './autopay.mjs'
import { removeStoreLogo } from './companyLogo.mjs'

// =============================================================================
// Profile → Delete company account (database/migrations/b2b-account-deletion.sql).
// The Customer Data Protection Terms: "If the Customer deletes its account, all
// remaining credits, including top-up credits, are lost and cannot be restored
// or transferred. End-user data is then deleted ...".
//
// Confirmed with the company's name and a code emailed to the owner
// (sendDeleteAccountCode, ownerAuth.mjs). In order:
//   1. every store's automatic renewal is cancelled (no further charges);
//   2. every store's customer folders are deleted with their photos and try-ons,
//      and its own picture;
//   3. delete_b2b_company(): credits removed, stores deactivated, devices
//      signed out, invites revoked, the company marked deleted;
//   4. the store logins and the owner login are blocked and signed out.
// Payments, invoices and Terms acceptances stay (accounting records are kept
// for eight years). A failure part-way can be retried: every step is safe to repeat.
// =============================================================================

const BAN_FOREVER = '876000h' // any value but 'none' switches the login off (lib/auth.mjs)

const normName = (v) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** The name the owner must type to confirm: the company's name. */
export const confirmationNameOf = (company) => company.company_name || company.brand_name || ''

export async function deleteCompanyAccount(ctx, { code, confirmName, ip }) {
  const expected = confirmationNameOf(ctx.company)
  if (!expected || normName(confirmName) !== normName(expected)) {
    throw new OwnerError(400, 'wrong_name', `Type your company name exactly as shown (${expected}) to confirm.`, { field: 'confirmName' })
  }
  if (typeof code !== 'string' || !code) {
    throw new OwnerError(400, 'code_required', 'Enter the code we emailed you.', { field: 'code' })
  }
  const db = serviceDb()
  if (!db) throw new OwnerError(503, 'no_database', 'This isn’t available right now. Try again in a few minutes.')
  const companyId = ctx.company.company_id
  // Nothing is deleted unless the whole deletion can run (b2b-account-deletion.sql applied).
  const { error: preErr } = await db.from('b2b_companies').select('deleted_at').eq('company_id', companyId).maybeSingle()
  if (preErr) {
    if (isMissingSchema(preErr)) throw new OwnerError(503, 'not_set_up', 'Deleting your company account isn’t available yet — contact Atelier support.')
    throw preErr
  }
  await confirmDeleteAccountCode(ctx, code, ip)

  const { data: stores, error } = await db.from('b2b_stores').select('store_id, store_email').eq('company_id', companyId)
  if (error) throw error

  let folders = 0
  for (const s of stores ?? []) {
    await cancelAutopay(s.store_id, 'company account deleted')
    folders += await deleteStoreFolders(db, s.store_id)
    await removeStoreLogo(db, s.store_id)
  }

  const { data: res, error: delErr } = await db.rpc('delete_b2b_company', { p_company_id: companyId, p_by: ctx.owner.email })
  if (delErr) {
    if (isMissingSchema(delErr)) {
      throw new OwnerError(503, 'not_set_up', 'Deleting your company account isn’t available yet — contact Atelier support.')
    }
    throw delErr
  }
  if (!res?.ok) throw new OwnerError(409, res?.error ?? 'refused', 'Your company account couldn’t be deleted — contact Atelier support.')

  // Logins: the stores' and the owner's. Best effort — the company is already
  // inactive, which the API refuses for both.
  for (const s of stores ?? []) {
    if (!s.store_email) continue
    try {
      const u = await authUserFor(s.store_email)
      if (u) {
        const { error: storeBanErr } = await authAdmin.updateUserById(u.id, { ban_duration: BAN_FOREVER }) // also ends its sign-ins
        if (storeBanErr) throw storeBanErr
      }
    } catch (err) {
      console.warn(`[Atelier] blocking the login of store ${s.store_id} failed:`, err?.message)
    }
  }
  await audit({ ownerId: ctx.owner.owner_id, companyId }, 'company_deleted', null, {
    stores: res.stores, creditsRemoved: res.credits_removed, foldersDeleted: folders,
  })
  await endAllOwnerSessions(ctx)
  const { error: banErr } = await authAdmin.updateUserById(ctx.user.id, { ban_duration: BAN_FOREVER })
  if (banErr) console.warn('[Atelier] blocking the owner login failed:', banErr.message)

  console.log(`[Atelier] company ${companyId} deleted by its owner: ${res.stores} stores, ${res.credits_removed} credits removed, ${folders} folders deleted`)
  sendEmail({
    to: ctx.owner.email,
    subject: 'Your Atelier company account was deleted',
    body: `${expected}’s Atelier account was deleted, as you asked. Your stores are closed, their remaining credits were removed, ` +
      'and your customers’ photos and try-ons were deleted. We keep your payment and invoice records for eight years, as the law requires.' +
      '\n\nIf you didn’t do this, contact Atelier support right away.',
  }).catch((err) => console.warn('[Atelier] account deletion email failed:', err?.message))
  return { ok: true, stores: res.stores, creditsRemoved: res.credits_removed }
}
