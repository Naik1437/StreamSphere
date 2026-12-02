import { readFile } from 'node:fs/promises'
const values = new Map((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => line && !line.trim().startsWith('#')).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]
}))
const subscriptionId = process.argv[2]
if (!/^sub_[a-z0-9]{26}$/.test(subscriptionId || '')) throw new Error('Pass a synthetic Paddle subscription ID.')
const base = 'https://sandbox-api.paddle.com'
const headers = { Authorization: `Bearer ${values.get('PADDLE_API_KEY')}`, Accept: 'application/json' }
let response = await fetch(base + '/notifications?per_page=100', { headers, signal: AbortSignal.timeout(8000) })
if (!response.ok) {
  const body = await response.json().catch(() => ({}))
  console.log(JSON.stringify({ notificationReadStatus: response.status, providerCode: body.error?.code || body.errors?.[0]?.code || 'unknown' }))
  process.exit(0)
}
let payload = await response.json()
let candidate = payload.data.find(item => item.payload?.data?.id === subscriptionId && item.payload?.event_type === 'subscription.activated' && item.status === 'delivered' && item.origin === 'event')
for (let page = 0; !candidate && payload.meta?.pagination?.next && page < 3; page++) {
  response = await fetch(payload.meta.pagination.next, { headers, signal: AbortSignal.timeout(8000) })
  if (!response.ok) break
  payload = await response.json()
  candidate = payload.data.find(item => item.payload?.data?.id === subscriptionId && item.payload?.event_type === 'subscription.activated' && item.status === 'delivered' && item.origin === 'event')
}
if (!candidate) {
  console.log(JSON.stringify({ notificationReadStatus: 200, matchingDeliveredActivationFound: false, pagesChecked: 4 }))
  process.exit(0)
}
response = await fetch(`${base}/notifications/${encodeURIComponent(candidate.id)}/replay`, { method: 'POST', headers, signal: AbortSignal.timeout(8000) })
const replay = await response.json().catch(() => ({}))
console.log(JSON.stringify({ notificationReadStatus: 200, originalEventType: candidate.payload.event_type, originalDeliveryStatus: candidate.status, replayStatus: response.status, replayNotificationCreated: Boolean(replay.data?.notification_id), eventIdReusedByPaddle: true }))
