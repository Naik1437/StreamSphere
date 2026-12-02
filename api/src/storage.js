import { createHash, createHmac } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, stat, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const root = resolve(process.env.MEDIA_ROOT || '.streamsphere/media')
const safeKey = key => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\.(?:source|mp4|jpg)$/.test(key)) throw new Error('Invalid media key')
  return resolve(root, key)
}

function localStorage() {
  return {
    async put(key, body) {
      await mkdir(root, { recursive: true })
      await pipeline(Readable.from(body), createWriteStream(safeKey(key), { flags: 'wx', mode: 0o600 }))
      return key
    },
    async get(key, range) {
      const file = safeKey(key)
      const { size } = await stat(file)
      let start = 0
      let end = size - 1
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range)
        if (!match || (!match[1] && !match[2])) throw Object.assign(new Error('Invalid range'), { status: 416, size })
        if (match[1]) { start = Number(match[1]); end = match[2] ? Number(match[2]) : end }
        else start = Math.max(0, size - Number(match[2]))
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) throw Object.assign(new Error('Invalid range'), { status: 416, size })
        end = Math.min(end, size - 1)
      }
      return { stream: createReadStream(file, { start, end }), size, start, end, partial: Boolean(range) }
    },
    async remove(key) { await unlink(safeKey(key)) }
  }
}

export function s3Storage({ endpoint, bucket, accessKey, secretKey, region }) {
  const origin = new URL(endpoint)
  if (process.env.NODE_ENV === 'production' && origin.protocol !== 'https:') throw new Error('Private media storage requires HTTPS.')
  const hash = value => createHash('sha256').update(value).digest('hex')
  const hmac = (key, value) => createHmac('sha256', key).update(value).digest()
  async function send(method, key, { body, range } = {}) {
    safeKey(key)
    const path = '/' + encodeURIComponent(bucket) + '/' + key
    const now = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
    const day = now.slice(0, 8)
    const payloadHash = body ? hash(body) : 'UNSIGNED-PAYLOAD'
    const headers = { host: origin.host, 'x-amz-date': now, 'x-amz-content-sha256': payloadHash }
    if (range) headers.range = range
    const names = Object.keys(headers).sort()
    const canonicalHeaders = names.map(name => name + ':' + headers[name].trim() + '\n').join('')
    const signedHeaders = names.join(';')
    const canonical = [method, path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n')
    const scope = day + '/' + region + '/s3/aws4_request'
    const stringToSign = ['AWS4-HMAC-SHA256', now, scope, hash(canonical)].join('\n')
    const signingKey = hmac(hmac(hmac(hmac('AWS4' + secretKey, day), region), 's3'), 'aws4_request')
    const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex')
    headers.authorization = 'AWS4-HMAC-SHA256 Credential=' + accessKey + '/' + scope + ', SignedHeaders=' + signedHeaders + ', Signature=' + signature
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(new URL(path, origin), { method, headers, body: method === 'PUT' ? body : undefined, signal: AbortSignal.timeout(10000), redirect: 'error' })
        if (response.ok) return response
        if (response.status < 500 || attempt === 2) throw Object.assign(new Error('Private storage request failed.'), { status: response.status })
      } catch (error) {
        if (error.status || attempt === 2) throw error
      }
      await new Promise(resolve => setTimeout(resolve, 200 * 2 ** attempt))
    }
    throw new Error('Private storage request failed.')
  }
  return {
    async put(key, body) { await send('PUT', key, { body }); return key },
    async get(key, range) {
      const response = await send('GET', key, { range })
      const size = Number(response.headers.get('content-length') || 0)
      const match = /bytes (\d+)-(\d+)\/(\d+)/.exec(response.headers.get('content-range') || '')
      return { stream: Readable.fromWeb(response.body), size: match ? Number(match[3]) : size, start: match ? Number(match[1]) : 0, end: match ? Number(match[2]) : size - 1, partial: response.status === 206 }
    },
    async remove(key) { await send('DELETE', key) }
  }
}

export function vercelBlobStorage({ putBlob, getBlob, deleteBlob }) {
  const pathname = key => { safeKey(key); return 'streamsphere/' + key }
  const retry = async operation => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await operation() }
      catch (error) {
        if (attempt === 2 || [400, 401, 403, 404, 409, 416].includes(error.status || error.statusCode)) throw error
        await new Promise(resolve => setTimeout(resolve, 200 * 2 ** attempt))
      }
    }
  }
  return {
    async put(key, body) {
      const ext = key.endsWith('.jpg') ? 'image/jpeg' : key.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream'
      await retry(() => putBlob(pathname(key), body, { access: 'private', contentType: ext, addRandomSuffix: false, allowOverwrite: true, abortSignal: AbortSignal.timeout(15000) }))
      return key
    },
    async get(key, range) {
      const headers = range ? { range } : undefined
      const result = await retry(() => getBlob(pathname(key), { access: 'private', headers, abortSignal: AbortSignal.timeout(15000) }))
      if (!result || result.statusCode === 404) throw Object.assign(new Error('Private blob not found.'), { status: 404 })
      const responseRange = result.headers?.get?.('content-range')
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(responseRange || '')
      if (range && !match && result.statusCode !== 206) throw Object.assign(new Error('Private blob range was not honored.'), { status: 502 })
      const size = Number(result.blob.size ?? result.headers?.get?.('content-length') ?? 0)
      return { stream: Readable.fromWeb(result.stream), size: match ? Number(match[3]) : size,
        start: match ? Number(match[1]) : 0, end: match ? Number(match[2]) : size - 1,
        partial: result.statusCode === 206 || Boolean(match) }
    },
    async remove(key) { await retry(() => deleteBlob(pathname(key), { abortSignal: AbortSignal.timeout(10000) })) }
  }
}

const s3Configured = process.env.BLOB_S3_ENDPOINT && process.env.BLOB_BUCKET && process.env.BLOB_ACCESS_KEY && process.env.BLOB_SECRET_KEY
const provider = process.env.BLOB_PROVIDER || (s3Configured ? 's3' : 'local')
if (!['local', 's3', 'vercel'].includes(provider)) throw new Error('BLOB_PROVIDER must be local, s3, or vercel.')
if (provider === 's3' && !s3Configured) throw new Error('S3 media storage configuration is incomplete.')
export const storage = provider === 'vercel'
  ? vercelBlobStorage(await import('@vercel/blob').then(({ put, get, del }) => ({ putBlob: put, getBlob: get, deleteBlob: del })))
  : provider === 's3'
  ? s3Storage({ endpoint: process.env.BLOB_S3_ENDPOINT, bucket: process.env.BLOB_BUCKET, accessKey: process.env.BLOB_ACCESS_KEY, secretKey: process.env.BLOB_SECRET_KEY, region: process.env.BLOB_REGION || 'auto' })
  : localStorage()
