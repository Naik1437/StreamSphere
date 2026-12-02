// Reusable local-only vertical test for upload -> FFmpeg -> private media API.
// Requires the existing Compose stack and synthetic demo credentials in .env.
import assert from 'node:assert/strict'
import { readFile, unlink } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'

const env = Object.fromEntries((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const split = line.indexOf('=')
  return [line.slice(0, split), line.slice(split + 1)]
}))
const provider = process.argv[2] || env.BLOB_PROVIDER || 'local'
if (!['local', 'vercel'].includes(provider) || provider !== (env.BLOB_PROVIDER || 'local')) throw new Error('Requested provider does not match the Compose environment.')
if (provider === 'local' && (env.BLOB_S3_ENDPOINT || env.BLOB_READ_WRITE_TOKEN)) throw new Error('Local mode cannot use cloud credentials.')
if (provider === 'vercel' && !env.BLOB_READ_WRITE_TOKEN) throw new Error('Vercel Blob token is not configured.')
const origin = process.env.SMOKE_ORIGIN || 'http://127.0.0.1:41414'
const clip = 'scripts/.a08-local-clip.mp4'
const run = (args) => {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 15000, windowsHide: true })
  if (result.status !== 0) throw new Error('Docker helper failed: ' + (result.stderr || '').slice(0, 300))
  return result.stdout.trim()
}
const call = async (path, { method = 'GET', cookie, body, status = 200, headers = {} } = {}) => {
  const response = await fetch(origin + '/api/v1' + path, {
    method, signal: AbortSignal.timeout(10000),
    headers: { ...headers, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body)
  })
  assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status)
  return response
}
const login = async role => (await call('/login', { method: 'POST', body: { email: role + '@streamsphere.test', password: env.DEMO_PASSWORD } })).headers.get('set-cookie').split(';')[0]

let contentId
let cleanupKeys = []
try {
  run(['exec', 'streamsphere-worker-1', 'ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=12:duration=2', '-threads', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', '/tmp/streamsphere-a08-clip.mp4'])
  run(['cp', 'streamsphere-worker-1:/tmp/streamsphere-a08-clip.mp4', clip])
  const editor = await login('editor')
  const item = await (await call('/editor/content', { method: 'POST', cookie: editor, body: { title: 'A08 local integration ' + Date.now(), description: 'Synthetic temporary fixture.', category: 'Test' }, status: 201 })).json()
  contentId = item.id
  const upload = new FormData()
  upload.set('media', new Blob([await readFile(clip)], { type: 'video/mp4' }), 'synthetic.mp4')
  const uploadResponse = await fetch(origin + '/api/v1/editor/content/' + contentId + '/upload', { method: 'POST', headers: { Cookie: editor }, body: upload, signal: AbortSignal.timeout(15000) })
  assert.equal(uploadResponse.status, 202, 'synthetic upload must be accepted')
  const job = await uploadResponse.json()
  const deadline = Date.now() + 30000
  let assets = []
  while (Date.now() < deadline) {
    assets = await (await call('/editor/content/' + contentId + '/assets', { cookie: editor })).json()
    if (assets.some(asset => asset.state === 'ready')) break
    if (assets.some(asset => asset.state === 'failed')) throw new Error('FFmpeg job failed')
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  assert.ok(assets.some(asset => asset.state === 'ready' && asset.has_thumbnail), 'worker must create rendition and thumbnail')
  await call('/editor/content/' + contentId, { method: 'PATCH', cookie: editor, body: { published: true } })
  const viewer = await login('viewer')
  const thumb = await call('/thumbnails/' + contentId, { cookie: viewer })
  assert.match(thumb.headers.get('content-type') || '', /image\/jpeg/)
  const playback = await (await call('/playback/' + contentId, { method: 'POST', cookie: viewer, status: 201 })).json()
  const range = await call('/media/' + playback.id, { cookie: viewer, headers: { Range: 'bytes=0-31' }, status: 206 })
  assert.equal(range.status, 206)
  assert.equal((await range.arrayBuffer()).byteLength, 32)
  const denied = await fetch(origin + '/api/v1/media/' + playback.id, { headers: { Range: 'bytes=0-15' }, signal: AbortSignal.timeout(10000) })
  assert.equal(denied.status, 401, 'anonymous protected playback must be rejected')
  const admin = await login('admin')
  await call('/media/' + playback.id, { cookie: admin, status: 403 })
  console.log(JSON.stringify({ result: 'passed', upload: uploadResponse.status, job: job.id, state: 'ready', thumbnail: thumb.status, protectedRange: range.status, anonymousPlayback: denied.status, crossAccountPlayback: 403 }))
} finally {
  try {
    if (contentId) {
      const query = `SELECT source_key FROM assets WHERE content_id='${contentId}' UNION SELECT r.media_key FROM renditions r JOIN assets a ON a.id=r.asset_id WHERE a.content_id='${contentId}' UNION SELECT r.thumbnail_key FROM renditions r JOIN assets a ON a.id=r.asset_id WHERE a.content_id='${contentId}'`
      cleanupKeys = run(['exec', 'streamsphere-db-1', 'psql', '-U', 'streamsphere', '-d', 'streamsphere', '-At', '-c', query]).split(/\r?\n/).filter(Boolean)
      if (cleanupKeys.length) {
        const code = `import {storage} from './api/src/storage.js'; for (const key of ${JSON.stringify(cleanupKeys)}) { await storage.remove(key); if (process.env.BLOB_PROVIDER==='vercel') { let gone=false; try { const object=await storage.get(key); object.stream.destroy() } catch (error) { gone=error.status===404 } if (!gone) throw new Error('Deleted private Blob remains readable') } }`
        run(['exec', 'streamsphere-api-1', 'node', '--input-type=module', '-e', code])
      }
      const cleanup = `BEGIN; DELETE FROM playback_sessions WHERE content_id='${contentId}'; DELETE FROM progress WHERE content_id='${contentId}'; DELETE FROM renditions WHERE asset_id IN (SELECT id FROM assets WHERE content_id='${contentId}'); DELETE FROM jobs WHERE asset_id IN (SELECT id FROM assets WHERE content_id='${contentId}'); DELETE FROM assets WHERE content_id='${contentId}'; DELETE FROM content WHERE id='${contentId}'; COMMIT;`
      run(['exec', 'streamsphere-db-1', 'psql', '-U', 'streamsphere', '-d', 'streamsphere', '-v', 'ON_ERROR_STOP=1', '-c', cleanup])
    }
  } finally { await unlink(clip).catch(() => {}) }
}
