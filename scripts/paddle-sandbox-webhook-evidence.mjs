import { readFile } from 'node:fs/promises'
const values = new Map((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => line && !line.trim().startsWith('#')).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]
}))
const [transactionId, subscriptionId] = process.argv.slice(2)
if (!/^txn_[a-z0-9]{26}$/.test(transactionId || '') || !/^sub_[a-z0-9]{26}$/.test(subscriptionId || '')) throw new Error('Pass a synthetic sandbox transaction and subscription ID.')
const base = 'https://sandbox-api.paddle.com'
const headers = { Authorization: `Bearer ${values.get('PADDLE_API_KEY')}`, Accept: 'application/json' }
const response = await fetch(base + '/notifications?per_page=100', { headers, signal: AbortSignal.timeout(8000) })
if (!response.ok) throw new Error(`Paddle notification evidence request failed (${response.status}).`)
const result = await response.json()
const matches = result.data.filter(item => [transactionId, subscriptionId].includes(item.payload?.data?.id) && item.origin === 'event')
const evidence = []
for (const item of matches) {
  const logsResponse = await fetch(`${base}/notifications/${encodeURIComponent(item.id)}/logs`, { headers, signal: AbortSignal.timeout(8000) })
  const logs = logsResponse.ok ? await logsResponse.json() : { data: [] }
  evidence.push({ eventType: item.payload.event_type, status: item.status, attempts: item.times_attempted, responseCodes: logs.data.map(log => log.response_code) })
}
console.log(JSON.stringify({ notificationApiStatus: response.status, matchingProviderNotifications: evidence.length, notifications: evidence }))
