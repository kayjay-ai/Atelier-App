import 'dotenv/config'
import { createApp } from './app.mjs'
import { TEXT_MODEL, IMAGE_MODEL, IMAGE_QUALITY, textApiKey } from './lib/ai.mjs'

/** Settings a production server should have; each missing one is logged at start. */
function productionWarnings() {
  if (process.env.NODE_ENV !== 'production') return []
  const missing = (k) => !(process.env[k] || '').trim()
  const out = []
  if (missing('SUPABASE_URL') && missing('VITE_SUPABASE_URL')) out.push('SUPABASE_URL is not set: sign-in checks, credits and payments are OFF.')
  if (missing('SUPABASE_SERVICE_ROLE_KEY')) out.push('SUPABASE_SERVICE_ROLE_KEY is not set: sign-in checks, credits and payments are OFF.')
  if (missing('CORS_ALLOWED_ORIGINS')) out.push('CORS_ALLOWED_ORIGINS is not set: the web app cannot call the API.')
  if (missing('ATELIER_EMBED_SECRET')) out.push('ATELIER_EMBED_SECRET is not set: website embeds are switched off.')
  if (missing('OWNER_TOKEN_SECRET')) out.push('OWNER_TOKEN_SECRET is not set: owner codes and invite links use a key derived from the service-role key.')
  if (missing('JOBS_SECRET')) out.push('JOBS_SECRET is not set: POST /api/jobs/daily is off (the cron job still runs).')
  if ((process.env.DEBUG_TRYON ?? 'false') === 'true') out.push('DEBUG_TRYON=true: try-on returns a stub, not a real image.')
  for (const k of ['ATELIER_EMBED_SECRET', 'OWNER_TOKEN_SECRET', 'JOBS_SECRET', 'ADMIN_API_SECRET']) {
    const v = (process.env[k] || '').trim()
    if (v && v.length < 32) out.push(`${k} is shorter than 32 characters: use a long random value (openssl rand -hex 32).`)
  }
  return out
}

// Entry point: build the app (app.mjs) and listen on $PORT.
const app = createApp()
const PORT = process.env.PORT || 8787
// HOST: 0.0.0.0 by default (phones on the LAN in development; hosts that route
// to the port). The Droplet sets 127.0.0.1 (ecosystem.config.cjs): only Caddy,
// on the same machine, should reach the API.
const HOST = process.env.HOST || '0.0.0.0'

app.listen(PORT, HOST, () => {
  console.log(`[Atelier] API server listening on http://${HOST}:${PORT}`)
  for (const warning of productionWarnings()) console.error(`[Atelier] ⚠️  ${warning}`)
  if (!textApiKey()) {
    console.error(process.env.NODE_ENV === 'production' && process.env.GEMINI_TEXT_API_KEY
      ? '[Atelier] ⚠️  GEMINI_TEXT_API_KEY (free tier) is not used in production — set GEMINI_API_KEY or Size, Style & Color return "AI unavailable" fallbacks.'
      : '[Atelier] ⚠️  MISSING: GEMINI_API_KEY — Size, Style & Color features will return "AI unavailable" fallbacks.')
  } else {
    console.log(`[Atelier] Gemini text key loaded (${process.env.GEMINI_API_KEY ? 'billed' : 'free, development only'}; model: ${TEXT_MODEL})`)
  }
  if (!process.env.GEMINI_API_KEY) {
    console.error('[Atelier] ⚠️  MISSING: GEMINI_API_KEY — Virtual Try-On will fail.')
  } else {
    console.log(`[Atelier] GEMINI_API_KEY loaded (IMAGE_QUALITY=${IMAGE_QUALITY}, model: ${IMAGE_MODEL})`)
  }
})
