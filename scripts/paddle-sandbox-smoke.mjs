import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const values = new Map((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => line && !line.trim().startsWith('#')).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]
}))
const origin = process.env.STREAMSPHERE_LOCAL_URL || 'http://127.0.0.1:41414'
const ready = await fetch(origin + '/api/v1/ready', { signal: AbortSignal.timeout(5000) })
if (!ready.ok) throw new Error(`Local API readiness failed (${ready.status}).`)
const login = await fetch(origin + '/api/v1/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'viewer@streamsphere.test', password: values.get('DEMO_PASSWORD') }),
})
if (!login.ok) throw new Error(`Synthetic viewer login failed (${login.status}).`)
const cookie = login.headers.get('set-cookie')?.split(';', 1)[0]
if (!cookie) throw new Error('Local login did not issue a session cookie.')
const config = await fetch(origin + '/api/v1/paddle/config', { headers: { Cookie: cookie } })
const client = await config.json()
if (!config.ok || client.environment !== 'sandbox' || !client.clientToken) throw new Error(`Authenticated Paddle sandbox config failed (${config.status}).`)
const key = `paddle-smoke-${randomUUID()}`
const checkout = await fetch(origin + '/api/v1/subscription/checkout', {
  method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': key },
})
const result = await checkout.json()
if (!checkout.ok || result.provider !== 'paddle' || !result.transactionId) throw new Error(`Sandbox transaction creation failed (${checkout.status}).`)
console.log(JSON.stringify({ apiReady: ready.status, syntheticLogin: login.status, authenticatedSandboxConfig: config.status, clientTokenReturned: true, checkoutRequest: checkout.status, provider: result.provider, transactionId: result.transactionId, hostedCheckoutUrlReturned: Boolean(result.checkoutUrl), paymentCompleted: false }))
