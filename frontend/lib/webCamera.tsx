import { createElement, useEffect, useRef, useState } from 'react'
import { View, Text, Image, StyleSheet, Platform, useWindowDimensions } from 'react-native'
import { create } from 'zustand'
import { Colors, Typography, Space, Radius, Weight, themed, useTheme } from './theme'
import { Notice, PillButton, Segmented, Sheet } from './ui'

// The camera for the web app on a laptop or desktop. Phones and tablets open
// their own camera app from the browser's file input (expo-image-picker), but
// a computer's browser ignores that and shows a file picker. So on a computer
// "Take a photo" opens this window instead: a live preview from the webcam, an
// optional self-timer (a head-to-feet photo needs time to step back), then
// Retake or Use photo. Mounted once at the root (<WebCameraHost />), like the
// dialogs and the email chooser.

/** A JPEG data URI, null when closed, or 'upload' for "Choose a file instead". */
export type WebcamResult = string | null | 'upload'
interface Request { quality: number; resolve: (r: WebcamResult) => void }
const useCam = create<{ req: Request | null }>(() => ({ req: null }))

/** True in a computer's browser that can use a camera (never on phones or tablets). */
export function webcamPreferred(): boolean {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return false
  const ua = navigator.userAgent
  const touchDevice = /Android|iPhone|iPad|iPod|Mobile/i.test(ua)
    || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) // iPadOS Safari says it's a Mac
    || !!window.matchMedia?.('(pointer: coarse)').matches
  return !touchDevice
}

/** Open the camera window; resolves when it closes. */
export function captureFromWebcam(quality = 0.85): Promise<WebcamResult> {
  return new Promise((resolve) => {
    useCam.getState().req?.resolve(null)
    useCam.setState({ req: { quality, resolve } })
  })
}

export function WebCameraHost() {
  useTheme()
  const req = useCam((s) => s.req)
  if (Platform.OS !== 'web' || !req) return null
  return <CameraSheet req={req} />
}

function cameraError(e: unknown): string {
  const name = (e as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access is blocked. Allow the camera for this site (the camera icon in the address bar), then try again. Or choose a photo file instead.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this computer. Choose a photo file instead.'
  if (name === 'NotReadableError') return 'Another app is using the camera (a video call?). Close it and try again, or choose a photo file instead.'
  return 'The camera couldn’t start. Try again, or choose a photo file instead.'
}

const SHEET_WIDTH = 760
/** Everything in the window except the preview: title, hint, buttons, paddings and gaps (with room to spare). */
const CONTROLS_HEIGHT = 310

const TIMERS = [
  { value: '0', label: 'Off' },
  { value: '3', label: '3 s' },
  { value: '10', label: '10 s' },
] as const
type TimerValue = (typeof TIMERS)[number]['value']

function CameraSheet({ req }: { req: Request }) {
  useTheme()
  const video = useRef<HTMLVideoElement | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const [phase, setPhase] = useState<'starting' | 'live' | 'shot' | 'error'>('starting')
  const [error, setError] = useState('')
  const [shot, setShot] = useState<string | null>(null)
  const [timer, setTimer] = useState<TimerValue>('3')
  const [count, setCount] = useState(0) // seconds left on the self-timer; 0 = not counting
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState<string | null>(null) // null = the front ("user") camera
  const [attempt, setAttempt] = useState(0)

  // The preview is as big as fits: 16:9 at the window's width, but never so
  // tall that the buttons below it fall out of the window on a short screen.
  const win = useWindowDimensions()
  const innerWidth = Math.min(SHEET_WIDTH, win.width - 2 * Space.base) - 2 * Space.lg
  const frameHeight = Math.max(160, Math.min(innerWidth * 9 / 16, win.height * 0.9 - CONTROLS_HEIGHT))

  const stop = () => {
    stream.current?.getTracks().forEach((t) => t.stop())
    stream.current = null
  }
  const finish = (result: WebcamResult) => {
    stop()
    req.resolve(result)
    if (useCam.getState().req === req) useCam.setState({ req: null })
  }

  // Start (or switch) the camera.
  useEffect(() => {
    let cancelled = false
    setPhase('starting')
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 } }
    navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId }, ...size } : { facingMode: 'user', ...size },
      audio: false,
    }).then(async (s) => {
      if (cancelled) { s.getTracks().forEach((t) => t.stop()); return }
      stop()
      stream.current = s
      if (video.current) {
        video.current.srcObject = s
        // Not awaited: Chrome only settles play() once a frame is drawn.
        video.current.play().catch(() => {})
      }
      setPhase('live')
      // Device names are only readable once the camera is allowed.
      const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
      if (!cancelled) setCameras(all)
    }).catch((e) => {
      if (cancelled) return
      setError(cameraError(e))
      setPhase('error')
    })
    return () => { cancelled = true }
  }, [deviceId, attempt])

  // Turn the camera off when the window goes away.
  useEffect(() => stop, [])

  function snap() {
    const v = video.current
    if (!v || !v.videoWidth) return
    const canvas = document.createElement('canvas')
    canvas.width = v.videoWidth
    canvas.height = v.videoHeight
    // Not mirrored: the photo shows the person as others see them (the preview is mirrored like a mirror).
    canvas.getContext('2d')?.drawImage(v, 0, 0)
    setShot(canvas.toDataURL('image/jpeg', req.quality))
    setPhase('shot')
  }

  // The self-timer.
  useEffect(() => {
    if (count <= 0) return
    const t = setTimeout(() => {
      if (count === 1) { setCount(0); snap() } else setCount(count - 1)
    }, 1000)
    return () => clearTimeout(t)
  }, [count])

  const takePhoto = () => (timer === '0' ? snap() : setCount(Number(timer)))

  function switchCamera() {
    const current = stream.current?.getVideoTracks()[0]?.getSettings().deviceId
    const i = cameras.findIndex((c) => c.deviceId === current)
    setDeviceId(cameras[(i + 1) % cameras.length].deviceId)
  }

  return (
    <Sheet visible title="Take a photo" onClose={() => finish(null)} width={SHEET_WIDTH}>
      <View style={[s.frame, { height: frameHeight }]}>
        {createElement('video', {
          ref: video, autoPlay: true, playsInline: true, muted: true, 'aria-label': 'Camera preview',
          // Kept rendered (a hidden <video> never starts in Chrome); see-through until live.
          style: {
            position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', objectFit: 'contain',
            transform: 'scaleX(-1)', opacity: phase === 'live' ? 1 : 0,
          },
        })}
        {phase === 'shot' && shot && (
          <Image source={{ uri: shot }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityLabel="The photo you took" />
        )}
        {phase === 'starting' && <Text style={s.frameText}>Starting the camera… allow it if your browser asks.</Text>}
        {phase === 'error' && <Text style={s.frameText}>Camera off</Text>}
        {count > 0 && (
          <View style={s.countWrap} pointerEvents="none">
            <Text style={s.count} accessibilityLiveRegion="assertive">{count}</Text>
          </View>
        )}
      </View>

      {phase === 'error' ? (
        <>
          <Notice tone="error" text={error} />
          <View style={s.row}>
            <PillButton variant="outline" size="md" label="Choose a file instead" icon="upload" onPress={() => finish('upload')} />
            <PillButton size="md" label="Try again" icon="refresh" onPress={() => setAttempt((n) => n + 1)} />
          </View>
        </>
      ) : phase === 'shot' ? (
        <View style={s.row}>
          <PillButton variant="outline" size="md" label="Retake" icon="refresh" onPress={() => { setShot(null); setPhase('live') }} />
          <PillButton size="md" label="Use photo" icon="check" onPress={() => finish(shot)} />
        </View>
      ) : (
        <>
          <Text style={s.hint}>
            Stand back so you’re in the frame from head to feet, with your arms slightly away from your body. The timer gives you time to step back.
          </Text>
          <View style={s.row}>
            <Segmented size="sm" options={TIMERS} value={timer} onChange={setTimer} disabled={count > 0} accessibilityLabel="Self-timer"
              style={s.timer} />
            <View style={s.spacer} />
            {cameras.length > 1 && count === 0 && (
              <PillButton variant="outline" size="md" label="Switch camera" icon="cameraFlip" onPress={switchCamera} disabled={phase !== 'live'} />
            )}
            {count > 0
              ? <PillButton variant="outline" size="md" label="Cancel timer" icon="close" onPress={() => setCount(0)} />
              : <PillButton size="md" label="Take photo" icon="takePhoto" onPress={takePhoto} disabled={phase !== 'live'} />}
          </View>
          <PillButton variant="ghost" size="sm" label="Choose a file instead" onPress={() => finish('upload')} style={{ alignSelf: 'center' }} />
        </>
      )}
    </Sheet>
  )
}

const s = themed(() => StyleSheet.create({
  frame: {
    // Height set from the window (CameraSheet): 16:9 like laptop webcams, or less on short screens.
    width: '100%', backgroundColor: '#1F1D1C', borderRadius: Radius.lg,
    overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
  },
  frameText: { ...Typography.bodySmall, color: Colors.textOnDark, textAlign: 'center', paddingHorizontal: Space.lg },
  countWrap: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.25)' },
  count: { ...Weight.semibold, fontSize: 96, lineHeight: 110, color: '#FFFFFF' },
  hint: { ...Typography.caption, color: Colors.textMuted },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Space.sm, justifyContent: 'flex-end' },
  spacer: { flex: 1 },
  timer: { flexShrink: 0, minWidth: 200 },
}))
