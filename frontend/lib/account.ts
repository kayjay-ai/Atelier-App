import { create } from 'zustand'
import { auth } from './auth'
import type { Account, Client, ClientFeature, ClientStatus, Plan, Store } from './types'
import { apiCall, startStoreSession, type StoreSession } from './api'
import { ensureDeviceRegistered } from './device'
import { signOutStore } from './heartbeat'

// ─── Account type routing ─────────────────────────────────────────────────────
// The interface is decided by the DATABASE, never by the sign-in method: a login
// is a store (B2B) account iff its confirmed email is a b2b_stores.store_email.
// The API answers which (GET /api/account, backend/routes/appData.mjs) and, for
// a store, sends what the store app shows. Everyone else is B2C.

const FEATURES: ClientFeature[] = ['tryon', 'style', 'size']

function toPlan(row: any): Plan {
  return {
    id: row.id,
    name: row.name,
    priceInr: row.price_inr,
    cycle: row.cycle,
    creditsIncluded: row.credits_included,
    topupPriceInr: row.topup_price_inr ?? null,
    active: row.active !== false,
  }
}

/** The store's status and what it can spend now (the b2b_store_credits view, read by the API). */
type StoreState = {
  status: ClientStatus
  usableCredits: number
  paused?: boolean
  planCancelledAt?: string | null
  reservedCredits?: number
}

function toClient(row: any, state: StoreState): Client {
  const c = row.b2b_companies ?? {}
  const address = [row.store_address, row.city, row.state, row.pincode].filter(Boolean).join(', ')
  return {
    id: row.store_id,
    companyName: c.brand_name || c.company_name || row.store_name,
    storeName: row.store_name,
    logoUrl: row.logo_url || c.logo_url || null,
    ownLogo: row.logo_url === undefined ? undefined : !!row.logo_url,
    // The store's own manager (named in the owner's invite) and login email;
    // the company's contact only for a store set up without one.
    contactName: row.manager_name || c.primary_contact_name || null,
    contactEmail: row.store_email || c.manager_email || null,
    contactPhone: row.manager_phone || c.primary_contact || null,
    gstin: c.gstin ?? null,
    billingAddress: address || null,
    planId: row.subscription_plan ?? null,
    creditsBalance: row.credits_balance ?? 0,
    usableCredits: state.usableCredits,
    status: state.status,
    trialEndsAt: row.trial_ends_at ?? null,
    renewalAt: row.renewal_at ?? null,
    paused: state.paused ?? false,
    planCancelledAt: state.planCancelledAt ?? null,
    reservedCredits: state.reservedCredits ?? 0,
  }
}

/** Credits the store can spend right now (from the database; see storeState). */
export function usableCredits(client: Client): number {
  return client.usableCredits ?? client.creditsBalance
}

type AccountAnswer =
  | { type: 'b2c_customer' }
  | { type: 'b2b_company'; store: any; state: StoreState; plans: any[]; features: { feature: string; enabled: boolean }[]; stores: any[] }

/**
 * Is the signed-in login a store (B2B) login? The same check fetchAccount
 * routes on. Throws on a real (network/server) failure.
 */
export async function isCompanyLogin(_email?: string | null): Promise<boolean> {
  return (await apiCall<AccountAnswer>('GET', '/api/account')).type === 'b2b_company'
}

/** Resolve the signed-in user's account. Throws on a real (network/server) failure. */
export async function fetchAccount(_userId: string, _email?: string | null): Promise<Account> {
  const answer = await apiCall<AccountAnswer>('GET', '/api/account')
  if (answer.type !== 'b2b_company') return { type: 'b2c_customer' }

  const client = toClient(answer.store, answer.state)
  const plans = (answer.plans ?? []).map(toPlan)
  const features = Object.fromEntries(FEATURES.map((f) => [f, true])) as Record<ClientFeature, boolean>
  for (const r of answer.features ?? []) features[r.feature as ClientFeature] = r.enabled !== false
  const stores: Store[] = (answer.stores ?? []).map((s) => ({
    id: s.store_id, name: s.store_name, city: s.city ?? null, address: s.store_address ?? null,
  }))

  return {
    type: 'b2b_company',
    role: 'admin',
    client,
    plan: plans.find((p) => p.id === client.planId) ?? null,
    plans,
    stores,
    features,
  }
}

/** Where a signed-in user lands. Guests use the B2C app. */
export function homeFor(account: Account | null): '/store' | '/(tabs)' {
  return account?.type === 'b2b_company' ? '/store' : '/(tabs)'
}

// Admin toggle / credit changes must reach the iPad within ~1 minute (spec §5.3),
// so screens call refresh() on focus; this throttles it to one fetch per 30 s.
const REFRESH_MIN_MS = 30_000

// Company logins also register the iPad with the server (device tracking,
// remote sign-out / block, admin messages).
const isRealCompany = (a: Account | null) => a?.type === 'b2b_company'

/** Admin "Sign out remotely": end this iPad's session (final heartbeat first). */
async function applyRemoteSignOut(session: StoreSession | null): Promise<boolean> {
  if (!session?.signOut) return false
  await signOutStore()
  return true
}

// Register the tablet in b2b_devices BEFORE the server session call, so the
// server finds the same row (by device key) instead of making its own.
async function storeSession(account: Account, heartbeat: boolean): Promise<StoreSession | null> {
  if (account.type === 'b2b_company') await ensureDeviceRegistered(account.client.id).catch(() => null)
  return startStoreSession(heartbeat)
}

interface AccountState {
  userId: string | null
  email: string | null
  account: Account | null
  /** B2B only: this iPad's registration + admin message; null for B2C / offline. */
  session: StoreSession | null
  loadedAt: number
  /** Resolve for the current session (null session → cleared). */
  load: () => Promise<Account | null>
  /** Re-fetch if older than the throttle window (or always with force). */
  refresh: (force?: boolean) => Promise<void>
  /** Apply a server-reported company balance (e.g. after a try-on). */
  setCreditsBalance: (n: number) => void
  clear: () => void
  /** Hide the admin message locally (the caller also tells the server). */
  dismissNotice: () => void
}

export const useAccountStore = create<AccountState>()((set, get) => ({
  userId: null,
  email: null,
  account: null,
  session: null,
  loadedAt: 0,
  load: async () => {
    const { data } = await auth.getSession()
    const userId = data.session?.user?.id ?? null
    const email = data.session?.user?.email ?? null
    if (!userId) {
      set({ userId: null, email: null, account: null, session: null, loadedAt: 0 })
      return null
    }
    const account = await fetchAccount(userId, email)
    const session = isRealCompany(account) ? await storeSession(account, false) : null
    if (await applyRemoteSignOut(session)) {
      set({ userId: null, email: null, account: null, session: null, loadedAt: 0 })
      return null
    }
    set({ userId, email, account, session, loadedAt: Date.now() })
    return account
  },
  refresh: async (force = false) => {
    const { userId, email, loadedAt } = get()
    if (!userId) return
    if (!force && Date.now() - loadedAt < REFRESH_MIN_MS) return
    try {
      const account = await fetchAccount(userId, email)
      const session = isRealCompany(account) ? await storeSession(account, true) : null
      if (await applyRemoteSignOut(session)) return // SIGNED_OUT listener clears the store
      if (get().userId === userId) set({ account, session: session ?? get().session, loadedAt: Date.now() })
    } catch (err) {
      console.warn('[Atelier] account refresh failed:', err)
    }
  },
  setCreditsBalance: (n) => {
    const account = get().account
    if (account?.type !== 'b2b_company') return
    // The server reports the balance right after a debit, which first drops any
    // expired plan credits, so at that moment the whole balance is spendable.
    const creditsBalance = Math.max(0, n)
    set({ account: { ...account, client: { ...account.client, creditsBalance, usableCredits: creditsBalance } } })
  },
  clear: () => set({ userId: null, email: null, account: null, session: null, loadedAt: 0 }),
  dismissNotice: () => {
    const session = get().session
    if (session) set({ session: { ...session, notice: null } })
  },
}))
