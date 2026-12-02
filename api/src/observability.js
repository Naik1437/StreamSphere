import { db } from './db.js'
import { cache } from './cache.js'
import { randomUUID } from 'node:crypto'

export async function readiness() {
  const checks = {}
  try { await db.query('SELECT 1'); checks.database = 'ok' } catch { checks.database = 'unavailable' }
  if (cache?.isReady) checks.redis = 'ok'
  else checks.redis = 'degraded'
  const ready = checks.database === 'ok'
  return { ready, checks }
}

export function recordRequest(req, res, next) {
  const started = process.hrtime.bigint()
  const id = randomUUID()
  res.set({ 'X-Request-Id': id, 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' })
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6
    console.log(JSON.stringify({ event: 'http_request', id, method: req.method, route: req.route?.path, status: res.statusCode, durationMs: Math.round(durationMs * 10) / 10 }))
  })
  next()
}
