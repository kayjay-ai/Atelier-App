import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { View, Text, TouchableOpacity, Image, ScrollView, StyleSheet, Modal, useWindowDimensions } from 'react-native'
import { say } from '../../lib/wording'
import { pickImageDataUri } from '../../lib/imageInput'
import { useRouter, useFocusEffect } from 'expo-router'
import { useProfileStore, useGarmentStore, useMembershipStore, useTryOnCacheStore, tryOnCacheKey, isPremium } from '../../lib/store'
import { imageToDataUri } from '../../lib/dataUri'
import { isFallback, isRetryable } from '../../lib/aiOutcome'
import { runTryOnAttempt } from '../../lib/tryOnAttempt'
import { PurchaseOptions } from '../../lib/purchaseOptions'
import { showAlert } from '../../lib/notify'
import {
  fetchGarmentFromUrl, fetchTryOn, fetchSizeAssist,
  fetchVerdict, fetchPaletteMatch, checkGarmentSafety, postEvent,
} from '../../lib/api'
import { getCurrentUserId, saveTryOnToCloud, saveHistoryResults } from '../../lib/cloud'
import { Colors, Typography, Space, Radius, Shadow, Weight, themed, useTheme } from '../../lib/theme'
import { Card, Field, Icon, Notice, Page, PillButton, Tag, Title, hoverProps, noWidow, isTouchDevice } from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { IconDisc, MistCard, StackedCards } from '../../components/CardArt'
import { TryOnProgress, TryOnFailed } from '../../components/TryOnProgress'
import { PhotoGuide } from '../../components/PhotoGuide'
import { ReportResult } from '../../components/ReportResult'
import type { CapturedGarment, TryOnResult, SizeResult, VerdictResult, PaletteMatch } from '../../lib/types'

type Action = 'tryon' | 'size' | 'verdict'
type ActionState = 'idle' | 'loading' | 'done' | 'error'

// In-memory session flags (no local persistence) — see cloud-only note in store.ts.
let onboardingSeenThisSession = false
let profileNudgeClosedThisSession = false

// Debug mode: server stubs the paid try-on image. Client mirrors it to skip the
// credit gate and show a DEBUG label. Size & verdict still hit the real API.
const DEBUG_TRYON = process.env.EXPO_PUBLIC_DEBUG_TRYON === 'true'

const IMAGE_COPY = [
  'Reading the drape…',
  'Mapping the garment to your proportions…',
  'Setting the light…',
  'Compositing the look…',
  'Almost there…',
]
const TEXT_COPY = [
  'Looking closely…',
  'Weighing the cut against your lines…',
  'Considering the fabric…',
  'Forming a view…',
]

function useRotatingCopy(lines: string[], active: boolean, interval = 2200) {
  const [idx, setIdx] = useState(0)
  useEffect(() => {
    if (!active) { setIdx(0); return }
    const t = setInterval(() => setIdx(i => (i + 1) % lines.length), interval)
    return () => clearInterval(t)
  }, [active, lines, interval])
  return lines[idx]
}


// ─── Onboarding modal ─────────────────────────────────────────────────────────
// How it works, in three pictures: you → a piece → your fitting. Bundled with
// the app (assets/onboarding), so the Android and iOS apps show them too.
const PANELS = [
  { src: require('../../assets/onboarding/you.jpg'),     label: 'You',          hint: 'Your photo' },
  { src: require('../../assets/onboarding/piece.jpg'),   label: 'A piece',      hint: 'Something you love' },
  { src: require('../../assets/onboarding/fitting.jpg'), label: 'Your fitting', hint: 'Virtually on you' },
]

// A real modal, so its shade covers the whole screen, the bottom tab bar too.
// "Get started" sits under the scrolling part, always in view.
function OnboardingModal({ visible, onDismiss }: { visible: boolean; onDismiss: () => void }) {
  useTheme()
  if (!visible) return null
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onDismiss} statusBarTranslucent>
      <View style={m.overlay} accessibilityViewIsModal>
        <View style={m.card}>
          <ScrollView style={m.scrollBox} contentContainerStyle={m.scroll} showsVerticalScrollIndicator={false}>
            <Text style={m.tagline} accessibilityLabel="See. Try. Love.">SEE  ·  TRY  ·  LOVE</Text>
            <Title size="h2" align="center">How it works</Title>
            <Text style={m.sub}>See any piece on yourself before you buy it.</Text>

            <View style={m.panelRow}>
              {PANELS.flatMap((p, i) => {
                const panel = (
                  <View key={`panel-${i}`} style={m.panel}>
                    {/* The 3:4 frame sets the size: a bundled picture would otherwise
                        take its own pixel height (1300px) and push the labels away. */}
                    <View style={m.panelImg}>
                      <Image source={p.src} style={m.panelImgFill} resizeMode="cover" accessibilityIgnoresInvertColors />
                    </View>
                    <Text style={m.panelLabel}>{p.label}</Text>
                    <Text style={m.panelHint}>{p.hint}</Text>
                  </View>
                )
                return i < PANELS.length - 1
                  ? [panel, <Icon key={`arrow-${i}`} name="chevron" size={18} color={Colors.primary} style={m.arrow} />]
                  : [panel]
              })}
            </View>

            {/* What makes a good photo of you: the try-on is only as good as it. */}
            <View style={m.guide}>
              <Text style={m.guideTitle}>Your photo</Text>
              <PhotoGuide who="you" />
            </View>
          </ScrollView>
          <View style={m.foot}>
            <PillButton label="Get started" onPress={onDismiss} size="md" style={{ alignSelf: 'stretch' }} />
          </View>
        </View>
      </View>
    </Modal>
  )
}

const m = themed(() => StyleSheet.create({
  overlay: { flex: 1, backgroundColor: Colors.scrim, justifyContent: 'center', alignItems: 'center', padding: Space.base },
  card: {
    backgroundColor: Colors.bgCard, borderRadius: Radius.xl, width: '100%', maxWidth: 520, maxHeight: '92%',
    overflow: 'hidden', ...Shadow.pop,
  },
  // Shrinks to fit, so the pinned footer below always shows.
  scrollBox:  { width: '100%', flexGrow: 0, flexShrink: 1 },
  scroll:     { padding: Space.lg, paddingTop: Space.lg, paddingBottom: Space.base, alignItems: 'center', gap: Space.sm },
  foot: {
    paddingHorizontal: Space.lg, paddingTop: Space.md, paddingBottom: Space.lg,
    borderTopWidth: 1, borderTopColor: Colors.borderSubtle, backgroundColor: Colors.bgCard,
  },
  // Close to the title it introduces.
  tagline:    { ...Typography.label, color: Colors.accentInk, letterSpacing: 3, textAlign: 'center', marginBottom: -Space.xs },
  guide:      { alignSelf: 'stretch', gap: Space.md, backgroundColor: Colors.bgSubtle, borderRadius: Radius.lg, padding: Space.base },
  guideTitle: { ...Typography.bodySmall, ...Weight.semibold },
  sub:        { ...Typography.bodySmall, color: Colors.textMuted, textAlign: 'center' },
  panelRow:   { flexDirection: 'row', alignItems: 'flex-start', width: '100%', marginVertical: Space.sm },
  panel:      { flex: 1, alignItems: 'center', gap: 2 },
  panelImg:   { width: '100%', aspectRatio: 3 / 4, borderRadius: Radius.md, overflow: 'hidden', backgroundColor: Colors.border, marginBottom: Space.xs },
  panelImgFill: { width: '100%', height: '100%' },
  panelLabel: { ...Typography.bodySmall, ...Weight.semibold, textAlign: 'center' },
  panelHint:  { ...Typography.caption, textAlign: 'center' },
  arrow:      { alignSelf: 'center', marginHorizontal: 2, marginTop: -Space.xl },
}))

export default function HomeScreen() {
  useTheme()
  const profile       = useProfileStore()
  const garmentStore  = useGarmentStore()
  const membershipStore = useMembershipStore()
  const tryOnCache    = useTryOnCacheStore()
  const router        = useRouter()
  const { width }     = useWindowDimensions()
  const touch         = useMemo(isTouchDevice, [])

  // Onboarding: in-memory only (cloud-only — no local persistence). Shown once per
  // app load; dismissed for the rest of the session.
  const [hasSeenOnboarding, setHasSeenOnboarding] = useState(onboardingSeenThisSession)

  // Re-fetch membership every time Home gains focus (not just first mount) so an
  // admin premium upgrade / credit change reflects on return, without a reinstall.
  useFocusEffect(
    useCallback(() => {
      membershipStore.refresh()
    }, []), // eslint-disable-line react-hooks/exhaustive-deps
  )

  function dismissOnboarding() {
    onboardingSeenThisSession = true
    setHasSeenOnboarding(true)
  }

  // A new account (or one still missing a step): a message on top asking to
  // finish the profile, until it is complete or closed for this visit.
  const [profileNudgeClosed, setProfileNudgeClosed] = useState(profileNudgeClosedThisSession)
  const missingSteps = [
    !profile.photoUri && 'your photo',
    !profile.measurements && 'your size',
    !profile.measurements?.fitChosen && 'your fit preference',
  ].filter(Boolean) as string[]
  const showProfileNudge = !!profile.ownerId && profile.loaded && missingSteps.length > 0 && !profileNudgeClosed
  const closeProfileNudge = () => { profileNudgeClosedThisSession = true; setProfileNudgeClosed(true) }
  const listOf = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]

  const [garment, setGarment]       = useState<CapturedGarment | null>(null)
  const [urlInput, setUrlInput]     = useState('')
  const [urlLoading, setUrlLoading] = useState(false)
  const [urlError, setUrlError]     = useState<string | null>(null)
  const [safetyWarning, setSafetyWarning] = useState<string | null>(null)

  const [tryOnResult, setTryOnResult]   = useState<TryOnResult | null>(null)
  // "In your palette / Outside your palette" on the try-on (free; needs a colour analysis).
  const [paletteMatch, setPaletteMatch] = useState<PaletteMatch | null>(null)
  const [sizeResult, setSizeResult]     = useState<SizeResult | null>(null)
  const [verdictResult, setVerdictResult] = useState<VerdictResult | null>(null)
  const [paywall, setPaywall]           = useState(false)
  const [creditNote, setCreditNote]     = useState<string | null>(null)
  const [pausedNote, setPausedNote]     = useState(false)
  const [cloudError, setCloudError]     = useState<string | null>(null)
  const cloudRetry = useRef<null | (() => void)>(null)
  const [actionState, setActionState]   = useState<Record<Action, ActionState>>({
    tryon: 'idle', size: 'idle', verdict: 'idle',
  })
  const [retryIn, setRetryIn] = useState<Record<Action, number>>({ tryon: 0, size: 0, verdict: 0 })
  const [photoHint, setPhotoHint] = useState(false)
  const [measHint, setMeasHint] = useState(false)

  const currentCheckId = useRef<string | null>(null)

  // Once a real try-on is on screen, check the garment's colour against the
  // shopper's palette (free, no credit). Only with a colour analysis; a stand-in
  // answer shows no tag.
  const tryOnShown = !!tryOnResult?.image && !tryOnResult.fallback && !tryOnResult.debug
  const flattering = profile.colorAnalysis?.flatteringColors
  useEffect(() => {
    if (!tryOnShown || !garment || !flattering?.length || paletteMatch) return
    let live = true
    fetchPaletteMatch({ garmentImageBase64: garment.imageBase64, flatteringColors: flattering, avoid: profile.colorAnalysis?.avoid ?? [] })
      .then((m) => { if (live && !isFallback(m)) setPaletteMatch(m) })
      .catch(() => {}) // no tag rather than an error: it's an extra
    return () => { live = false }
  }, [tryOnShown, garment, flattering]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!Object.values(retryIn).some(v => v > 0)) return
    const t = setInterval(() => {
      setRetryIn(prev => {
        const next = { ...prev }
        ;(Object.keys(next) as Action[]).forEach(k => { if (next[k] > 0) next[k]-- })
        return next
      })
    }, 1000)
    return () => clearInterval(t)
  }, [retryIn])

  function startRetryCountdown(action: Action, seconds = 60) {
    setRetryIn(prev => ({ ...prev, [action]: seconds }))
  }
  function setAction(a: Action, state: ActionState) {
    setActionState(prev => ({ ...prev, [a]: state }))
  }

  const tryOnCopy   = useRotatingCopy(IMAGE_COPY, actionState.tryon   === 'loading')
  const sizeCopy    = useRotatingCopy(TEXT_COPY,  actionState.size    === 'loading')
  const verdictCopy = useRotatingCopy(TEXT_COPY,  actionState.verdict === 'loading')

  async function pickImage(source: 'camera' | 'library' = 'library') {
    let uri: string | null = null
    try {
      uri = await pickImageDataUri(source, { quality: 0.85 })
    } catch (e: any) {
      showAlert('Photo', e?.message ?? 'Could not open the camera or gallery.')
      return
    }
    if (uri) captureGarment({ imageBase64: uri, source: 'upload' })
  }

  async function loadFromUrl() {
    const url = urlInput.trim()
    if (!url) return
    setUrlLoading(true)
    setUrlError(null)
    try {
      const result = await fetchGarmentFromUrl(url)
      if (result.error || !result.imageBase64) {
        setUrlError(result.error ?? "I couldn't reach that page — drop me a screenshot instead.")
        return
      }
      captureGarment({
        imageBase64: result.imageBase64,
        name: result.name,
        brand: result.brand,
        price: result.price,
        description: result.description,
        sourceUrl: url,
        source: 'url',
        sizeChartText: result.sizeChartText,
      })
    } catch {
      setUrlError("I couldn't reach that page — drop me a screenshot of the piece instead and I'll take it from there.")
    } finally {
      setUrlLoading(false)
    }
  }

  // Safety check: fire-and-forget, never blocks buttons.
  // Warning is dismissible and never leaves the UI in a blocked state.
  function captureGarment(g: CapturedGarment) {
    postEvent('garment_added', { metadata: { source: g.source === 'url' ? 'link' : 'screenshot', url: g.sourceUrl ?? null } })
    setGarment(g)
    setTryOnResult(null)
    setPaletteMatch(null)
    setSizeResult(null)
    setVerdictResult(null)
    setPaywall(false)
    setCreditNote(null)
    setSafetyWarning(null)  // clear on new garment
    setActionState({ tryon: 'idle', size: 'idle', verdict: 'idle' })
    setRetryIn({ tryon: 0, size: 0, verdict: 0 })
    setPhotoHint(false)
    setMeasHint(false)
    const id = Date.now().toString()
    currentCheckId.current = id
    garmentStore.addCheck({ id, createdAt: new Date().toISOString(), garment: g })

    // Fire-and-forget — buttons are always accessible regardless of result
    checkGarmentSafety({ imageBase64: g.imageBase64, name: g.name, description: g.description })
      .then((safety) => {
        if (!safety.safe) {
          setSafetyWarning(
            safety.reason ?? "This piece may not be supported — results may vary.",
          )
        }
      })
      .catch(() => {})
  }

  async function readUserPhoto(): Promise<string | undefined> {
    return profile.photoUri ? imageToDataUri(profile.photoUri) : undefined
  }

  function gateCredits(): boolean {
    // Gate on the AUTHORITATIVE server balance (synced onto the membership), never
    // a client-only optimistic counter. The old code called credits.consume() on
    // every action, but the server charges a credit ONLY for a try-on — Size and
    // "Should I Buy It?" are free server-side. That drift pushed the local counter
    // to 0 and wrongly blocked the Verdict/Size buttons (worse since v17 lowered the
    // free allowance to 3). Now we block only when the real balance is genuinely 0.
    const m = membershipStore.membership
    // Paused on the Premium page: every AI feature is off until resumed (the server refuses too).
    if (m?.paused) { setPausedNote(true); return false }
    setPausedNote(false)
    // Premium (admin-granted, plan='premium') is unlimited — never gated on credits.
    if (isPremium(m)) { setCreditNote(null); return true }
    const outOfCredits = !!m && typeof m.creditsBalance === 'number' && m.creditsBalance <= 0
    if (outOfCredits) {
      // Out of credits → reveal the purchase options inline (no dead block).
      setCreditNote(say('You’re out of credits. Choose a plan to keep generating:', "You're out of credits. Buy more to keep generating:"))
      return false
    }
    setCreditNote(null)
    return true
  }

  // Persist a size/verdict result to the ONE cloud history row for this garment.
  // Cloud-only: on failure we surface an error + Retry, never a silent local save.
  function persistResults(fields: { sizeResult?: SizeResult; verdictResult?: VerdictResult }, what: string) {
    const checkId = currentCheckId.current
    const g = garment
    if (!checkId || !g) return
    ;(async () => {
      const uid = await getCurrentUserId()
      if (!uid) return // guest (no account) — nothing to sync; kept in-session only
      await saveHistoryResults(uid, checkId, {
        ...fields,
        garmentSource: g.sourceUrl ?? 'upload',
        garmentName: g.name ?? 'Garment',
      })
    })()
      .then(() => setCloudError(null))
      .catch((e) => {
        console.error(`[Atelier] cloud save failed (${what}):`, e)
        cloudRetry.current = () => persistResults(fields, what)
        setCloudError(`Couldn't save your ${what} to the cloud.`)
      })
  }

  async function runTryOn() {
    if (!garment) return
    // Guard: never fire a second paid call while one is in flight (double-tap).
    if (actionState.tryon === 'loading') return
    if (!profile.photoUri) {
      setPhotoHint(true)
      return
    }

    const userB64 = await readUserPhoto()

    // ── Cache check BEFORE credits/API — repeat (same photo + garment) is free. ──
    // Skipped in debug so stub images never pollute the real-result cache.
    const cacheKey = (!DEBUG_TRYON && userB64) ? tryOnCacheKey(userB64, garment.imageBase64) : null
    if (cacheKey) {
      const hit = tryOnCache.lookup(cacheKey)
      const cachedImage = hit
        ? garmentStore.checks.find((c) => c.id === hit.checkId)?.tryOnResult?.image
        : undefined
      if (cachedImage) {
        const cachedResult: TryOnResult = { image: cachedImage, demo: false, cached: true }
        setSafetyWarning(null)
        setPaywall(false)
        setTryOnResult(cachedResult)
        setAction('tryon', 'done')
        if (currentCheckId.current) {
          garmentStore.updateCheck(currentCheckId.current, { tryOnResult: cachedResult })
          tryOnCache.save(cacheKey, currentCheckId.current) // point the key at the current check too
        }
        return // no API call, no credit spent
      }
    }

    if (!DEBUG_TRYON && !gateCredits()) return // debug stub costs no credit
    setSafetyWarning(null)  // dismiss warning when user acts
    setAction('tryon', 'loading')
    setTryOnResult(null)
    setPaywall(false)
    const checkId = currentCheckId.current
    const g = garment
    const { outcome, saved } = await runTryOnAttempt({
      call: () => fetchTryOn(g.imageBase64, g.name ?? 'garment', userB64, {
        inputSource: g.source === 'url' ? 'link' : 'screenshot',
        productUrl: g.sourceUrl,
        garmentBrand: g.brand,
      }),
      applyBalance: (r) => { if (r.membership) membershipStore.setMembership(r.membership) },
      // Saved on the server so it survives reloads, syncs across devices, and shows
      // in the admin dashboard. Guests (no account) keep it in-session only.
      save: async (image, r) => {
        const userId = await getCurrentUserId()
        if (!userId) return
        await saveTryOnToCloud(userId, {
          productId: checkId ?? Date.now().toString(),
          productName: g.name ?? 'Garment',
          imageDataUri: image,
          garmentDataUri: g.imageBase64,
          garmentBrand: g.brand,
          demo: r.demo,
          retailerProductUrl: g.sourceUrl,
          garmentSource: g.sourceUrl ?? 'upload',
          // Carry any real size/verdict already run for this garment into the one row.
          sizeResult: isFallback(sizeResult) ? undefined : sizeResult ?? undefined,
          verdictResult: isFallback(verdictResult) ? undefined : verdictResult ?? undefined,
        })
      },
    })

    if (outcome.kind === 'paywall') {
      postEvent('paywall_viewed', { metadata: { feature: 'tryon' } })
      setPaywall(true)
      setCreditNote(say('You’re out of credits. Choose a plan to keep generating:', outcome.message))
      setAction('tryon', 'error')
      return
    }
    const shown: TryOnResult = outcome.kind === 'image' ? outcome.result : { ...outcome.result, fallback: true, message: outcome.message }
    setTryOnResult(shown)
    setAction('tryon', outcome.kind === 'image' ? 'done' : 'error')
    if (outcome.kind === 'failed' && outcome.retryable) startRetryCountdown('tryon')
    if (checkId) garmentStore.updateCheck(checkId, { tryOnResult: shown })
    if (outcome.kind === 'image') {
      // Cache real generations so re-running the same photo+garment is free.
      if (!shown.demo && cacheKey && checkId) tryOnCache.save(cacheKey, checkId)
      membershipStore.refresh()
    }
    saved
      ?.then(() => setCloudError(null))
      .catch((e) => {
        console.error('[Atelier] try-on cloud save failed:', e)
        cloudRetry.current = () => runTryOn()
        setCloudError("Couldn't save this fitting to the cloud.")
      })
  }

  async function runSize() {
    if (!garment) return
    if (!profile.measurements) {
      setMeasHint(true)
      return
    }
    if (!gateCredits()) return
    setSafetyWarning(null)
    setAction('size', 'loading')
    setSizeResult(null)
    try {
      const r = await fetchSizeAssist({
        measurements: profile.measurements,
        garmentImageBase64: garment.imageBase64,
        garmentName: garment.name,
        sizeChartText: garment.sizeChartText,
      })
      console.log('[Atelier] size result received:', { checkId: currentCheckId.current, size: r.size, confidence: r.confidence })
      setSizeResult(r)
      setAction('size', 'done')
      // A stand-in answer is shown but never saved as the garment's size.
      if (isFallback(r)) { if (isRetryable(r)) startRetryCountdown('size'); return }
      if (currentCheckId.current) garmentStore.updateCheck(currentCheckId.current, { sizeResult: r })
      persistResults({ sizeResult: r }, 'size prediction')
    } catch (e: any) {
      setSizeResult({ size: '?', confidence: 'low', explanation: e.message ?? 'Size assist failed.' })
      setAction('size', 'error')
    }
  }

  async function runVerdict() {
    if (!garment) return
    console.log('[Atelier] "Should I Buy It?" clicked — balance:', membershipStore.membership?.creditsBalance ?? '(guest/unlimited)')
    if (!gateCredits()) return
    setSafetyWarning(null)
    setAction('verdict', 'loading')
    setVerdictResult(null)
    try {
      const userB64 = await readUserPhoto()
      const r = await fetchVerdict({
        garmentImageBase64: garment.imageBase64,
        userPhotoBase64: userB64,
        measurements: profile.measurements ?? undefined,
        palette: profile.colorAnalysis
          ? { undertone: profile.colorAnalysis.undertone, season: profile.colorAnalysis.season, flatteringColors: profile.colorAnalysis.flatteringColors }
          : undefined,
        garmentName: garment.name,
        garmentBrand: garment.brand,
        garmentDescription: garment.description,
      })
      console.log('[Atelier] verdict result received:', { checkId: currentCheckId.current, call: r.call })
      setVerdictResult(r)
      setAction('verdict', 'done')
      // A stand-in answer is shown but never saved as the garment's verdict.
      if (isFallback(r)) { if (isRetryable(r)) startRetryCountdown('verdict'); return }
      if (currentCheckId.current) garmentStore.updateCheck(currentCheckId.current, { verdictResult: r })
      persistResults({ verdictResult: r }, 'buy verdict')
    } catch (e: any) {
      setVerdictResult({ call: 'Maybe', verdict: e.message ?? 'Verdict failed.', whyItWorks: '', theCatch: '', wearItWith: '' })
      setAction('verdict', 'error')
    }
  }

  const callTone = (call?: string) => (call === 'Yes' ? 'success' : call === 'Skip' ? 'error' : 'warning') as 'success' | 'error' | 'warning'
  const callLabel = (call?: string) => (call === 'Yes' ? 'Yes, buy it' : call === 'Skip' ? 'Skip it' : 'Maybe')
  const confidenceTone = (c?: string) => (c === 'high' ? 'success' : c === 'medium' ? 'warning' : 'error') as 'success' | 'warning' | 'error'
  const clearGarment = () => { setGarment(null); setUrlInput(''); setSafetyWarning(null) }
  const twoCol = width >= 900
  // The upload and link cards side by side from an upright iPad up.
  const wideIntake = width >= 760

  // ── The piece: photo, brand, name, price, where it came from ──
  const garmentCard = garment && (
    <View style={s.garmentCard}>
      <View>
        <Image source={{ uri: garment.imageBase64 }} style={s.garmentImg} resizeMode="cover" accessibilityLabel={garment.name ?? 'Your garment'} />
        {/* Along the top of the photo: start again with another piece, or remove this one. */}
        <TouchableOpacity style={s.newPieceBtn} {...hoverProps('icon')} onPress={clearGarment} hitSlop={8} accessibilityRole="button">
          <Text style={s.newPieceText}>New piece</Text>
        </TouchableOpacity>
        <TouchableOpacity style={s.trashBtn} {...hoverProps('icon')} onPress={clearGarment} hitSlop={8} accessibilityRole="button" accessibilityLabel="Remove this piece">
          <Icon name="trash" size={20} color={Colors.textOnDark} />
        </TouchableOpacity>
      </View>
      {/* A piece from a link shows its brand, name, price and where it came from;
          an uploaded photo needs no words under it. */}
      {(!!garment.brand || !!garment.name || !!garment.price || !!garment.sourceUrl) && (
        <View style={s.garmentBody}>
          {!!garment.brand && <Title size="h2" numberOfLines={1}>{garment.brand}</Title>}
          {(garment.name || garment.price) && (
            <View style={s.garmentNameRow}>
              <Text style={s.garmentName} numberOfLines={3}>{garment.name || 'Garment'}</Text>
              {!!garment.price && <Text style={s.garmentPrice}>{garment.price}</Text>}
            </View>
          )}
          {!!garment.sourceUrl && (
            <View style={s.sourceRow}>
              <View style={s.sourcePill}>
                <Icon name="link" size={14} color={Colors.textMuted} />
                <Text style={s.sourceText} numberOfLines={1}>
                  {garment.sourceUrl.replace(/^https?:\/\/(www\.)?/, '')}
                </Text>
              </View>
            </View>
          )}
        </View>
      )}
    </View>
  )

  // ── Try it on · Find my size · Should I buy it? ──
  const actions = garment && (
    <View style={s.actions}>
      {cloudError && (
        <Notice tone="error" text={cloudError} actionLabel="Retry"
          onAction={() => { const r = cloudRetry.current; setCloudError(null); r?.() }} />
      )}

      {pausedNote && (
        <Notice tone="warning" title="Your account is paused"
          text="Try-ons, size advice and style tips are off until you resume on the Premium page."
          actionLabel="Open Premium" onAction={() => router.push('/premium')} onClose={() => setPausedNote(false)} />
      )}

      {(creditNote || paywall) && (
        membershipStore.membership?.cancelledAt ? (
          <Notice tone="info" title="You’re out of credits"
            text={say('You cancelled plans. Undo it on the Premium page to get more.', 'You cancelled buying credits. Undo it on the Premium page to buy more.')}
            actionLabel="Open Premium" onAction={() => router.push('/premium')} />
        ) : (
          <Card variant="sunken" style={{ gap: Space.base }}>
            <Text style={s.buyTitle}>{creditNote ?? say('You’re out of credits. Choose a plan to keep generating:', 'You’re out of credits. Buy more to keep generating:')}</Text>
            <PurchaseOptions onPurchased={() => { setCreditNote(null); setPaywall(false) }} />
          </Card>
        )
      )}

      {/* Try it on: in NexoQuasar's own colours */}
      <View style={s.actionSection}>
        <PillButton
          variant="quasar"
          icon={retryIn.tryon > 0 ? 'refresh' : 'tryOn'}
          label={retryIn.tryon > 0 ? `Retry in ${retryIn.tryon}s` : tryOnResult?.image && !tryOnResult.fallback ? 'Try it on again' : 'Try it on'}
          loading={actionState.tryon === 'loading'}
          disabled={retryIn.tryon > 0}
          onPress={runTryOn}
        />
        {photoHint && !profile.photoUri && (
          <Notice tone="info" text="Try-on needs a full-length photo of you." actionLabel="Add your photo"
            onAction={() => router.navigate('/(tabs)/profile')} />
        )}
        {actionState.tryon === 'loading' && (
          <View style={s.resultCard} accessibilityLiveRegion="polite">
            <View style={s.resultHead}><Title size="h2">AI try-on</Title></View>
            <TryOnProgress caption={tryOnCopy} />
          </View>
        )}
        {tryOnResult && !paywall && actionState.tryon !== 'loading' && (
          tryOnResult.image && !tryOnResult.fallback ? (
            <View style={s.resultCard}>
              <View style={s.resultHead}>
                <Title size="h2" style={tryOnResult.debug ? { color: Colors.error } : undefined}>
                  {tryOnResult.debug ? 'Debug mode — stub, not a real generation' : tryOnResult.demo ? 'Demo' : 'AI try-on'}
                </Title>
                <View style={s.tags}>
                  {paletteMatch && (
                    <Tag dot label={paletteMatch.inPalette ? 'In your palette' : 'Outside your palette'}
                      tone={paletteMatch.inPalette ? 'success' : 'warning'} />
                  )}
                  {tryOnResult.cached && <Tag label="Saved · no credit used" tone="success" />}
                </View>
              </View>
              {!!paletteMatch?.note && <Text style={s.paletteNote}>{paletteMatch.note}</Text>}
              <Image source={{ uri: tryOnResult.image }} style={s.tryOnImg} resizeMode="contain" accessibilityLabel="You wearing this piece" />
              <Text style={s.resultFoot}>Saved to your History.</Text>
              {!tryOnResult.debug && !tryOnResult.demo && <ReportResult feature="tryon" style={s.reportLink} />}
            </View>
          ) : (
            <TryOnFailed message={tryOnResult.message} retryIn={retryIn.tryon} />
          )
        )}
      </View>

      {/* Find my size */}
      <View style={s.actionSection}>
        <PillButton
          ring
          icon={retryIn.size > 0 ? 'refresh' : 'size'}
          label={retryIn.size > 0 ? `Retry in ${retryIn.size}s` : 'Find my size'}
          loading={actionState.size === 'loading'}
          disabled={retryIn.size > 0}
          onPress={runSize}
        />
        {actionState.size === 'loading' && <Text style={s.loadingNote}>{sizeCopy}</Text>}
        {garment.sizeChartText && actionState.size === 'idle' && (
          <View style={s.inlineNote}><Icon name="check" size={14} color={Colors.success} /><Text style={s.okNote}>Size chart found on the product page</Text></View>
        )}
        {measHint && !profile.measurements && (
          <Notice tone="info" text="Add your measurements for an accurate size." actionLabel="Add measurements"
            onAction={() => router.navigate('/(tabs)/profile')} />
        )}
        {sizeResult && (
          <View style={s.resultCard}>
            <View style={s.sizeHeader}>
              <Text style={s.sizeBig}>{sizeResult.size}</Text>
              <View style={{ gap: Space.xs, flex: 1 }}>
                <Title size="h2">Your size</Title>
                <Tag label={`${sizeResult.confidence} confidence`} tone={confidenceTone(sizeResult.confidence)} dot />
              </View>
            </View>
            {sizeResult.detected && (
              <View style={s.detectedRow}>
                {sizeResult.detected.garmentType && <Tag label={sizeResult.detected.garmentType} />}
                {sizeResult.detected.fabric && <Tag label={sizeResult.detected.fabric} />}
                {sizeResult.detected.fit && <Tag label={`${sizeResult.detected.fit} fit`} />}
              </View>
            )}
            <Text style={s.resultBody}>{sizeResult.explanation}</Text>
            {!!sizeResult.caveat && <Text style={s.resultCaveat}>{sizeResult.caveat}</Text>}
            <ReportResult feature="size" style={s.reportLink} />
          </View>
        )}
      </View>

      {/* Should I buy it? */}
      <View style={s.actionSection}>
        <PillButton
          variant="outline"
          icon={retryIn.verdict > 0 ? 'refresh' : undefined}
          label={retryIn.verdict > 0 ? `Retry in ${retryIn.verdict}s` : 'Should I Buy It?'}
          loading={actionState.verdict === 'loading'}
          disabled={retryIn.verdict > 0}
          onPress={runVerdict}
        />
        {actionState.verdict === 'loading' && <Text style={s.loadingNote}>{verdictCopy}</Text>}
        {verdictResult && (
          <View style={s.resultCard}>
            <View style={s.resultHead}>
              <Title size="h2">Our verdict</Title>
              <Tag label={callLabel(verdictResult.call)} tone={callTone(verdictResult.call)} dot />
            </View>
            <Text style={s.verdictLine}>{verdictResult.verdict}</Text>
            {!!verdictResult.whyItWorks && verdictResult.whyItWorks !== '—' && (
              <View style={s.verdictGrid}>
                {([['Why it works', verdictResult.whyItWorks], ['The catch', verdictResult.theCatch], ['Wear it with', verdictResult.wearItWith]] as const).map(([label, body]) => (
                  <View key={label} style={s.verdictCell}>
                    <Text style={s.verdictLabel}>{label}</Text>
                    <Text style={s.resultBody}>{body}</Text>
                  </View>
                ))}
              </View>
            )}
            <ReportResult feature="verdict" style={s.reportLink} />
          </View>
        )}
      </View>
    </View>
  )

  return (
    <View style={{ flex: 1, backgroundColor: Colors.bg }}>
      <Page width="app" gap={Space.lg} footer={<LegalFooter links={false} />}>
        {/* ── The question the app answers ── */}
        <View style={s.header}>
          <View style={s.headerTitleRow}>
            {/* On a phone the title wraps: held to its text, so the ? stays right beside it. */}
            <Title style={{ flexShrink: 1, maxWidth: width < 480 ? 264 : undefined }}>What are we trying on today?</Title>
            <TouchableOpacity
              style={[s.helpBadge, touch && s.helpBadgeTouch]} {...hoverProps('icon', 'How it works')}
              onPress={() => setHasSeenOnboarding(false)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel="How it works"
            >
              <Icon name="help" size={touch ? 17 : 15} color={Colors.accentText} />
            </TouchableOpacity>
          </View>
          <Text style={s.heroSub}>
            {noWidow('Show me a design and I’ll tell you how it looks on you, what size to get and whether it’s really yours.')}
          </Text>
        </View>

        {showProfileNudge && (
          <Notice
            tone="info"
            title={missingSteps.length === 3 ? 'Welcome! Complete your profile first' : 'Complete your profile'}
            text={`Add ${listOf(missingSteps)} so every try-on and size recommendation fits you.`}
            actionLabel="Complete profile"
            onAction={() => router.navigate('/(tabs)/profile')}
            onClose={closeProfileNudge}
          />
        )}

        {/* ── Two ways to add a piece (spec §3.3) ── */}
        {!garment && (
          <View style={s.intake}>
            <View style={[s.intakeRow, wideIntake && s.intakeRowWide]}>
              <MistCard style={[s.uploadCard, wideIntake && { flex: 1.5 }]}>
                <View style={s.uploadRing} pointerEvents="none" />
                <View style={s.uploadArt}><StackedCards kind="shirt" size={wideIntake ? 96 : width < 380 ? 64 : 78} /></View>
                <IconDisc icon="upload" tone="white" size={46} />
                <View style={s.uploadWords}>
                  <Title size="h2">Add a piece you love</Title>
                  <Text style={s.uploadHint}>A screenshot from any shopping app works</Text>
                </View>
                <View style={wideIntake ? s.uploadBtns : s.uploadBtnsStacked}>
                  <PillButton label="Take a photo" icon="takePhoto" variant="outline" size="md" onPress={() => pickImage('camera')} />
                  <PillButton label="Choose from gallery" icon="photo" size="md" onPress={() => pickImage('library')} />
                </View>
              </MistCard>

              {/* A white card beside the upload; on a phone, straight on the page, the field and Next on one line. */}
              <View style={wideIntake ? s.linkCard : s.linkPlain}>
                {wideIntake && <IconDisc icon="link" tone="tint" size={46} />}
                <Text style={wideIntake ? s.linkTitle : s.linkTitleSmall}>Or paste a product link</Text>
                <View style={wideIntake ? { gap: Space.md } : s.urlRow}>
                  <Field
                    value={urlInput}
                    onChangeText={(v) => { setUrlInput(v); setUrlError(null) }}
                    placeholder="e.g. www.myntra.com/…"
                    autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="go"
                    onSubmitEditing={loadFromUrl}
                    containerStyle={[{ marginTop: 0 }, !wideIntake && { flex: 1 }]}
                    accessibilityLabel="Product link"
                  />
                  <PillButton label="Next" onPress={loadFromUrl} loading={urlLoading} disabled={!urlInput.trim()} size="md" style={{ minHeight: 50 }} />
                </View>
                <Text style={s.linkHint}>A link also brings in the size chart for “Find my size”.</Text>
              </View>
            </View>

            {urlError && (
              <Notice tone="warning" text={urlError} actionLabel="Upload a screenshot instead" onAction={() => pickImage('library')} />
            )}
          </View>
        )}

        {garment && (
          <View style={[s.work, twoCol && s.workTwo]}>
            <View style={twoCol ? s.workLeft : null}>
              {garmentCard}
              {safetyWarning && (
                <Notice tone="warning" title="This piece may not be supported" text={safetyWarning}
                  onClose={() => setSafetyWarning(null)} style={{ marginTop: Space.base }} />
              )}
            </View>
            <View style={twoCol ? s.workRight : null}>{actions}</View>
          </View>
        )}
      </Page>
      {/* ── How it works ── */}
      <OnboardingModal visible={!hasSeenOnboarding} onDismiss={dismissOnboarding} />
    </View>
  )
}

const s = themed(() => StyleSheet.create({
  header:         { gap: Space.md },
  headerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Space.md },
  helpBadge: {
    width: 28, height: 28, borderRadius: 14,
    backgroundColor: Colors.accentTint, alignItems: 'center', justifyContent: 'center',
  },
  // A finger needs a bigger target.
  helpBadgeTouch: { width: 34, height: 34, borderRadius: 17 },
  heroSub: { ...Typography.body, color: Colors.textMuted },

  intake: { gap: Space.base },
  intakeRow: { gap: Space.lg },
  intakeRowWide: { flexDirection: 'row', gap: Space.base },
  uploadCard: { gap: Space.base },
  uploadRing: { position: 'absolute', top: -70, right: -46, width: 190, height: 190, borderRadius: 95, borderWidth: 1, borderColor: Colors.caramel, opacity: 0.55 },
  uploadArt:  { position: 'absolute', top: 18, right: 22 },
  uploadWords: { gap: Space.xs, marginTop: Space.xs },
  uploadHint:  { ...Typography.bodySmall, color: Colors.textMuted },
  uploadBtns:  { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm, marginTop: Space.xs },
  uploadBtnsStacked: { gap: Space.sm, marginTop: Space.xs },
  linkCard: {
    flex: 1, minWidth: 0, gap: Space.md, padding: Space.lg, borderRadius: Radius.xl,
    backgroundColor: Colors.bgCard, borderWidth: 1, borderColor: Colors.border,
  },
  linkPlain: { gap: Space.sm },
  linkTitle: { ...Typography.h3, marginTop: Space.xs },
  linkTitleSmall: { ...Typography.body, ...Weight.semibold },
  urlRow:   { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  linkHint: { ...Typography.caption },

  work:      { gap: Space.xl },
  workTwo:   { flexDirection: 'row', alignItems: 'flex-start' },
  workLeft:  { flex: 1, minWidth: 0 },
  workRight: { flex: 1, minWidth: 0 },

  garmentCard: { backgroundColor: Colors.bgCard, borderRadius: Radius.xl, overflow: 'hidden', ...Shadow.card },
  garmentImg:  { width: '100%', aspectRatio: 3 / 4, backgroundColor: Colors.bgSubtle },
  trashBtn: {
    position: 'absolute', top: Space.md, right: Space.md, width: 44, height: 44, borderRadius: 22,
    backgroundColor: 'rgba(40,32,26,0.88)', alignItems: 'center', justifyContent: 'center',
  },
  newPieceBtn: {
    position: 'absolute', top: Space.md, left: Space.md, height: 44, paddingHorizontal: Space.base, borderRadius: 22,
    backgroundColor: 'rgba(40,32,26,0.88)', alignItems: 'center', justifyContent: 'center',
  },
  newPieceText: { ...Typography.button, fontSize: 14, color: Colors.textOnDark },
  garmentBody:    { padding: Space.lg, gap: Space.sm },
  garmentNameRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Space.base },
  garmentName:    { ...Typography.body, flex: 1 },
  garmentPrice:   { ...Typography.body, ...Weight.semibold },
  sourceRow:      { flexDirection: 'row', alignItems: 'center', gap: Space.sm, marginTop: Space.sm },
  sourcePill: {
    flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: Space.xs, minHeight: 40,
    paddingHorizontal: Space.base, borderRadius: Radius.full, backgroundColor: Colors.bg, borderWidth: 1.5, borderColor: Colors.secondary,
  },
  sourceText: { ...Typography.bodySmall, color: Colors.textMuted, flex: 1 },

  actions:       { gap: Space.lg },
  actionSection: { gap: Space.md },
  buyTitle:      { ...Typography.body, ...Weight.semibold },

  loadingNote: { ...Typography.bodySmall, textAlign: 'center', color: Colors.textMuted },
  inlineNote:  { flexDirection: 'row', alignItems: 'center', gap: Space.xs, justifyContent: 'center' },
  okNote:      { ...Typography.caption, color: Colors.success },

  resultCard: {
    backgroundColor: Colors.bgCard, borderRadius: Radius.xl, borderWidth: 1.5, borderColor: Colors.secondary,
    padding: Space.lg, gap: Space.md, overflow: 'hidden',
  },
  resultHead:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Space.sm, flexWrap: 'wrap' },
  resultBody:   { ...Typography.bodySmall, lineHeight: 21, color: Colors.text },
  resultCaveat: { ...Typography.caption, fontStyle: 'italic' },
  resultFoot:   { ...Typography.caption, textAlign: 'center' },
  tags:         { flexDirection: 'row', alignItems: 'center', gap: Space.xs, flexWrap: 'wrap' },
  paletteNote:  { ...Typography.bodySmall, color: Colors.textMuted },
  reportLink:   { alignSelf: 'center' },
  tryOnImg:     { width: '100%', aspectRatio: 3 / 4, borderRadius: Radius.md, backgroundColor: Colors.bgSubtle },

  sizeHeader:  { flexDirection: 'row', alignItems: 'center', gap: Space.base },
  sizeBig:     { ...Typography.numeral, fontSize: 64, lineHeight: 68 },
  detectedRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },

  verdictLine:  { ...Typography.h3 },
  verdictGrid:  { flexDirection: 'row', flexWrap: 'wrap', gap: Space.base },
  verdictCell:  { flexBasis: 200, flexGrow: 1, gap: Space.xs },
  verdictLabel: { ...Typography.label },
}))
