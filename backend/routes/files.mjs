import { Router } from 'express'
import { keyFromLink, getObject, storageConfigured } from '../lib/objectStore.mjs'

// =============================================================================
// GET /f/<payload>.<signature> — one stored photo, through a link the API made
// (lib/objectStore.mjs fileLink). The link carries the file and an expiry,
// signed by the server, so it works in <img>, a download and a WhatsApp
// message without a sign-in, and only for the file and time it names.
// =============================================================================

const router = Router()

router.get('/f/:token', async (req, res) => {
  const key = keyFromLink(req.params.token)
  if (!key) return res.status(404).json({ error: 'This link has expired or isn’t valid.' })
  if (!storageConfigured(key.split('/')[0])) return res.status(503).json({ error: 'Files are not available right now.' })
  try {
    const obj = await getObject(key)
    res.setHeader('Content-Type', obj.contentType)
    if (obj.length != null) res.setHeader('Content-Length', String(obj.length))
    res.setHeader('Cache-Control', 'private, max-age=3600')
    // Shown by the app on another origin (the web app), so allow it to be embedded as an image.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
    res.setHeader('Access-Control-Allow-Origin', '*')
    obj.body.pipe(res)
  } catch (err) {
    const status = err?.$metadata?.httpStatusCode
    if (status === 404 || err?.name === 'NoSuchKey') return res.status(404).json({ error: 'This file was deleted.' })
    console.error('[Atelier] file link failed:', err?.message)
    return res.status(502).json({ error: 'Could not open the file right now.' })
  }
})

export default router
