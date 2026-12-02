import { createHmac, timingSafeEqual } from 'node:crypto'
import { db, transaction } from './db.js'

const PADDLE_SANDBOX = 'https://sandbox-api.paddle.com'
const serviceError = (message, status = 503) => Object.assign(new Error(message), { httpStatus: status })

function assertSandbox() {
  if (process.env.PADDLE_ENVIRONMENT !== 'sandbox' || !process.env.PADDLE_API_KEY) throw serviceError('Paddle sandbox checkout is not configured.')
}

async function paddleApi(path, { method = 'GET', body } = {}) {
  assertSandbox()
  let response
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch(PADDLE_SANDBOX + path, {
        method,
        headers: { Authorization: `Bearer ${process.env.PADDLE_API_KEY}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
      })
      if (response.ok || method !== 'GET' || attempt === 2 || (response.status < 500 && response.status !== 429)) break
      if (response.status === 429 && attempt < 2) {
        const retryAfter = Math.min(Number(response.headers.get('retry-after')) || 1, 4)
        await new Promise(resolve => setTimeout(resolve, retryAfter * 1000))
        continue
      }
    } catch (error) {
      if (method !== 'GET' || attempt === 2) throw serviceError('Paddle sandbox is temporarily unavailable.')
    }
    await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt))
  }
  const result = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = serviceError(result.error?.code === 'subscription_is_canceled' ? 'Paddle subscription is already canceled.' : 'Paddle sandbox request failed.', response.status >= 500 ? 503 : 502)
    error.providerCode = result.error?.code || 'unknown'
    error.providerStatus = response.status
    throw error
  }
  return result.data
}

export function paddleEnabled() {
  return process.env.PADDLE_ENVIRONMENT === 'sandbox' && Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_PRICE_ID && process.env.PADDLE_CLIENT_SIDE_TOKEN)
}

export function paddleClientConfig() {
  assertSandbox()
  if (!process.env.PADDLE_CLIENT_SIDE_TOKEN || !process.env.PADDLE_PRICE_ID) throw serviceError('Paddle checkout configuration is incomplete.')
  return {
    environment: 'sandbox',
    clientToken: process.env.PADDLE_CLIENT_SIDE_TOKEN,
    successUrl: process.env.PADDLE_CHECKOUT_SUCCESS_URL || 'http://localhost:31414/?subscription=success',
    cancelUrl: process.env.PADDLE_CHECKOUT_CANCEL_URL || 'http://localhost:31414/?subscription=cancel',
  }
}

export async function createPaddleCheckout(accountId, requestKey) {
  assertSandbox()
  if (!process.env.PADDLE_PRICE_ID) throw serviceError('Paddle sandbox price is not configured.')
  const inserted = await db.query(`INSERT INTO paddle_checkout_requests(account_id,request_key)
    VALUES($1,$2) ON CONFLICT(account_id,request_key) DO NOTHING RETURNING id`, [accountId, requestKey])
  const { rows: [checkout] } = await db.query('SELECT * FROM paddle_checkout_requests WHERE account_id=$1 AND request_key=$2', [accountId, requestKey])
  if (checkout.state === 'ready' && checkout.transaction_id) return { transactionId: checkout.transaction_id, checkoutUrl: checkout.checkout_url }
  if (!inserted.rowCount && checkout.state === 'failed') {
    // A known provider rejection is safe to retry with the same local idempotency key.
    // Claim it atomically so concurrent retries still create at most one transaction.
    const claimed = await db.query("UPDATE paddle_checkout_requests SET state='pending' WHERE id=$1 AND state='failed' RETURNING id", [checkout.id])
    if (!claimed.rowCount) throw serviceError('A checkout with this request key is still being reconciled. Retry shortly.', 409)
  } else if (!inserted.rowCount) {
    // Paddle does not accept arbitrary idempotency keys. Reconcile a prior timed-out create before refusing a retry.
    const since = encodeURIComponent(new Date(new Date(checkout.created_at).getTime() - 1000).toISOString())
    const existing = await paddleApi(`/transactions?per_page=100&created_at%5BGT%5D=${since}`)
    const match = existing.find(item => item.custom_data?.checkout_request_id === checkout.id)
    if (match) {
      const updated = await db.query("UPDATE paddle_checkout_requests SET state='ready',transaction_id=$2,checkout_url=$3 WHERE id=$1 RETURNING transaction_id,checkout_url", [checkout.id, match.id, match.checkout?.url || null])
      return { transactionId: updated.rows[0].transaction_id, checkoutUrl: updated.rows[0].checkout_url }
    }
    throw serviceError('A checkout with this request key is still being reconciled. Retry shortly.', 409)
  }
  try {
    const result = await paddleApi('/transactions', { method: 'POST', body: {
      collection_mode: 'automatic',
      items: [{ price_id: process.env.PADDLE_PRICE_ID, quantity: 1 }],
      custom_data: { account_id: accountId, checkout_request_id: checkout.id },
    } })
    if (!result?.id) throw new Error('Paddle did not return a transaction ID.')
    const updated = await db.query("UPDATE paddle_checkout_requests SET state='ready',transaction_id=$2,checkout_url=$3 WHERE id=$1 RETURNING transaction_id,checkout_url", [checkout.id, result.id, result.checkout?.url || null])
    return { transactionId: updated.rows[0].transaction_id, checkoutUrl: updated.rows[0].checkout_url }
  } catch (error) {
    // Keep the request row pending after an ambiguous transport error; never create a second charge blindly.
    if (error.httpStatus && error.httpStatus !== 503) await db.query("UPDATE paddle_checkout_requests SET state='failed' WHERE id=$1 AND state='pending'", [checkout.id])
    if (error.httpStatus) throw error
    throw serviceError('Paddle checkout is awaiting safe reconciliation.')
  }
}

export async function cancelPaddleSubscription(subscriptionId) {
  if (!/^sub_[a-z0-9]{26}$/.test(subscriptionId || '')) throw serviceError('Paddle subscription reference is invalid.', 409)
  try {
    return await paddleApi(`/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`, { method: 'POST', body: { effective_from: 'immediately' } })
  } catch (error) {
    const current = await paddleApi(`/subscriptions/${encodeURIComponent(subscriptionId)}`).catch(() => null)
    if (current?.status === 'canceled') return current
    throw error
  }
}

export function validPaddleSignature(rawBody, supplied, now = Date.now()) {
  const secret = process.env.PADDLE_WEBHOOK_SECRET
  if (!secret || !Buffer.isBuffer(rawBody)) return false
  const fields = Object.fromEntries(String(supplied || '').split(';').map(part => part.trim().split('=')))
  const timestamp = Number(fields.ts)
  if (!Number.isFinite(timestamp) || Math.abs(now / 1000 - timestamp) > 300 || !/^[a-f0-9]{64}$/i.test(fields.h1 || '')) return false
  const expected = createHmac('sha256', secret).update(`${timestamp}:`).update(rawBody).digest()
  const actual = Buffer.from(fields.h1, 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

export async function applyPaddleEvent(event) {
  if (!event?.event_id || typeof event.event_type !== 'string' || !event.data || typeof event.data !== 'object') throw serviceError('Paddle webhook event is invalid.', 400)
  await transaction(async client => {
    const seen = await client.query('INSERT INTO webhook_events(provider,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id', ['paddle', event.event_id])
    if (!seen.rowCount) return
    const data = event.data
    const accountId = data.custom_data?.account_id
    if (!['subscription.activated','subscription.updated','subscription.resumed','subscription.canceled','subscription.paused','subscription.past_due'].includes(event.event_type)) return
    if (!accountId) throw serviceError('Paddle subscription event has no server-created account reference.', 400)
    const locked = await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [accountId])
    if (!locked.rowCount) throw serviceError('Paddle subscription account is unavailable.', 404)
    const status = data.status || ({'subscription.activated':'active','subscription.resumed':'active','subscription.canceled':'canceled','subscription.paused':'expired','subscription.past_due':'expired'}[event.event_type])
    const active = status === 'active' || status === 'trialing'
    const subscriptionState = active ? 'active' : status === 'canceled' || event.event_type === 'subscription.canceled' ? 'canceled' : 'expired'
    const end = data.current_billing_period?.ends_at
    const expiresAt = end && Number.isFinite(Date.parse(end)) ? new Date(end) : new Date(Date.now() + 30 * 86400_000)
    await client.query(`INSERT INTO subscriptions(account_id,expires_at,state,provider,provider_subscription_id,provider_customer_id)
      VALUES($1,$2,$3,'paddle',$4,$5)
      ON CONFLICT(account_id) DO UPDATE SET expires_at=excluded.expires_at,state=excluded.state,provider='paddle',provider_subscription_id=excluded.provider_subscription_id,provider_customer_id=excluded.provider_customer_id`,
    [accountId, expiresAt, subscriptionState, data.id, data.customer_id || null])
    await client.query('INSERT INTO entitlements(account_id,enabled) VALUES($1,$2) ON CONFLICT(account_id) DO UPDATE SET enabled=excluded.enabled', [accountId, active])
    await client.query('DELETE FROM playback_sessions WHERE account_id=$1', [accountId])
  })
}
