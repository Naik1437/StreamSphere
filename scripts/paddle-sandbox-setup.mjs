import { readFile, writeFile } from 'node:fs/promises'

const base = 'https://sandbox-api.paddle.com'
const envPath = '.env'
const lines = (await readFile(envPath, 'utf8')).split(/\r?\n/)
const values = new Map(lines.filter(line => line && !line.trim().startsWith('#')).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]
}))
const apiKey = values.get('PADDLE_API_KEY')
if (!apiKey || values.get('PADDLE_ENVIRONMENT') !== 'sandbox') throw new Error('Paddle sandbox credentials are not configured.')
let lastMeta = {}

async function api(path, { method = 'GET', body } = {}) {
  let response
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await fetch(base + path, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8000),
      })
      if (response.ok || response.status < 500 || method !== 'GET' || attempt === 2) break
    } catch (error) {
      if (method !== 'GET' || attempt === 2) throw error
    }
    await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt))
  }
  const payload = await response.json().catch(() => ({}))
  lastMeta = payload.meta || {}
  if (!response.ok) {
    const error = new Error(`Paddle sandbox request failed (${response.status}).`)
    error.status = response.status
    error.code = payload.error?.code
    throw error
  }
  return payload.data
}

async function pages(path) {
  const result = []
  let url = path
  for (let page = 0; url && page < 20; page++) {
    const data = await api(url.replace(base, ''))
    result.push(...data)
    url = lastMeta.pagination?.next || null
  }
  return result
}

const products = await pages('/products?per_page=100&status=active')
let product = products.find(item => item.name === 'StreamSphere Sandbox Subscription')
if (!product) product = await api('/products', { method: 'POST', body: {
  name: 'StreamSphere Sandbox Subscription',
  description: 'Sandbox recurring access for the synthetic StreamSphere demo.',
  tax_category: 'standard',
} })

const prices = await pages(`/prices?per_page=100&product_id=${encodeURIComponent(product.id)}&status=active`)
let price = prices.find(item => item.billing_cycle?.interval === 'month' && item.billing_cycle?.frequency === 1 && item.unit_price?.currency_code === 'USD')
if (!price) price = await api('/prices', { method: 'POST', body: {
  product_id: product.id,
  name: 'Monthly sandbox plan',
  description: 'StreamSphere monthly sandbox subscription, test value only.',
  unit_price: { amount: '100', currency_code: 'USD' },
  billing_cycle: { interval: 'month', frequency: 1 },
  tax_mode: 'account_setting',
} })

let clientToken = values.get('PADDLE_CLIENT_SIDE_TOKEN')
if (!clientToken) {
  const tokens = await pages('/client-tokens?per_page=100')
  const existing = tokens.find(item => item.name === 'StreamSphere local sandbox checkout' && item.status === 'active')
  if (existing?.token) clientToken = existing.token
  else if (existing) throw Object.assign(new Error('A matching Paddle client token exists but the API did not return its value; create or copy a sandbox client-side token into ignored .env.'), { status: 409 })
  else {
    const token = await api('/client-tokens', { method: 'POST', body: {
      name: 'StreamSphere local sandbox checkout',
      description: 'Local-only Paddle.js token for StreamSphere sandbox checkout.',
    } })
    clientToken = token.token
  }
}

let checkoutSettings = await api('/settings/checkout-url')
let defaultCheckoutUrl = checkoutSettings.default_url
const requestedCheckoutUrl = values.get('PADDLE_DEFAULT_CHECKOUT_URL')
if (!defaultCheckoutUrl || (requestedCheckoutUrl && requestedCheckoutUrl !== defaultCheckoutUrl)) {
  defaultCheckoutUrl = requestedCheckoutUrl || 'https://localhost:31414/'
  checkoutSettings = await api('/settings/checkout-url', { method: 'PATCH', body: { default_url: defaultCheckoutUrl } })
  defaultCheckoutUrl = checkoutSettings.default_url
}
if (!defaultCheckoutUrl) throw new Error('Paddle sandbox default checkout URL was not configured.')

let notification = null
if (values.get('PADDLE_WEBHOOK_URL')) {
  const settings = await pages('/notification-settings?per_page=100')
  notification = settings.find(item => item.type === 'url' && item.destination === values.get('PADDLE_WEBHOOK_URL'))
  if (!notification) notification = await api('/notification-settings', { method: 'POST', body: {
    description: 'StreamSphere local Paddle sandbox webhooks',
    type: 'url',
    destination: values.get('PADDLE_WEBHOOK_URL'),
    include_sensitive_fields: false,
    traffic_source: 'all',
    subscribed_events: ['transaction.completed','subscription.created','subscription.activated','subscription.updated','subscription.canceled','subscription.past_due','subscription.paused','subscription.resumed'],
  } })
  if (!notification.endpoint_secret_key && notification.id) notification = await api(`/notification-settings/${encodeURIComponent(notification.id)}`)
  if (!notification.endpoint_secret_key) throw Object.assign(new Error('Paddle notification exists but did not return its endpoint secret; configure PADDLE_WEBHOOK_SECRET in ignored .env.'), { status: 409 })
}

function setValue(key, value) {
  const index = lines.findIndex(line => line.startsWith(`${key}=`))
  const entry = `${key}=${value}`
  if (index < 0) lines.push(entry)
  else lines[index] = entry
}
setValue('PADDLE_PRODUCT_ID', product.id)
setValue('PADDLE_PRICE_ID', price.id)
setValue('PADDLE_CLIENT_SIDE_TOKEN', clientToken)
setValue('PADDLE_DEFAULT_CHECKOUT_URL', defaultCheckoutUrl)
setValue('PADDLE_ENVIRONMENT', 'sandbox')
if (!values.has('PADDLE_CHECKOUT_SUCCESS_URL')) setValue('PADDLE_CHECKOUT_SUCCESS_URL', 'http://localhost:31414/?subscription=success')
if (!values.has('PADDLE_CHECKOUT_CANCEL_URL')) setValue('PADDLE_CHECKOUT_CANCEL_URL', 'http://localhost:31414/?subscription=cancel')
if (notification) {
  setValue('PADDLE_NOTIFICATION_SETTING_ID', notification.id)
  setValue('PADDLE_WEBHOOK_SECRET', notification.endpoint_secret_key)
}
await writeFile(envPath, lines.filter((line, index, all) => line || index < all.length - 1).join('\n'), { mode: 0o600 })

console.log(JSON.stringify({ host: new URL(base).host, product: { id: product.id, status: product.status }, price: { id: price.id, recurring: price.billing_cycle, currency: price.unit_price.currency_code, amount: price.unit_price.amount }, defaultCheckoutConfigured: true, clientTokenConfigured: true, webhookDestinationConfigured: Boolean(notification), ...(notification ? { notificationSettingId: notification.id } : {}) }))
