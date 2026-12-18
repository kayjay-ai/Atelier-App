// iOS / Android: no snapshot crossfade; lib/themeTransition.tsx fades a veil instead.
// The web version (crossfade.web.ts) uses the browser's View Transitions.

/** Run `update` inside a crossfade of the whole page. False when this platform can't. */
export function crossfade(_update: () => void): boolean {
  return false
}
