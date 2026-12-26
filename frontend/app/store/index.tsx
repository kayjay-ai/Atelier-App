import { useCallback, useEffect, useRef, useState } from 'react'
import {
  View, Text, TouchableOpacity, ScrollView, Image, StyleSheet, ActivityIndicator, Animated, Platform, Modal,
  useWindowDimensions, type StyleProp, type ViewStyle,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { router, useFocusEffect } from 'expo-router'
import { useAccountStore, usableCredits } from '../../lib/account'
import { useHeartbeat } from '../../lib/heartbeat'
import {
  listFolders, storedImageDataUri, saveFolderResult, saveSizeOnResult, useStoreSession,
  reportShared, reportGarmentSelected, sendOnWhatsApp,
} from '../../lib/b2b'
import { fetchTryOn, fetchSizeAssist } from '../../lib/api'
import { pickImageDataUri } from '../../lib/imageInput'
import { isFallback, isRetryable } from '../../lib/aiOutcome'
import { runTryOnAttempt } from '../../lib/tryOnAttempt'
import { downloadImage, shareImage } from '../../lib/shareImage'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from '../../lib/theme'
import {
  Card, Field, Icon, Initials, Notice, Page, PillButton, SectionHeader, Segmented, Skeleton, Tag, Title, hoverProps, type IconName } from '../../lib/ui'
import { LegalFooter } from '../../components/LegalFooter'
import { ReportResult } from '../../components/ReportResult'
import { TryOnProgress, TryOnFailed } from '../../components/TryOnProgress'
import { DotGrid, IconDisc, StackedCards } from '../../components/CardArt'
import { HelpButton, HelpSteps, PhotoGuide } from '../../components/PhotoGuide'
import { CustomerPicker, CustomerListInline, FEW_CUSTOMERS } from '../../components/store/CustomerPicker'
import type { CustomerFolder, SizeResult } from '../../lib/types'

// ─── B2B Home (spec §2.3–2.7) ─────────────────────────────────────────────────
// New customer · Upload garment · recent customers → pick the customer from the
// list beside the garment (the sheet is for changing them later) → garment
// and customer side by side → Try on (1 company credit) or Size Assist → result
// saved into the customer's folder → Share / Download / Try another garment.

type Phase = 'idle' | 'generating' | 'result' | 'failed'
type SizeState = 'idle' | 'loading' | 'done' | 'needsMeasurements' | 'error'

const firstName = (name: string) => name.split(' ')[0]

export default function StoreHomeScreen() {
  useTheme()
  const account = useAccountStore((st) => st.account)
  const refreshAccount = useAccountStore((st) => st.refresh)
  const setCreditsBalance = useAccountStore((st) => st.setCreditsBalance)
  const { garment, setGarment, customerId, setCustomerId } = useStoreSession()
  const storeStatus = useHeartbeat((st) => st.storeStatus)

  const [folders, setFolders] = useState<CustomerFolder[]>([])
  const [foldersLoading, setFoldersLoading] = useState(true)
  const [foldersError, setFoldersError] = useState<string | null>(null)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [customer, setCustomer] = useState<CustomerFolder | null>(null)
  const [phase, setPhase] = useState<Phase>('idle')
  const [failure, setFailure] = useState<{ message: string; toPlan?: boolean } | null>(null)
  const [resultImage, setResultImage] = useState<string | null>(null)
  const [resultId, setResultId] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [showOriginal, setShowOriginal] = useState(false)
  const [sizeState, setSizeState] = useState<SizeState>('idle')
  const [sizeResult, setSizeResult] = useState<SizeResult | null>(null)
  const [sizeError, setSizeError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [presenting, setPresenting] = useState(false)
  const { width } = useWindowDimensions()

  const loadFolders = useCallback(async () => {
    setFoldersError(null)
    try {
      setFolders(await listFolders())
    } catch (e: any) {
      setFoldersError(e?.message ?? 'Could not load customers.')
    } finally {
      setFoldersLoading(false)
    }
  }, [])

  // A finished try-on / size check belongs to that moment: once staff leave Home
  // it is cleared (it's already saved in the customer's folder), so Home starts
  // fresh. A garment that hasn't been tried on yet is kept (e.g. to add a new
  // customer first). A result that lands while away is cleared on return.
  // "Add measurements" / "no photo yet" send staff to the folder to fix it — that
  // detour keeps the garment and customer, and just resets the prompt on return.
  const detour = sizeState === 'needsMeasurements' || (phase === 'failed' && !!customer && !customer.photoPath)
  const finished = !detour && (phase === 'result' || phase === 'failed' || sizeState !== 'idle')
  const finishedRef = useRef(finished)
  finishedRef.current = finished
  const detourRef = useRef(detour)
  detourRef.current = detour
  const clearFinished = useCallback(() => {
    if (!finishedRef.current) return
    setPhase('idle'); setFailure(null); setResultImage(null); setResultId(null); setSaveError(null)
    setShowOriginal(false); setSizeState('idle'); setSizeResult(null); setSizeError(null)
    setCustomer(null); setCustomerId(null); setGarment(null); setPresenting(false)
  }, [setCustomerId, setGarment])

  // Feature toggles / credits changed by the admin reach the iPad on next focus.
  useFocusEffect(useCallback(() => {
    if (detourRef.current) { setPhase('idle'); setFailure(null); setSizeState('idle') }
    clearFinished()
    loadFolders()
    refreshAccount()
    return clearFinished
  }, [clearFinished, loadFolders, refreshAccount]))

  // Keep the selected customer's folder data (e.g. a newly added photo) fresh.
  // Back from "New customer" with a try-on in progress (a garment or a customer
  // on the card) → the new customer is chosen, replacing any earlier one.
  useEffect(() => {
    if ((garment || customer) && customerId && customerId !== customer?.id) {
      const created = folders.find((f) => f.id === customerId)
      if (created) { setCustomer(created); return }
    }
    if (!customer) return
    const fresh = folders.find((f) => f.id === customer.id)
    if (fresh && fresh !== customer) setCustomer(fresh)
  }, [folders]) // eslint-disable-line react-hooks/exhaustive-deps

  if (account?.type !== 'b2b_company') return null
  const { client, features } = account
  const outOfCredits = usableCredits(client) <= 0
  // The plan or trial ran out (store paused by expiry; the layout keeps the app
  // open only in that case): the server refuses try-ons and Size Assist until
  // it is renewed, so say so here instead of offering them.
  const planEnded = client.status === 'suspended' || storeStatus === 'suspended'
  // No plan bought yet (heartbeat 'pending'): the server refuses try-ons and Size
  // Assist until one is, which activates the store.
  const notActivated = storeStatus === 'pending'

  function resetResult() {
    setPhase('idle'); setFailure(null); setResultImage(null); setResultId(null); setSaveError(null)
    setShowOriginal(false); setSizeState('idle'); setSizeResult(null); setSizeError(null)
  }

  // Uploading (or changing) the garment never drops the chosen customer: the
  // card shows who it is for, and tapping the customer changes them.
  async function uploadGarment() {
    setActionError(null)
    try {
      const uri = await pickImageDataUri('library', { quality: 0.85, allowsEditing: true })
      if (!uri) return
      resetResult()
      setGarment({ dataUri: uri })
    } catch (e: any) {
      setActionError(e?.message ?? 'Could not open the gallery.')
    }
  }

  function onPick(folder: CustomerFolder) {
    setPickerOpen(false)
    resetResult()
    setCustomer(folder)
    setCustomerId(folder.id)
  }

  /** Removing the garment: only the garment goes; the chosen customer stays. */
  function removeGarment() {
    resetResult()
    setGarment(null)
  }

  function clearCustomer() {
    resetResult()
    setCustomer(null)
    setCustomerId(null)
  }

  async function generate() {
    if (!garment || !customer) return
    if (!customer.photoPath) {
      setFailure({ message: `${customer.customerName} has no photo yet — add one from their folder first.` })
      setPhase('failed')
      return
    }
    setPhase('generating')
    setFailure(null)
    let userPhoto: string
    try {
      userPhoto = await storedImageDataUri(customer.photoPath)
    } catch (e: any) {
      setFailure({ message: e?.message ?? 'Could not open the customer photo.' })
      setPhase('failed')
      return
    }
    reportGarmentSelected(garment.name)
    const g = garment
    const { outcome } = await runTryOnAttempt({
      call: () => fetchTryOn(g.dataUri, g.name || 'garment', userPhoto, { inputSource: 'gallery' }),
      applyBalance: (r) => { if (r.client) setCreditsBalance(r.client.creditsBalance) },
      save: (image) => saveResult(image), // into the customer's folder; reports its own errors
    })
    if (outcome.kind !== 'image') {
      // The server refunds the credit when generation fails.
      refreshAccount(true)
      // A paywall is credits used up; a plan that has ended comes with the server's own sentence.
      setFailure(outcome.kind === 'paywall'
        ? { message: outcome.result.paywall ? 'Credits used up — choose a plan or top-up in Plan & Credits.' : outcome.message, toPlan: true }
        : { message: outcome.message })
      setPhase('failed')
      return
    }
    setResultImage(outcome.image)
    setPhase('result')
  }

  async function saveResult(image: string) {
    if (!garment || !customer) return
    setSaveError(null)
    try {
      const id = await saveFolderResult(client.id, customer.id, {
        garmentName: garment.name,
        garmentDataUri: garment.dataUri,
        resultDataUri: image,
        sizeResult: sizeResult ?? undefined,
      })
      setResultId(id)
      loadFolders()
    } catch (e: any) {
      console.error('[Atelier] saving try-on to folder failed:', e)
      setSaveError(`Couldn't save this result to ${customer.customerName}'s folder.`)
    }
  }

  async function runSize(folder: CustomerFolder, onResult: string | null) {
    if (!garment) return
    setSizeError(null)
    setSizeResult(null)
    if (!folder.measurements) { setSizeState('needsMeasurements'); return }
    setSizeState('loading')
    try {
      const r = await fetchSizeAssist({
        measurements: folder.measurements,
        garmentImageBase64: garment.dataUri,
        garmentName: garment.name,
      })
      // A stand-in answer is never saved into the customer's folder.
      if (isFallback(r)) {
        setSizeError(isRetryable(r) ? 'Size Assist is busy — try again in a moment.' : 'Size Assist isn’t available right now.')
        setSizeState('error')
        return
      }
      setSizeResult(r)
      setSizeState('done')
      if (onResult) await saveSizeOnResult(onResult, r)
      else await saveFolderResult(client.id, folder.id, { garmentName: garment.name, garmentDataUri: garment.dataUri, sizeResult: r })
      loadFolders()
    } catch (e: any) {
      setSizeError(e?.message ?? 'Size Assist is unavailable right now.')
      setSizeState('error')
    }
  }

  /** A link to the saved try-on, in a WhatsApp message to the customer's number. */
  function sendWhatsApp() {
    if (!customer || !resultId) return
    sendOnWhatsApp(customer, resultId, garment?.name).catch((e) => setActionError(e?.message ?? 'Could not open WhatsApp.'))
  }

  function tryAnotherGarment() {
    resetResult()
    setGarment(null)
    uploadGarment() // same customer stays selected
  }

  // A phone held upright: the garment and customer are stacked (see narrowStack).
  const narrow = width < 600
  // While a try-on runs, the garment and customer can't be swapped.
  const generating = phase === 'generating'
  const resultName = customer ? `atelier-${customer.customerName.replace(/\s+/g, '-').toLowerCase()}.jpg` : 'atelier-tryon.jpg'

  return (
    <View style={{ flex: 1, backgroundColor: Colors.bg }}>
      <Page width="app" footer={<LegalFooter links={false} />}>

        {/* ── How a try-on works: all of it is in the "?", beside its own title ── */}
        {!garment && !customer && phase === 'idle' && (
          <View style={s.how}>
            <Text style={s.howText}>How a try-on works</Text>
            <StoreHelp />
          </View>
        )}

        {/* ── Primary actions ── */}
        <View style={s.actionRow}>
          <BigAction kind="customer" title="New Customer" hint="Create their folder and take their photo" onPress={() => router.push('/store/new-customer')} />
          <BigAction kind="garment" title="Upload Garment" hint="Pick the piece from this device’s gallery" onPress={() => uploadGarment()} />
        </View>
        {actionError && <Notice tone="error" text={actionError} onClose={() => setActionError(null)} />}

        {/* ── Garment + customer + actions ──
            Tap the garment to pick another from the device, tap the customer
            to choose someone else. Each can be emptied on its own. */}
        {(garment || customer) && (
          <Card variant="raised" style={s.work}>
            {narrow ? (
              // A phone: garment, then customer, each across the card: the
              // picture small on the left, its name and buttons beside it, so
              // nothing sits on top of the picture and the fields have room.
              <View style={s.narrowStack}>
                <View style={s.narrowCol}>
                  <Text style={[s.colLabel, s.colLabelNarrow]}>GARMENT</Text>
                  {garment ? (
                    <View style={s.narrowRow}>
                      <TouchableOpacity onPress={uploadGarment} disabled={generating} activeOpacity={0.85}
                        accessibilityRole="button" accessibilityLabel="Change the garment">
                        <Image source={{ uri: garment.dataUri }} style={s.narrowImg} resizeMode="contain" accessibilityLabel="The garment" />
                      </TouchableOpacity>
                      <View style={s.narrowSide}>
                        <Field
                          value={garment.name ?? ''}
                          onChangeText={(t) => setGarment({ ...garment, name: t })}
                          label="Product or brand" optional placeholder="e.g. Linen shirt"
                          containerStyle={{ marginTop: 0 }}
                        />
                        {!generating && (
                          <View style={s.narrowBtns}>
                            <PillButton variant="outline" size="sm" icon="swap" label="Change" style={s.narrowBtn} onPress={uploadGarment} accessibilityLabel="Change garment" />
                            <PillButton variant="outline" size="sm" icon="trash" label="Remove" style={s.narrowBtn} onPress={removeGarment} accessibilityLabel="Remove garment" />
                          </View>
                        )}
                      </View>
                    </View>
                  ) : (
                    <TouchableOpacity style={[s.workEmpty, s.choose, s.narrowEmpty]} onPress={uploadGarment} accessibilityRole="button" accessibilityLabel="Upload garment">
                      <Icon name="gallery" size={28} color={Colors.primaryDark} />
                      <Text style={s.chooseText}>Upload garment</Text>
                    </TouchableOpacity>
                  )}
                </View>
                <View style={s.narrowCol}>
                  <View style={s.colHead}>
                    <Text style={[s.colLabel, s.colLabelNarrow, { flex: 1 }]}>{customer ? 'CUSTOMER' : 'CHOOSE CUSTOMER'}</Text>
                    <StoreHelp />
                  </View>
                  {customer ? (
                    <View style={s.narrowRow}>
                      <TouchableOpacity onPress={() => setPickerOpen(true)} disabled={generating} activeOpacity={0.85}
                        accessibilityRole="button" accessibilityLabel={`Change customer (now ${customer.customerName})`}>
                        {customer.photoUrl
                          ? <Image source={{ uri: customer.photoUrl }} style={s.narrowImg} resizeMode="contain" accessibilityLabel={customer.customerName} />
                          : <View style={[s.narrowImg, s.workEmpty]}><Initials name={customer.customerName} size={30} /></View>}
                      </TouchableOpacity>
                      <View style={s.narrowSide}>
                        <Text style={s.narrowName} numberOfLines={2}>{customer.customerName}</Text>
                        {!customer.photoUrl && <Text style={s.muted}>No photo yet</Text>}
                        {!generating && (
                          <View style={s.narrowBtns}>
                            <PillButton variant="outline" size="sm" icon="swap" label="Change" style={s.narrowBtn} onPress={() => setPickerOpen(true)} accessibilityLabel="Change customer" />
                            <PillButton variant="outline" size="sm" icon="close" label="Clear" style={s.narrowBtn} onPress={clearCustomer} accessibilityLabel="Clear customer" />
                          </View>
                        )}
                      </View>
                    </View>
                  ) : foldersError && folders.length === 0 ? (
                    <Notice tone="error" text="Couldn’t load customers. Check the connection." actionLabel="Retry" onAction={loadFolders} />
                  ) : (
                    <CustomerListInline
                      folders={folders}
                      loading={foldersLoading}
                      onPick={onPick}
                      onNewCustomer={() => router.push('/store/new-customer')}
                      disabled={generating}
                      fit
                    />
                  )}
                </View>
              </View>
            ) : (
              <View style={s.workRow}>
                <View style={s.workCol}>
                  <View style={s.colHead}><Text style={s.colLabel}>GARMENT</Text></View>
                  {garment ? (
                    <View>
                      <TouchableOpacity onPress={uploadGarment} disabled={generating} activeOpacity={0.85} {...hoverProps('raise')}
                        accessibilityRole="button" accessibilityLabel="Change the garment" accessibilityHint="Pick another garment from this device">
                        <Image source={{ uri: garment.dataUri }} style={s.workImg} resizeMode="contain" accessibilityLabel="The garment" />
                      </TouchableOpacity>
                      {!generating && (
                        <ImageActions actions={[
                          { icon: 'swap', label: 'Change garment', onPress: uploadGarment },
                          { icon: 'trash', label: 'Remove garment', onPress: removeGarment },
                        ]} />
                      )}
                    </View>
                  ) : (
                    <TouchableOpacity style={[s.workImg, s.workEmpty, s.choose]} onPress={uploadGarment} {...hoverProps('card')} accessibilityRole="button" accessibilityLabel="Upload garment">
                      <Icon name="gallery" size={32} color={Colors.primaryDark} />
                      <Text style={s.chooseText}>Upload garment</Text>
                    </TouchableOpacity>
                  )}
                  {garment && (
                    <Field
                      value={garment.name ?? ''}
                      onChangeText={(t) => setGarment({ ...garment, name: t })}
                      placeholder="Product or brand (optional)"
                      containerStyle={{ marginTop: 0 }}
                      accessibilityLabel="Product or brand"
                    />
                  )}
                </View>
                <View style={s.workCol}>
                  <View style={s.colHead}>
                    <Text style={[s.colLabel, { flexShrink: 1 }]} numberOfLines={1}>{customer ? customer.customerName.toUpperCase() : 'CHOOSE CUSTOMER'}</Text>
                    <StoreHelp />
                  </View>
                  {customer ? (
                    <View>
                      <TouchableOpacity onPress={() => setPickerOpen(true)} disabled={generating} activeOpacity={0.85} {...hoverProps('raise')}
                        accessibilityRole="button" accessibilityLabel={`Change customer (now ${customer.customerName})`}>
                        {customer.photoUrl
                          ? <Image source={{ uri: customer.photoUrl }} style={s.workImg} resizeMode="contain" accessibilityLabel={customer.customerName} />
                          : <View style={[s.workImg, s.workEmpty]}><Initials name={customer.customerName} size={44} /><Text style={s.muted}>No photo yet</Text></View>}
                      </TouchableOpacity>
                      {!generating && (
                        <ImageActions actions={[
                          { icon: 'swap', label: 'Change customer', onPress: () => setPickerOpen(true) },
                          { icon: 'close', label: 'Clear customer', onPress: clearCustomer },
                        ]} />
                      )}
                    </View>
                  ) : foldersError && folders.length === 0 ? (
                    <View style={[s.workImg, s.workEmpty, { padding: Space.base }]}>
                      <Notice tone="error" text="Couldn’t load customers. Check the connection." actionLabel="Retry" onAction={loadFolders} />
                    </View>
                  ) : (
                    // With a garment up and no customer yet, the customers are listed
                    // right here: one tap picks one, no sheet to open first.
                    <CustomerListInline
                      folders={folders}
                      loading={foldersLoading}
                      onPick={onPick}
                      onNewCustomer={() => router.push('/store/new-customer')}
                      disabled={generating}
                      fit={folders.length <= FEW_CUSTOMERS}
                    />
                  )}
                </View>
              </View>
            )}

            {phase === 'idle' && customer && !garment && (
              <View style={s.stack}>
                <PillButton label="Upload garment" icon="gallery" onPress={uploadGarment} />
              </View>
            )}

            {phase === 'idle' && customer && garment && planEnded && (
              <Notice tone="error" title="Your plan has ended"
                text="Try-ons and Size Assist are paused until the plan is renewed. Customers and their results stay available."
                actionLabel="Open Plan & Credits" onAction={() => router.navigate('/store/plan')} />
            )}

            {phase === 'idle' && customer && garment && !planEnded && notActivated && (
              <Notice tone="warning" title="Choose a plan to activate your store"
                text="Try-ons and Size Assist start once your store has a plan. You can add customers and their photos now."
                actionLabel="Open Plan & Credits" onAction={() => router.navigate('/store/plan')} />
            )}

            {phase === 'idle' && customer && garment && !planEnded && !notActivated && (
              <View style={s.stack}>
                {features.tryon && (
                  outOfCredits ? (
                    <Notice tone="error" title="Credits used up" text="Choose a plan or top-up to keep trying on."
                      actionLabel="Open Plan & Credits" onAction={() => router.navigate('/store/plan')} />
                  ) : (
                    <PillButton variant="quasar" label="Try it on · 1 credit" icon="tryOn" onPress={generate} />
                  )
                )}
                {features.size && sizeState === 'idle' && (
                  <PillButton variant="outline" ring label="Size Assist" icon="size" onPress={() => runSize(customer, null)} />
                )}
              </View>
            )}

            {phase === 'generating' && customer && (
              <View style={s.generatingRow}>
                <ActivityIndicator color={Colors.primaryDark} />
                <Text style={s.muted}>Creating {firstName(customer.customerName)}’s try-on. This takes 15–30 seconds.</Text>
              </View>
            )}

            {phase === 'failed' && failure && (
              <View style={s.stack}>
                {failure.toPlan || (customer && !customer.photoPath)
                  ? <Notice tone="error" text={failure.message} />
                  : <TryOnFailed message={failure.message} who="customer" />}
                {failure.toPlan ? (
                  <PillButton label="Open Plan & Credits" onPress={() => router.navigate('/store/plan')} />
                ) : customer && !customer.photoPath ? (
                  <PillButton label={`Open ${firstName(customer.customerName)}’s folder`} onPress={() => router.push(`/store/customer/${customer.id}`)} />
                ) : (
                  <PillButton variant="quasar" label="Try again" icon="refresh" onPress={generate} />
                )}
              </View>
            )}

          </Card>
        )}

        {/* ── Result ── */}
        {phase === 'generating' && (
          <Card variant="raised" style={s.resultCard}>
            <View style={s.resultHead}><Tag label="AI try-on" tone="dark" /></View>
            <TryOnProgress style={s.progress}>
              {customer && <RotatingNarration lines={tryOnLines(firstName(customer.customerName))} />}
            </TryOnProgress>
          </Card>
        )}
        {phase === 'result' && resultImage && customer && garment && (
          <Card variant="raised" style={s.resultCard}>
            <View style={s.resultHead}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: Space.sm, flex: 1, minWidth: 200 }}>
                <Tag label="AI try-on" tone="dark" />
                <Text style={s.resultFor} numberOfLines={1}>for {customer.customerName}</Text>
              </View>
              <PillButton variant="outline" size="sm" icon="fullscreen" label="Show customer" onPress={() => setPresenting(true)} />
              <Segmented
                options={[{ value: 'tryon', label: 'Try-on' }, { value: 'original', label: 'Original' }] as const}
                value={showOriginal ? 'original' : 'tryon'} onChange={(v) => setShowOriginal(v === 'original')} size="sm"
                style={{ minWidth: 220 }}
              />
            </View>
            <Image
              source={{ uri: showOriginal ? (customer.photoUrl ?? resultImage) : resultImage }}
              style={s.resultImg}
              resizeMode="contain"
              accessibilityLabel={showOriginal ? `${customer.customerName}’s photo` : `${customer.customerName} wearing the garment`}
            />
            {resultId
              ? <View style={s.saved}><Icon name="success" size={16} color={Colors.success} /><Text style={s.savedText}>Saved to {customer.customerName}’s folder</Text></View>
              : saveError
                ? <Notice tone="error" text={saveError} actionLabel="Retry" onAction={() => saveResult(resultImage)} />
                : <Text style={[s.muted, { textAlign: 'center' }]}>Saving to the folder…</Text>}

            <View style={s.btnRow}>
              <PillButton label="Share" icon="share" size="md" style={s.flexBtn}
                onPress={() => shareImage(resultImage, resultName, `${customer.customerName} — Atelier try-on`).then(() => reportShared(customer.id, 'share')).catch((e) => setActionError(e?.message ?? 'Could not share.'))} />
              <PillButton variant="outline" label="Download" icon="download" size="md" style={s.flexBtn}
                onPress={() => downloadImage(resultImage, resultName).then(() => reportShared(customer.id, 'download')).catch((e) => setActionError(e?.message ?? 'Could not download.'))} />
              <PillButton variant="outline" label="Send on WhatsApp" icon="whatsapp" size="md" style={s.flexBtn}
                disabled={!resultId} disabledReason={saveError ? 'Save the result to the folder first.' : 'Saving to the folder, a moment…'}
                onPress={sendWhatsApp} />
            </View>
            <View style={s.btnRow}>
              <PillButton variant="outline" label="Try another garment" icon="gallery" size="md" style={s.flexBtn} onPress={tryAnotherGarment} />
              {features.size && sizeState === 'idle' && (
                <PillButton variant="outline" ring label="Size Assist" icon="size" size="md" style={s.flexBtn} onPress={() => runSize(customer, resultId)} />
              )}
            </View>
            <ReportResult key={resultId ?? 'unsaved'} feature="tryon" refId={resultId} style={{ alignSelf: 'center' }} />
          </Card>
        )}

        {/* ── Size Assist ── */}
        {sizeState !== 'idle' && customer && (
          <Card style={s.stack}>
            <Text style={s.colLabel}>SIZE ASSIST · {customer.customerName.toUpperCase()}</Text>
            {sizeState === 'loading' && (
              <View style={s.generating}>
                <ActivityIndicator color={Colors.primaryDark} />
                <Text style={s.narration}>Reading the size chart and fabric…</Text>
              </View>
            )}
            {sizeState === 'needsMeasurements' && (
              <View style={s.stack}>
                <Text style={s.body}>{customer.customerName} has no measurements yet. Add them to their folder, then run Size Assist again.</Text>
                <PillButton label="Add measurements" icon="edit" onPress={() => router.push(`/store/customer/${customer.id}`)} />
              </View>
            )}
            {sizeState === 'error' && (
              <View style={s.stack}>
                <Notice tone="error" text={sizeError ?? 'Size Assist is unavailable right now.'} />
                <PillButton label="Try again" icon="refresh" onPress={() => runSize(customer, resultId)} />
              </View>
            )}
            {sizeState === 'done' && sizeResult && (
              <View style={s.sizeRow}>
                <Text style={s.sizeBig}>{sizeResult.size}</Text>
                <View style={{ flex: 1, gap: Space.sm, minWidth: 220 }}>
                  <Text style={s.body}>{sizeResult.explanation}</Text>
                  {!!sizeResult.caveat && <Text style={s.muted}>{sizeResult.caveat}</Text>}
                  {sizeResult.confidence === 'low' && (
                    <Notice tone="warning" text="Size and fabric aren’t clear on this image. A photo with the size label gives a reliable call." />
                  )}
                  <ReportResult feature="size" refId={resultId} />
                </View>
              </View>
            )}
          </Card>
        )}

        {/* ── Recent customers ── */}
        <View style={s.section}>
          <SectionHeader title="Recent customers" detail="Folders are kept for 15 days"
            action={folders.length > 0 ? { label: 'See all', onPress: () => router.navigate('/store/customers') } : undefined} />
          {foldersLoading ? (
            <View style={s.strip}>{[0, 1, 2, 3].map((i) => <View key={i} style={s.chip}><Skeleton width={110} height={142} radius={Radius.md} /><Skeleton width={80} height={10} /></View>)}</View>
          ) : foldersError ? (
            <Notice tone="error" text="Couldn’t load customers. Check the connection." actionLabel="Retry" onAction={loadFolders} />
          ) : folders.length === 0 ? (
            <Card variant="sunken"><Text style={s.muted}>No customers yet. Tap New customer when someone walks in.</Text></Card>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.stripScroll} contentContainerStyle={[s.strip, s.stripRoom]}>
              {folders.slice(0, 12).map((f) => (
                <TouchableOpacity key={f.id} style={s.chip} {...hoverProps('card')} onPress={() => router.push(`/store/customer/${f.id}`)} accessibilityRole="button" accessibilityLabel={`Open ${f.customerName}’s folder`}>
                  {f.photoUrl
                    ? <Image source={{ uri: f.photoUrl }} style={s.chipImg} />
                    : <View style={[s.chipImg, s.chipEmpty]}><Initials name={f.customerName} /></View>}
                  <Text style={s.chipName} numberOfLines={1}>{f.customerName}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>

      </Page>

      <CustomerPicker
        visible={pickerOpen}
        folders={folders}
        loading={foldersLoading}
        onPick={onPick}
        onNewCustomer={() => { setPickerOpen(false); router.push('/store/new-customer') }}
        onClose={() => setPickerOpen(false)}
      />

      {phase === 'result' && resultImage && customer && (
        <Presenter
          visible={presenting}
          name={customer.customerName}
          before={customer.photoUrl}
          after={resultImage}
          onClose={() => setPresenting(false)}
          onDownload={() => downloadImage(resultImage, resultName).then(() => reportShared(customer.id, 'download')).catch((e) => setActionError(e?.message ?? 'Could not download.'))}
          onShare={() => shareImage(resultImage, resultName, `${customer.customerName} — Atelier try-on`).then(() => reportShared(customer.id, 'share')).catch((e) => setActionError(e?.message ?? 'Could not share.'))}
          onWhatsApp={resultId ? sendWhatsApp : undefined}
        />
      )}
    </View>
  )
}

/**
 * The two ways to start, told apart by fill, icon colour and badge: New
 * Customer on mist with dots, a purple icon and a camera; Upload Garment on
 * white, a mist icon and an upload arrow. Side by side there is room for the
 * drawing beside the words; on phones and iPads it sits above them.
 */
function BigAction({ kind, title, hint, onPress }: { kind: 'customer' | 'garment'; title: string; hint: string; onPress: () => void }) {
  useTheme()
  const wide = useWindowDimensions().width >= 900
  const customer = kind === 'customer'
  return (
    <TouchableOpacity style={[s.bigAction, customer && s.bigMist, !wide && s.bigNarrow]} {...hoverProps('card')} onPress={onPress} activeOpacity={0.88} accessibilityRole="button">
      {/* Clipped apart from the card, so the card keeps its hover shadow. */}
      <View style={s.bigArt} pointerEvents="none">
        {customer && <DotGrid />}
        <View style={[s.bigCircle, wide ? s.bigCircleLow : s.bigCircleHigh, customer ? s.bigRing : s.bigDisc]} />
        <View style={[s.bigCards, wide ? s.bigCardsWide : s.bigCardsNarrow]}>
          <StackedCards kind={customer ? 'person' : 'shirt'} badge={customer ? 'camera' : 'up'} size={wide ? 96 : 84} />
        </View>
      </View>
      <IconDisc icon={customer ? 'newCustomer' : 'gallery'} tone={customer ? 'accent' : 'mist'} size={48} />
      <View style={{ gap: Space.xs }}>
        <Title size="h2">{title}</Title>
        <View style={s.bigHintRow}>
          <Text style={s.bigHint}>{hint}</Text>
          <Icon name="arrowRight" size={16} color={Colors.accentText} />
        </View>
      </View>
    </TouchableOpacity>
  )
}

const HELP_STEPS: [string, string][] = [
  ['New customer', 'Create their folder, get their consent and photograph them, head to feet.'],
  ['Upload garment', 'Pick the piece from this device’s gallery: the garment on its own, clear and not cut off.'],
  ['Try it on', 'Choose the customer and tap Try it on. One try-on uses one credit and is saved to their folder.'],
  ['Show the customer', 'Open the result full screen to show them before and after, then download or share it.'],
]

/** The "?" on this page: the steps, and what makes a good customer photo. */
function StoreHelp({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <HelpButton title="How a try-on works" label="How it works" tone="mist" style={style}>
      <HelpSteps steps={HELP_STEPS} />
      <PhotoGuide who="customer" />
    </HelpButton>
  )
}

/** Round buttons on a garment / customer picture: change it, or take it off the card. */
function ImageActions({ actions }: { actions: { icon: IconName; label: string; onPress: () => void }[] }) {
  useTheme()
  return (
    <View style={s.imgActions}>
      {actions.map((a) => (
        <TouchableOpacity key={a.label} style={s.imgAction} onPress={a.onPress} {...hoverProps('icon', a.label)}
          accessibilityRole="button" accessibilityLabel={a.label} hitSlop={6}>
          <Icon name={a.icon} size={18} color={Colors.textOnDark} />
        </TouchableOpacity>
      ))}
    </View>
  )
}

/**
 * The result for the customer to see: full screen, their photo and the try-on
 * side by side (one above the other on a phone held upright), with Download
 * and Share.
 */
function Presenter({ visible, name, before, after, onClose, onDownload, onShare, onWhatsApp }: {
  visible: boolean; name: string; before: string | null | undefined; after: string
  onClose: () => void; onDownload: () => void; onShare: () => void
  /** Shown once the result is saved to the folder (the link points at it). */
  onWhatsApp?: () => void
}) {
  useTheme()
  const { width, height } = useWindowDimensions()
  const stacked = width < 640 && height > width
  const pane = (label: string, uri: string | null | undefined, alt: string) => (
    <View style={[x.pane, stacked && x.paneStacked]}>
      <Text style={x.paneLabel}>{label}</Text>
      {uri
        ? <Image source={{ uri }} style={x.img} resizeMode="contain" accessibilityLabel={alt} />
        : <View style={[x.img, x.imgEmpty]}><Initials name={name} size={56} /></View>}
    </View>
  )
  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <SafeAreaView style={x.safe}>
        <View style={x.top}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={x.kicker}>ATELIER  ·  AI TRY-ON</Text>
            <Title size="h2" tone="light" numberOfLines={1}>{name}</Title>
          </View>
          <TouchableOpacity onPress={onClose} style={x.close} {...hoverProps('icon', 'Close')} accessibilityRole="button" accessibilityLabel="Close" hitSlop={10}>
            <Icon name="close" size={22} color={Colors.textOnDark} />
          </TouchableOpacity>
        </View>
        <View style={[x.panes, stacked && x.panesStacked]}>
          {pane('BEFORE', before, `${name}’s photo`)}
          {pane('AFTER', after, `${name} wearing the garment`)}
        </View>
        <View style={x.actions}>
          <PillButton variant="light" label="Download" icon="download" size="md" onPress={onDownload} style={x.btn} />
          <PillButton variant="ghost" label="Share" icon="share" size="md" onPress={onShare} style={[x.btn, x.ghost]} />
          {onWhatsApp && <PillButton variant="ghost" label="Send on WhatsApp" icon="whatsapp" size="md" onPress={onWhatsApp} style={[x.btn, x.ghost]} />}
        </View>
      </SafeAreaView>
    </Modal>
  )
}

const x = themed(() => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.bgDark, padding: Space.lg, gap: Space.base },
  top: { flexDirection: 'row', alignItems: 'center', gap: Space.md },
  kicker: { ...Typography.label, color: Colors.textOnDarkMuted },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(236,228,225,0.12)' },
  panes: { flex: 1, flexDirection: 'row', gap: Space.base, minHeight: 0 },
  panesStacked: { flexDirection: 'column' },
  pane: { flex: 1, minWidth: 0, minHeight: 0, gap: Space.sm },
  paneStacked: {},
  paneLabel: { ...Typography.label, color: Colors.textOnDarkMuted, textAlign: 'center' },
  img: { flex: 1, width: '100%', borderRadius: Radius.lg, backgroundColor: 'rgba(236,228,225,0.06)' },
  imgEmpty: { alignItems: 'center', justifyContent: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: Space.md },
  btn: { minWidth: 200 },
  ghost: { borderColor: 'rgba(236,228,225,0.35)' },
}))

/** What staff and the customer read while the try-on is drawn (15–30 seconds). */
const tryOnLines = (name: string) => [
  `Draping the garment to ${name}’s proportions…`,
  'Letting the fabric fall just so…',
  'Pinning the hem — no needles involved…',
  'Setting the light so the colours stay true…',
  'Asking the mirror for a second opinion…',
  'Smoothing every crease. No iron required…',
]

/** One line at a time, fading into the next every few seconds, round and round. */
function RotatingNarration({ lines, every = 3200 }: { lines: string[]; every?: number }) {
  useTheme()
  const [i, setI] = useState(0)
  const fade = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const native = Platform.OS !== 'web'
    const t = setInterval(() => {
      Animated.timing(fade, { toValue: 0, duration: 250, useNativeDriver: native }).start(() => {
        setI((n) => (n + 1) % lines.length)
        Animated.timing(fade, { toValue: 1, duration: 250, useNativeDriver: native }).start()
      })
    }, every)
    return () => clearInterval(t)
  }, [every, fade, lines.length])
  return (
    <Animated.Text style={[s.narration, { opacity: fade }]} accessibilityLiveRegion="polite">{lines[i]}</Animated.Text>
  )
}

const s = themed(() => StyleSheet.create({
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.base },
  bigAction: {
    flexGrow: 1, flexShrink: 1, minWidth: 0, flexBasis: 280, minHeight: 196, gap: Space.lg, justifyContent: 'space-between',
    backgroundColor: Colors.bgCard, borderRadius: Radius.xl, padding: Space.lg,
    borderWidth: 1, borderColor: Colors.border,
  },
  bigNarrow: { minHeight: 208 },
  bigMist: { backgroundColor: Colors.bgSubtle, borderColor: Colors.bgSubtle },
  bigArt: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: Radius.xl - 1, overflow: 'hidden' },
  bigCircle: { position: 'absolute', width: 190, height: 190, borderRadius: 95, right: -52 },
  bigCircleLow: { bottom: -56 },
  bigCircleHigh: { top: -58 },
  bigRing: { borderWidth: 1, borderColor: Colors.caramel, opacity: 0.55 },
  bigDisc: { backgroundColor: Colors.bgSubtle },
  bigCards: { position: 'absolute', right: 30 },
  bigCardsWide: { top: 0, bottom: 0, justifyContent: 'center' },
  bigCardsNarrow: { top: 16, right: 20 },
  bigHintRow: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  bigHint: { ...Typography.bodySmall, color: Colors.textMuted, flexShrink: 1 },

  section: { gap: Space.base },
  strip: { gap: Space.md, flexDirection: 'row' },
  // A scrolling row cuts off whatever leaves its box, and a card lifts and casts a shadow on
  // hover. The row is padded to hold both, and pulled out by the same amount so nothing moves.
  stripRoom: { paddingTop: Space.md, paddingBottom: Space.xxl, paddingHorizontal: Space.base },
  stripScroll: { marginTop: -Space.md, marginBottom: -Space.xxl, marginHorizontal: -Space.base },
  chip: { width: 128, gap: Space.sm, padding: Space.sm, paddingBottom: Space.md, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, backgroundColor: Colors.bgCard },
  chipImg: { width: 110, height: 142, borderRadius: Radius.md, backgroundColor: Colors.bgSubtle },
  chipEmpty: { alignItems: 'center', justifyContent: 'center' },
  chipName: { ...Typography.bodySmall, ...Weight.semibold, paddingHorizontal: Space.xs },

  work: { padding: Space.lg, gap: Space.lg },
  narrowStack: { gap: Space.lg },
  // Each block as tall as what is in it. (workCol's flex: 1 made the two the same
  // height here: a gap under the garment, and a customer list running off the card.)
  narrowCol: { gap: Space.sm },
  narrowRow: { flexDirection: 'row', gap: Space.base, alignItems: 'flex-start' },
  narrowImg: { width: 112, aspectRatio: 3 / 4, borderRadius: Radius.md, backgroundColor: Colors.bgSubtle },
  narrowSide: { flex: 1, minWidth: 0, gap: Space.sm },
  narrowBtns: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  // They fill their row, so the edges line up with the field above.
  narrowBtn: { flexGrow: 1 },
  narrowName: { ...Typography.h3 },
  narrowEmpty: { height: 112, borderRadius: Radius.lg },
  colLabelNarrow: { fontSize: 13, lineHeight: 18 },
  workRow: { flexDirection: 'row', gap: Space.base },
  workCol: { flex: 1, minWidth: 0, gap: Space.sm },
  colLabel: { ...Typography.label },
  colHead: { minHeight: 28, flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  workImg: { width: '100%', aspectRatio: 3 / 4, borderRadius: Radius.lg, backgroundColor: Colors.bgSubtle },
  workEmpty: { alignItems: 'center', justifyContent: 'center', gap: Space.sm },
  choose: { borderWidth: 1.5, borderStyle: 'dashed', borderColor: Colors.primary, backgroundColor: Colors.primarySubtle },
  chooseText: { ...Typography.bodySmall, ...Weight.semibold, color: Colors.secondary },
  imgActions: { position: 'absolute', top: Space.sm, right: Space.sm, flexDirection: 'row', gap: Space.sm },
  imgAction: {
    width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(40,32,26,0.78)',
  },

  stack: { gap: Space.md },
  body: { ...Typography.body },
  muted: { ...Typography.bodySmall, color: Colors.textMuted },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.md },
  flexBtn: { flexGrow: 1, flexBasis: 180 },

  generating: { alignItems: 'center', gap: Space.sm, paddingVertical: Space.lg },
  generatingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Space.sm, paddingVertical: Space.sm },
  progress: { maxHeight: 760, alignSelf: 'center' },
  narration: { ...Typography.h3, textAlign: 'center' },

  resultCard: { padding: Space.lg, gap: Space.base },
  resultHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Space.md },
  resultFor: { ...Typography.h3, flexShrink: 1 },
  resultImg: { width: '100%', aspectRatio: 3 / 4, maxHeight: 760, borderRadius: Radius.lg, backgroundColor: Colors.bgSubtle, overflow: 'hidden' },
  saved: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Space.xs },
  savedText: { ...Typography.bodySmall, ...Weight.medium, color: Colors.success },

  sizeRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Space.lg },
  sizeBig: { ...Typography.numeral, fontSize: 64, lineHeight: 70 },

  how: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  howText: { ...Typography.h3 },
}))
