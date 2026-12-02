import { readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const values = new Map((await readFile('.env', 'utf8')).split(/\r?\n/).filter(line => line && !line.trim().startsWith('#')).map(line => {
  const index = line.indexOf('=')
  return [line.slice(0, index), line.slice(index + 1).trim().replace(/^(['"])(.*)\1$/, '$2')]
}))
const origin = process.env.STREAMSPHERE_LOCAL_URL || 'http://127.0.0.1:31414'
const email = 'paddle-integration@streamsphere.test'
const password = values.get('DEMO_PASSWORD')
let registration = await fetch(origin + '/api/v1/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
})
if (registration.status === 409) registration = await fetch(origin + '/api/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })
if (![200,201].includes(registration.status)) throw new Error(`Synthetic account authentication failed (${registration.status}).`)
const sessionCookie = registration.headers.get('set-cookie')?.split(';', 1)[0]
if (!sessionCookie) throw new Error('Synthetic registration did not issue a session.')
const cancellation = await fetch(origin + '/api/v1/subscription/cancel', { method: 'POST', headers: { Cookie: sessionCookie } })
if (!cancellation.ok && cancellation.status !== 409) throw new Error(`Synthetic account cancellation setup failed (${cancellation.status}).`)
const accountCheck = await fetch(origin + '/api/v1/me', { headers: { Cookie: sessionCookie } })
const accountData = await accountCheck.json()
  console.log(JSON.stringify({ syntheticAccountAuth: registration.status, setupCancellation: cancellation.status, serverSubscriptionState: accountData.subscription?.state || 'missing' }))
const browser = await chromium.launch({ headless: true })
try {
  const context = await browser.newContext()
  const [cookieName, cookieValue] = sessionCookie.split('=', 2)
  await context.addCookies([{ name: cookieName, value: cookieValue, url: origin }])
  const page = await context.newPage()
  let transactionId
  page.on('response', async response => {
    if (new URL(response.url()).pathname.endsWith('/subscription/checkout')) {
      try { const result=await response.json(); transactionId=result.transactionId } catch {}
    }
  })
  const providerFailures = []
  page.on('requestfailed', request => { if (new URL(request.url()).hostname.endsWith('paddle.com')) providerFailures.push({ host: new URL(request.url()).hostname, error: request.failure()?.errorText }) })
  page.on('response', async response => { const url=new URL(response.url()); if(url.hostname.endsWith('paddle.com')&&response.status()>=400){let body={};try{body=await response.json()}catch{};const first=body.errors?.[0];const detail=first?.details;const safe=typeof detail==='string'?detail.slice(0,160):Array.isArray(detail)?detail.map(item=>({code:item.code,field:item.field,message:String(item.message||'').slice(0,120)})):detail&&typeof detail==='object'?Object.keys(detail):[];providerFailures.push({host:url.hostname,path:url.pathname,status:response.status(),providerCode:body.error?.code||first?.code||body.code||'unknown',errorFields:Object.keys(first||{}),safeDetail:safe,source:first?.source&&{pointer:first.source.pointer,parameter:first.source.parameter}})} })
  page.setDefaultTimeout(15000)
  await page.goto(origin, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Account', exact: true }).click()
  await page.waitForFunction(() => !!window.Paddle)
  await page.waitForTimeout(500)
  const browserMe = await page.evaluate(async expected => { const result=await (await fetch('/api/v1/me')).json(); return { matches:result.email===expected,state:result.subscription?.state } }, email)
  const checkoutButton = page.getByRole('button', { name: /Subscribe with Paddle sandbox|Renew with Paddle sandbox/ })
  await checkoutButton.waitFor({ state: 'visible' })
  await checkoutButton.click()
  await page.waitForTimeout(3000)
  const detailsFrame = page.frames().find(frame => new URL(frame.url() || origin).hostname === 'sandbox-buy.paddle.com')
  if (detailsFrame) {
    const emailInput = detailsFrame.locator('input[name="email"]')
    if (await emailInput.count()) await emailInput.fill(email)
    const postalInput = detailsFrame.locator('input[name="postcode"]')
    if (await postalInput.count()) await postalInput.fill('400001')
    const continueButton = detailsFrame.getByRole('button', { name: 'Continue' })
    if (await continueButton.count()) { await continueButton.click(); await page.waitForTimeout(2000) }
  }
  const paymentFrame = page.frames().find(frame => new URL(frame.url() || origin).hostname === 'sandbox-buy.paddle.com')
  let paymentSubmitted = false
  if (paymentFrame && await paymentFrame.locator('input[name="cardNumber"]').count()) {
    await paymentFrame.locator('input[name="cardNumber"]').fill('4242424242424242')
    await paymentFrame.locator('input[name="cardHolder"]').fill('StreamSphere Sandbox Tester')
    await paymentFrame.locator('input[name="expiry"]').fill('12/30')
    await paymentFrame.locator('input[name="cvv"]').fill('100')
    const submit = paymentFrame.getByRole('button', { name: 'Subscribe now' })
    await submit.click()
    paymentSubmitted = true
    await page.waitForTimeout(5000)
  }
  const frames = []
  for (const frame of page.frames()) {
    if (!frame.url()) continue
    const url = new URL(frame.url())
    if (url.hostname.endsWith('paddle.com')) {
      const fields = await frame.locator('input').evaluateAll(elements => elements.map(element => ({
        type: element.type,
        name: element.name,
        autocomplete: element.autocomplete,
        placeholder: element.placeholder,
        label: element.getAttribute('aria-label'),
      }))).catch(() => [])
      const nestedHosts = await frame.locator('iframe').evaluateAll(elements => elements.map(element => { try { return new URL(element.src).hostname } catch { return 'unknown' } })).catch(() => [])
      const buttons = await frame.getByRole('button').allTextContents().catch(() => [])
      const heading = await frame.locator('body').innerText().then(text => text.slice(0, 300).replaceAll(email, '[synthetic-email]')).catch(() => '')
      frames.push({ host: url.hostname, fields, nestedHosts, buttons, heading })
    }
  }
  let subscription = null
  let transactionStatus = null
  for (let attempt=0;attempt<20;attempt++) {
    const response=await fetch(origin+'/api/v1/subscription',{headers:{Cookie:sessionCookie}})
    if(response.ok)subscription=await response.json()
    if(subscription?.enabled&&transactionId) {
      const check=await fetch(`https://sandbox-api.paddle.com/transactions/${encodeURIComponent(transactionId)}`,{headers:{Authorization:`Bearer ${values.get('PADDLE_API_KEY')}`,Accept:'application/json'}})
      const payload=await check.json().catch(()=>({}));transactionStatus=payload.data?.status||null
      if(transactionStatus==='completed')break
    }
    await new Promise(resolve=>setTimeout(resolve,1000))
  }
  const purchaseVerified=transactionStatus==='completed'&&subscription?.enabled===true&&subscription?.state==='active'
  let activePlaybackStatus=null
  let playbackContentId=null
  if(purchaseVerified){const catalogResponse=await fetch(origin+'/api/v1/catalog?page=1',{headers:{Cookie:sessionCookie}});const catalog=await catalogResponse.json();const content=catalog.items?.find(item=>item.playable);if(content){playbackContentId=content.id;const playback=await fetch(origin+`/api/v1/playback/${encodeURIComponent(content.id)}`,{method:'POST',headers:{Cookie:sessionCookie,'Content-Type':'application/json'}});activePlaybackStatus=playback.status}}
  let cancellationResult=null
  let afterCancellation=null
  let revokedPlaybackStatus=null
  if(purchaseVerified){const response=await fetch(origin+'/api/v1/subscription/cancel',{method:'POST',headers:{Cookie:sessionCookie}});cancellationResult=response.status;if(response.ok){const state=await fetch(origin+'/api/v1/subscription',{headers:{Cookie:sessionCookie}});if(state.ok)afterCancellation=await state.json();if(playbackContentId){const playback=await fetch(origin+`/api/v1/playback/${encodeURIComponent(playbackContentId)}`,{method:'POST',headers:{Cookie:sessionCookie,'Content-Type':'application/json'}});revokedPlaybackStatus=playback.status}}}
  console.log(JSON.stringify({ syntheticAccountAuth: registration.status, paymentSubmitted, transactionId:transactionId||null, transactionStatus, entitlementState:subscription?.state||null, entitlementEnabled:subscription?.enabled??null, activePlaybackStatus, purchaseVerified, applicationCancellationStatus:cancellationResult, cancellationState:afterCancellation?.state||null, cancellationEntitlementEnabled:afterCancellation?.enabled??null, revokedPlaybackStatus, providerFailures:providerFailures.slice(0,8) }))
  await context.close()
} finally {
  await browser.close()
}
