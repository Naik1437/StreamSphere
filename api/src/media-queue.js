import { failure } from './security.js'

export async function dispatchMediaJob(id) {
  const { QSTASH_TOKEN: token, MEDIA_WORKER_URL: endpoint } = process.env
  if (!token && !endpoint) return
  if (!token || !endpoint || new URL(endpoint).protocol !== 'https:') {
    throw failure(503, 'Media processing configuration is incomplete.')
  }
  try {
    const response = await fetch('https://qstash.upstash.io/v2/publish/' + endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'Upstash-Retries': '3',
        'Upstash-Retry-Delay': '60000 * (1 + retried)',
        'Upstash-Timeout': '300s',
        'Upstash-Flow-Control-Key': 'streamsphere-render-ffmpeg',
        'Upstash-Flow-Control-Value': 'parallelism=1'
      },
      body: JSON.stringify({ id }),
      signal: AbortSignal.timeout(5000)
    })
    if (response.ok) return
  } catch {
    // The database remains authoritative if delivery cannot be confirmed.
  }
  throw failure(503, 'Processing delivery could not be confirmed. Upload the same file again to retry.')
}
