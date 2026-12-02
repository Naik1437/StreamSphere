import { readFile } from 'node:fs/promises'

const origin = new URL(process.env.STREAMSPHERE_URL)
const password = process.env.DEMO_PASSWORD
if (origin.protocol !== 'https:' || !password || origin.href !== origin.origin + '/') {
  throw new Error('Set STREAMSPHERE_URL to the hosted HTTPS origin and DEMO_PASSWORD privately.')
}

async function call(path, options = {}) {
  const result = await fetch(new URL('/api/v1' + path, origin), {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(90_000)
  })
  if (!result.ok) throw new Error(`${path} returned HTTP ${result.status}`)
  return result
}

const login = await call('/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'editor@streamsphere.test', password })
})
const cookie = login.headers.get('set-cookie')?.split(';')[0]
if (!cookie?.startsWith('streamsphere=')) throw new Error('Editor session cookie missing.')
const headers = { Cookie: cookie }
try {
  const content = await (await call('/editor/content', { headers })).json()
  const clip = await readFile(new URL('../ui/e2e/fixtures/synthetic-demo.mp4', import.meta.url))
  for (const slug of ['blue-hour', 'afterlight', 'night-signal']) {
    const item = content.find(entry => entry.slug === slug)
    if (!item) throw new Error(`Missing seeded title ${slug}`)
    if (item.media_state === 'ready') continue
    const form = new FormData()
    form.append('media', new Blob([clip], { type: 'video/mp4' }), 'synthetic-demo.mp4')
    const job = await (await call(`/editor/content/${item.id}/upload`, { method: 'POST', headers, body: form })).json()
    const deadline = Date.now() + 240_000
    while (true) {
      const assets = await (await call(`/editor/content/${item.id}/assets`, { headers })).json()
      if (assets.some(asset => asset.state === 'ready' && asset.has_thumbnail)) break
      if (assets.some(asset => asset.state === 'failed') || Date.now() > deadline) {
        throw new Error(`Job ${job.id} did not produce a playable rendition for ${slug}`)
      }
      await new Promise(resolve => setTimeout(resolve, 8000))
    }
    console.log(`${slug}: playable demo media and thumbnail ready (${job.id})`)
  }
} finally {
  await call('/logout', { method: 'POST', headers }).catch(() => {})
}
