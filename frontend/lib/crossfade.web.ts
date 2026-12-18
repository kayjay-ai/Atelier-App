// react-dom ships with react-native-web; the app has no types for it, so name
// the one function used here.
const { flushSync } = require('react-dom') as { flushSync: (fn: () => void) => void }

// The browser snapshots the page, React redraws it at once (flushSync), and
// the two dissolve into each other. Its timing is in app/+html.tsx
// (::view-transition-*). Browsers without View Transitions fall back to the
// veil in lib/themeTransition.tsx.

/** Run `update` inside a crossfade of the whole page. False when this browser can't. */
export function crossfade(update: () => void): boolean {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') return false
  try {
    document.startViewTransition(() => { flushSync(update) })
    return true
  } catch {
    return false
  }
}
