import type { PropsWithChildren } from 'react'
import { ScrollViewStyleReset } from 'expo-router/html'

// Web-only HTML shell (static output). Adds the NexoQuasar Atelier icons so the
// browser tab and "Add to Home Screen" (iPad: apple-touch-icon, Android:
// manifest) show the gold Q on a dark tile, matching the native app icon.
//
// It also loads the typefaces (lib/theme.ts): Outfit 400/500/600, subset to
// Latin in public/fonts (SIL OFL, licence alongside), and Alta, as one family
// each so CSS font-weight picks the right file.
//
// Light / dark: the colours below are the page's own (behind the app, the text
// selection, focus rings, placeholders), per scheme, kept in step with the
// palettes in lib/theme.ts. SCHEME_SCRIPT runs before the first paint and puts
// the scheme saved on this device on <html data-theme>, so a dark page never
// flashes white. The static HTML is drawn light; until the app has switched
// to dark (data-theme-ready), a dark page shows only its background.

const FACES = [
  ['Outfit', 400, 'outfit-400'],
  ['Outfit', 500, 'outfit-500'],
  ['Outfit', 600, 'outfit-600'],
  ['Alta', 400, 'alta-400'],
] as const

// The key and values setColorScheme (lib/theme.ts) saves.
const SCHEME_SCRIPT = `try{var t=localStorage.getItem('atelier.colorScheme');if(t==='dark'||t==='light'){var h=document.documentElement;h.setAttribute('data-theme',t);h.style.colorScheme=t;if(t==='dark'){var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content','#171717')}}}catch(e){}`

const css = `
${FACES.map(([family, weight, file]) => `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:swap;src:url("/fonts/${file}.woff") format("woff");}`).join('\n')}
/* Ask for 700 and get the semibold file, not a smeared copy. */
@font-face{font-family:"Outfit";font-style:normal;font-weight:700;font-display:swap;src:url("/fonts/outfit-600.woff") format("woff");}
:root{--page:#FFFFFF;--ink:#564439;--select:#E3DAFA;--select-ink:#28201A;--faint:#A6978E;
--tint:#F6F1EF;--tint-strong:#E2D6D0;--fill-hover:#5835BF;--accent-tint-hover:#E1D7FA;--danger-tint-hover:#F2D8D2;--danger-hover:#8F3524;--card-edge:#A8826A;--caution-hover:#E0912A;--light-hover:#FFFFFF;
--lift:0px 12px 28px rgba(40,32,26,.14);--lift-sm:0px 4px 12px rgba(40,32,26,.18);--field:#FFFFFF;--hover-filter:brightness(.96);--drop:0px 8px 14px rgba(40,32,26,.2);--tip-bg:#28201A;--tip-ink:#ECE4E1;}
html[data-theme="dark"]{--page:#171717;--ink:#CFB091;--select:#4A3F35;--select-ink:#ECE4E1;--faint:#86735F;
--tint:#292624;--tint-strong:#36322E;--fill-hover:#7E5BE6;--accent-tint-hover:#372E54;--danger-tint-hover:#4E2A22;--danger-hover:#F29A88;--card-edge:#CFB091;--caution-hover:#F5C27E;--light-hover:#FFFFFF;
--lift:0px 14px 32px rgba(0,0,0,.55);--lift-sm:0px 4px 14px rgba(0,0,0,.5);--field:#171717;--hover-filter:brightness(1.15);--drop:0px 8px 16px rgba(0,0,0,.6);--tip-bg:#ECE4E1;--tip-ink:#28201A;}
html,body{background:var(--page);}
html[data-theme="dark"]:not([data-theme-ready]) body{visibility:hidden;animation:atelier-show 0s 2.5s forwards;}
@keyframes atelier-show{to{visibility:visible;}}
body{-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;text-rendering:optimizeLegibility;font-feature-settings:"lnum" 1;}
::selection{background:var(--select);color:var(--select-ink);}
/* Alta's hairlines thin out at small sizes; firm them up (lib/ui displayProps). */
[data-display]{-webkit-text-stroke:0.25px currentColor;}
[data-display="md"]{-webkit-text-stroke:0.4px currentColor;}
[data-display="sm"]{-webkit-text-stroke:0.6px currentColor;}
/* Keyboard focus: an ink ring on anything you can tab to. Fields draw their own. */
[tabindex]:focus{outline:none;}
[tabindex]:focus-visible,a:focus-visible,button:focus-visible{outline:2px solid var(--ink);outline-offset:2px;}
input:focus-visible,textarea:focus-visible{outline:none;}
/* A pop-up takes the focus when it opens, and the browser gives it to the pop-up's scrolling area: no ring there. */
[aria-modal="true"] div:not([tabindex]):focus-visible{outline:none;}
input::placeholder,textarea::placeholder{color:var(--faint);opacity:1;}
/* The browser's saved-password fill keeps the field's own colours, not its blue. */
input:-webkit-autofill,input:-webkit-autofill:hover,input:-webkit-autofill:focus{-webkit-text-fill-color:var(--ink);-webkit-box-shadow:0 0 0 1000px var(--field) inset;box-shadow:0 0 0 1000px var(--field) inset;caret-color:var(--ink);transition:background-color 99999s ease-out 0s;}
/* Hover (mouse and trackpad only). Components name their kind with
   hoverProps() in lib/ui.tsx; anything clickable without one gets a gentle
   brighten (dark) or darken (light). Colours are the palette's (kept in step
   with lib/theme.ts). */
[data-hover]{transition:background-color .16s ease,border-color .16s ease,box-shadow .2s ease,translate .2s ease,scale .16s ease,filter .16s ease;}
[data-hover="logo"]{transition:opacity .16s ease;}
@media (hover:hover) and (pointer:fine){
[data-hover="fill"]:not([aria-disabled="true"]):hover{background-color:var(--fill-hover)!important;box-shadow:var(--lift-sm);}
[data-hover="qglow"]:not([aria-disabled="true"]):hover{box-shadow:0px 10px 28px rgba(110,50,210,.45)!important;translate:0 -1px;filter:brightness(1.06);}
[data-hover="tint"]:not([aria-disabled="true"]):hover{background-color:var(--accent-tint-hover)!important;}
[data-hover="danger"]:not([aria-disabled="true"]):hover{background-color:var(--danger-tint-hover)!important;}
[data-hover="dangerfill"]:not([aria-disabled="true"]):hover{background-color:var(--danger-hover)!important;box-shadow:var(--lift-sm);}
[data-hover="caution"]:not([aria-disabled="true"]):hover{background-color:var(--caution-hover)!important;box-shadow:var(--lift-sm);}
[data-hover="light"]:not([aria-disabled="true"]):hover{background-color:var(--light-hover)!important;box-shadow:var(--lift-sm);}
[data-hover="line"]:not([aria-disabled="true"]):hover,[data-hover="ghost"]:not([aria-disabled="true"]):hover,[data-hover="row"]:not([aria-disabled="true"]):hover{background-color:var(--tint)!important;}
[data-hover="chip"]:not([aria-selected="true"]):not([aria-disabled="true"]):hover{background-color:var(--tint)!important;border-color:var(--ink)!important;}
[data-hover="tab"]:not([aria-selected="true"]):not([aria-disabled="true"]):hover{background-color:var(--tint-strong)!important;}
[data-hover="underline"]:not([aria-selected="true"]):not([aria-disabled="true"]):hover{box-shadow:inset 0 -2px 0 var(--tint-strong);}
[data-hover="underline"]:not([aria-selected="true"]):not([aria-disabled="true"]):hover [dir]:first-child{color:var(--ink)!important;}
[data-underline]{transition:opacity .16s ease;}
[data-hover="linkline"]:not([aria-disabled="true"]):hover [data-underline]{opacity:1!important;}
[data-hover="field"]:not([aria-disabled="true"]):hover{border-color:var(--ink)!important;}
[data-hover="logo"]:hover{opacity:.72;}
[data-hover="check"]:not([aria-disabled="true"]):hover>div:first-child{border-color:var(--ink)!important;}
[data-hover="card"]:not([aria-disabled="true"]):hover{translate:0 -2px;box-shadow:var(--lift)!important;border-color:var(--card-edge)!important;}
[data-hover="raise"]:not([aria-disabled="true"]):hover{translate:0 -2px;filter:drop-shadow(var(--drop));}
[data-hover="icon"]:not([aria-disabled="true"]):hover{scale:1.08;filter:var(--hover-filter);}
[data-hover="link"]:not([aria-disabled="true"]):hover [dir],[data-hover="link"][dir]:not([aria-disabled="true"]):hover{text-decoration-line:underline;text-underline-offset:3px;}
:is([role="button"],[role="tab"],[role="checkbox"],[role="switch"],[role="menuitem"],div[tabindex="0"]):not([data-hover]):not([aria-disabled="true"]):hover{filter:var(--hover-filter);transition:filter .16s ease;}
/* A name for an icon-only button, or the detail behind a short label (hoverProps tip). */
[data-tip]:hover::after{content:attr(data-tip);position:absolute;left:50%;top:calc(100% + 8px);transform:translateX(-50%);white-space:nowrap;z-index:1000;pointer-events:none;background:var(--tip-bg);color:var(--tip-ink);font:500 12px/16px "Outfit",-apple-system,"Segoe UI",Roboto,sans-serif;letter-spacing:.1px;padding:6px 10px;border-radius:8px;box-shadow:var(--lift-sm);}
[data-tipat="above"]:hover::after{top:auto;bottom:calc(100% + 8px);}
[data-tipat="right"]:hover::after{top:50%;left:calc(100% + 8px);transform:translateY(-50%);}
/* Every react-native-web view is its own stacking layer (z-index 0), so a tip could be painted over by what comes after its header or card. While one shows, lift the layers it sits in above their neighbours. */
:has([data-tip]:hover){z-index:1000 !important;}
[role="link"]:not([data-hover]):not([aria-disabled="true"]):hover{text-decoration-line:underline;text-underline-offset:3px;}
}
/* Light <-> dark: the old page dissolves into the new (lib/themeTransition). */
::view-transition-old(root),::view-transition-new(root){animation-duration:360ms;animation-timing-function:cubic-bezier(.4,0,.2,1);}
@media (prefers-reduced-motion: reduce){
  *,*::before,*::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important;scroll-behavior:auto !important;}
}
`

export default function Root({ children }: PropsWithChildren) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />
        <title>NexoQuasar Atelier</title>
        <meta name="description" content="See any piece on you before you buy it: virtual try-on, your size and an honest verdict." />
        <meta name="theme-color" content="#FFFFFF" />
        {/* ?v= busts Safari's icon cache when the artwork changes */}
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=2" />
        <link rel="manifest" href="/manifest.json" />
        <meta name="apple-mobile-web-app-title" content="Atelier" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <script dangerouslySetInnerHTML={{ __html: SCHEME_SCRIPT }} />
        <link rel="preload" href="/fonts/outfit-400.woff" as="font" type="font/woff" crossOrigin="" />
        <link rel="preload" href="/fonts/outfit-600.woff" as="font" type="font/woff" crossOrigin="" />
        <link rel="preload" href="/fonts/alta-400.woff" as="font" type="font/woff" crossOrigin="" />
        <ScrollViewStyleReset />
        <style id="atelier-base" dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>{children}</body>
    </html>
  )
}
