// The shopper fills in what they know: every measurement is optional (at
// least one of them is needed to save).
export interface Measurements {
  heightCm?: number
  weightKg?: number
  chestIn?: number             // chest / bust
  waistIn?: number
  hipIn?: number
  usualSize?: string           // no longer asked for; still in older profiles and app versions
  fitChosen?: boolean          // the user picked a fit (Profile completeness)
  // Stored values kept for compatibility; shown as Slim / Regular / Relaxed.
  fitPreference: 'snug' | 'true-to-size' | 'relaxed'
}

export const FIT_LABELS: Record<Measurements['fitPreference'], string> = {
  snug: 'Slim',
  'true-to-size': 'Regular',
  relaxed: 'Relaxed',
}

export interface ColorSwatch {
  name: string
  hex: string
  why?: string                 // one line on why it suits / doesn't suit
}

/** "In your palette / Outside your palette" for a garment (POST /api/palette, free). */
export interface PaletteMatch extends AiFallbackFlags {
  inPalette: boolean
  garmentColor: ColorSwatch | null
  closest: ColorSwatch | null
  note: string
}

export interface Palette {
  name: string
  colors: ColorSwatch[]
}

// Every AI answer may be a stand-in (no key, rate limit, failure). The API marks
// those; read them through lib/aiOutcome.ts, never by matching their text.
export interface AiFallbackFlags {
  fallback?: boolean
  fallbackReason?: 'no_key' | 'rate_limit' | 'failed'
  retryable?: boolean           // worth retrying shortly (false: no key / a specific refusal)
}

export interface ColorAnalysisResult extends AiFallbackFlags {
  undertone: 'warm' | 'cool' | 'neutral'
  season: string
  flatteringColors: ColorSwatch[]
  avoid: ColorSwatch[]
  narrative: string
}

// 'url' = came from a product URL (size chart may be available)
// 'upload' = user uploaded a photo (no size chart → size assist N/A)
export type GarmentSource = 'url' | 'upload'

export interface CapturedGarment {
  imageBase64: string
  name?: string
  brand?: string
  price?: string
  description?: string
  sourceUrl?: string
  source?: GarmentSource
  sizeChartText?: string  // auto-extracted when source === 'url'
}

export type PurchaseType = 'per_generation' | 'pack_30' | 'pack_100'

export interface PricingOption {
  type: PurchaseType
  label: string
  blurb: string
  amountInr: number
  credits: number
  recommended?: boolean
}

export interface Membership {
  // `plan` is the single source of truth for premium — the admin portal writes
  // plan='premium' (and add_credits sets a purchase type). Premium = unlimited.
  plan: string | null          // 'premium' (admin), a purchase type, or null (free)
  isPremium?: boolean          // derived server-side: plan === 'premium'
  creditsBalance: number
  freeCreditsUsed?: boolean
  enabled?: boolean
  remaining?: number | null    // legacy mirror; null when premium (unlimited)
  // Cancel and pause (member-plan-controls.sql); missing on older servers.
  /** Paused: AI features are off; the credits left expire if still paused at creditsExpireAt. */
  paused?: boolean
  pausedAt?: string | null
  creditsExpireAt?: string | null
  /** Cancelled: buying credits is off until undone. Credits already bought stay. */
  cancelledAt?: string | null
  /**
   * The next bought credits to expire: each pack expires 90 days after it's
   * bought (member-credit-expiry.sql). Only from GET /api/membership; null when
   * nothing is due to expire. Missing on older servers.
   */
  expiring?: { credits: number; at: string } | null
}

export type MembershipAction = 'cancel' | 'undo_cancel' | 'pause' | 'resume'

export interface TryOnResult extends AiFallbackFlags {
  image?: string
  demo?: boolean
  debug?: boolean
  cached?: boolean
  paywall?: boolean
  message?: string
  membership?: Membership | null
  client?: { creditsBalance: number } | null   // B2B company pool after this call
  error?: {
    status?: number | null
    type?: string
    message?: string
  }
}

export interface SizeResult extends AiFallbackFlags {
  size: string
  confidence: 'high' | 'medium' | 'low'
  explanation: string
  caveat?: string
  detected?: {
    garmentType?: string
    fabric?: string
    fit?: string
  }
}

export interface StyleResult extends AiFallbackFlags {
  archetype: string
  narrative: string
  palettes: Palette[]
  silhouettes: string[]
  silhouettesToAvoid?: string[]
  necklines?: string[]
  lengths?: string[]
  patterns?: string[]
  outfits?: { name: string; pieces: string }[]
  /** Catalog products for this client; the server keeps only real ones (empty on older reports). */
  picks: StylePick[]
}

/** One product the Style Assistant picked: name and category come from the catalog, not the model. */
export interface StylePick {
  id: string
  name: string
  category: string
  /** One of the colours the product is made in, when the stylist named one. */
  color?: string
  why?: string
}

/** The saved "Style me" report (profiles.style_profile). */
export interface StyleReport {
  color: ColorAnalysisResult
  style: StyleResult
  createdAt: string
  /** Which photo it was read from (photoKeyOf); absent on older reports. */
  photoKey?: string
}

export interface VerdictResult extends AiFallbackFlags {
  call: 'Yes' | 'Maybe' | 'Skip'
  verdict: string
  whyItWorks: string
  theCatch: string
  wearItWith: string
}

export interface GarmentCheck {
  id: string
  createdAt: string
  garment: CapturedGarment
  tryOnResult?: TryOnResult
  sizeResult?: SizeResult
  verdictResult?: VerdictResult
}

// ─── B2B (in-store iPad) ─────────────────────────────────────────────────────

export type AccountType = 'b2b_company' | 'b2c_customer'
export type ClientFeature = 'tryon' | 'style' | 'size'
export type ClientStatus = 'active' | 'trial' | 'suspended' | 'revoked'

export interface Plan {
  id: string
  name: string
  priceInr: number
  cycle: 'monthly' | 'annual'
  creditsIncluded: number
  topupPriceInr: number | null
  /** On sale (b2b_plans.active). A store can stay on a retired plan. */
  active: boolean
}

export interface Store {
  id: string
  name: string
  city: string | null
  address: string | null
}

// The signed-in STORE (b2b_stores row + its company). id = store_id.
export interface Client {
  id: string
  companyName: string
  storeName: string
  /** The picture to show: the store's own, else its company's logo. */
  logoUrl: string | null
  /** Whether that is the store's own picture. Unset when the server can't keep one yet: don't offer it. */
  ownLogo?: boolean
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  gstin: string | null
  billingAddress: string | null
  planId: string | null
  creditsBalance: number      // total = plan credits + top-up credits
  /** What can be spent now (plan credits of an ended cycle excluded), from the database. */
  usableCredits?: number
  status: ClientStatus
  trialEndsAt: string | null
  renewalAt: string | null
  /** Paused by the store or its owner: plan credits can't be spent; top-up credits can (store-pause-plan-credits.sql). */
  paused?: boolean
  /** Set when the plan is cancelled: it ends at renewalAt, with no grace days. */
  planCancelledAt?: string | null
  /** Credits set aside for the end of the cycle that are locked right now. */
  reservedCredits?: number
}

export type Account =
  | { type: 'b2c_customer' }
  | {
      type: 'b2b_company'
      role: 'admin' | 'staff'
      client: Client
      plan: Plan | null
      plans: Plan[]
      stores: Store[]
      features: Record<ClientFeature, boolean>
    }

// Staff-entered measurements for a walk-in customer (spec §2.3 — fit is slim/regular/relaxed).
export interface CustomerMeasurements {
  heightCm: number
  weightKg: number
  chestIn: number
  waistIn: number
  hipIn: number
  fitPreference: 'slim' | 'regular' | 'relaxed'
}

export interface CustomerFolder {
  id: string
  customerName: string
  phone: string | null
  measurements: CustomerMeasurements | null
  photoPath: string | null
  photoUrl: string | null      // signed URL for display
  tryonCount: number
  createdAt: string
  expiresAt: string
}

export interface CustomerTryOn {
  id: string
  folderId: string
  garmentName: string | null
  garmentUrl: string | null
  resultUrl: string | null
  sizeResult: SizeResult | null
  createdAt: string
}

export interface SafetyResult {
  safe: boolean
  reason?: string  // human-readable if blocked
}
