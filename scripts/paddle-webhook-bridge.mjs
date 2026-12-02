import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

const app = 'http://127.0.0.1:41414/api/v1/webhooks/paddle'
const environment = new Map((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => line && !line.trim().startsWith('#')).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]
}))
const clientToken = environment.get('PADDLE_CLIENT_SIDE_TOKEN')
const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url || '/', 'http://127.0.0.1')
  if (request.method === 'GET' && ['/', '/success', '/cancel'].includes(requestUrl.pathname)) {
    if (!clientToken) { response.writeHead(503).end(); return }
    const token = JSON.stringify(clientToken).replaceAll('<', '\\u003c')
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; script-src https://cdn.paddle.com 'unsafe-inline'; frame-src https://*.paddle.com; connect-src https://*.paddle.com; style-src 'unsafe-inline'" })
    response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>StreamSphere sandbox checkout</title><main><h1>StreamSphere checkout</h1><p>Complete your sandbox payment in the secure Paddle checkout.</p></main><script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script><script>Paddle.Environment.set('sandbox');Paddle.Initialize({token:${token}});</script>`)
    return
  }
  if (request.method !== 'POST' || request.url !== '/api/v1/webhooks/paddle') {
    response.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"not found"}')
    return
  }
  if (!String(request.headers['content-type'] || '').includes('application/json')) {
    response.writeHead(415).end()
    return
  }
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 128 * 1024) {
      response.writeHead(413).end()
      return
    }
    chunks.push(chunk)
  }
  try {
    const upstream = await fetch(app, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paddle-Signature': String(request.headers['paddle-signature'] || '') },
      body: Buffer.concat(chunks),
      signal: AbortSignal.timeout(10000),
    })
    response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') || 'application/json' })
    response.end(await upstream.text())
  } catch {
    response.writeHead(502, { 'Content-Type': 'application/json' }).end('{"error":"local webhook bridge unavailable"}')
  }
})
server.listen(41415, '127.0.0.1', () => process.stdout.write('Paddle webhook bridge ready on loopback port 41415\n'))
process.on('SIGINT', () => server.close(() => process.exit(0)))
process.on('SIGTERM', () => server.close(() => process.exit(0)))
