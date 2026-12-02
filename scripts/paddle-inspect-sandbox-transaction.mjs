import { readFile } from 'node:fs/promises'
const values = new Map((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => line && !line.trim().startsWith('#')).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]
}))
const id = process.argv[2]
const kind = /^txn_[a-z0-9]{26}$/.test(id || '') ? 'transactions' : /^sub_[a-z0-9]{26}$/.test(id || '') ? 'subscriptions' : null
if (!kind) throw new Error('Pass a sandbox transaction or subscription ID.')
const response = await fetch(`https://sandbox-api.paddle.com/${kind}/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${values.get('PADDLE_API_KEY')}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
const payload = await response.json().catch(() => ({}))
if (!response.ok) throw new Error(`Paddle inspection failed (${response.status}; ${payload.error?.code || 'unknown'}).`)
const item = payload.data
if (kind === 'subscriptions') console.log(JSON.stringify({ providerEntity: 'subscription', status: item.status, scheduledChange: item.scheduled_change?.action || null, currentPeriodEndsAt: item.current_billing_period?.ends_at || null }))
else console.log(JSON.stringify({ providerEntity: 'transaction', status: item.status, collectionMode: item.collection_mode, checkoutUrlReturned: Boolean(item.checkout?.url), checkoutHost: item.checkout?.url ? new URL(item.checkout.url).hostname : null, currency: item.details?.totals?.currency_code || null }))
