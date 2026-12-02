import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, createHash } from 'node:crypto'
import { deliverEmail, startCheckout, validPaymentSignature } from '../src/integrations.js'
import { validPaddleSignature } from '../src/paddle.js'

test('email sandbox request is authenticated, bounded and retried on transient failure',async()=>{
  const previous={token:process.env.MAILTRAP_TOKEN,inbox:process.env.MAILTRAP_INBOX_ID,fetch:globalThis.fetch}
  let attempts=0
  process.env.MAILTRAP_TOKEN='test-mail-token';process.env.MAILTRAP_INBOX_ID='test-inbox'
  globalThis.fetch=async(url,options)=>{
    assert.match(String(url),/sandbox\.api\.mailtrap\.io/)
    assert.equal(options.headers.Authorization,'Bearer test-mail-token')
    assert.ok(options.signal)
    attempts++
    return new Response('',{status:attempts===1?503:200})
  }
  try { await deliverEmail({to:'viewer@streamsphere.test',subject:'Test',text:'Synthetic'});assert.equal(attempts,2) }
  finally {
    if(previous.token===undefined)delete process.env.MAILTRAP_TOKEN;else process.env.MAILTRAP_TOKEN=previous.token
    if(previous.inbox===undefined)delete process.env.MAILTRAP_INBOX_ID;else process.env.MAILTRAP_INBOX_ID=previous.inbox
    globalThis.fetch=previous.fetch
  }
})

test('Stripe checkout uses test credentials, timeout and a stable idempotency key',async()=>{
  const previous={key:process.env.STRIPE_SECRET_KEY,price:process.env.STRIPE_TEST_PRICE_ID,fetch:globalThis.fetch}
  const headers=[]
  process.env.STRIPE_SECRET_KEY='sk_test_synthetic';process.env.STRIPE_TEST_PRICE_ID='price_test_synthetic'
  globalThis.fetch=async(_url,options)=>{headers.push(options.headers);assert.ok(options.signal);return Response.json({url:'https://checkout.stripe.com/c/test'})}
  try {
    const first=await startCheckout('00000000-0000-0000-0000-000000000001','viewer@streamsphere.test','renewal-request-42')
    const second=await startCheckout('00000000-0000-0000-0000-000000000001','viewer@streamsphere.test','renewal-request-42')
    assert.equal(first,'https://checkout.stripe.com/c/test');assert.equal(second,first)
    assert.match(headers[0].Authorization,/Bearer sk_test_synthetic/)
    assert.equal(headers[0]['Idempotency-Key'],headers[1]['Idempotency-Key'])
    assert.equal(headers[0]['Idempotency-Key'],createHash('sha256').update('00000000-0000-0000-0000-000000000001:renewal-request-42').digest('hex'))
  } finally {
    if(previous.key===undefined)delete process.env.STRIPE_SECRET_KEY;else process.env.STRIPE_SECRET_KEY=previous.key
    if(previous.price===undefined)delete process.env.STRIPE_TEST_PRICE_ID;else process.env.STRIPE_TEST_PRICE_ID=previous.price
    globalThis.fetch=previous.fetch
  }
})

test('Stripe checkout retries transient outage and exposes a bounded terminal failure',async()=>{
  const previous={key:process.env.STRIPE_SECRET_KEY,price:process.env.STRIPE_TEST_PRICE_ID,fetch:globalThis.fetch}
  process.env.STRIPE_SECRET_KEY='sk_test_synthetic';process.env.STRIPE_TEST_PRICE_ID='price_test_synthetic'
  let attempts=0;const keys=[]
  globalThis.fetch=async(_url,options)=>{attempts++;keys.push(options.headers['Idempotency-Key']);return attempts===1?new Response('',{status:503}):Response.json({url:'https://checkout.stripe.com/c/recovered'})}
  try {
    assert.equal(await startCheckout('00000000-0000-0000-0000-000000000001','viewer@streamsphere.test','failure-retry'), 'https://checkout.stripe.com/c/recovered')
    assert.equal(attempts,2);assert.equal(keys[0],keys[1])
    attempts=0;globalThis.fetch=async()=>{attempts++;throw new Error('simulated network outage')}
    await assert.rejects(startCheckout('00000000-0000-0000-0000-000000000001','viewer@streamsphere.test','failure-terminal'),error=>error.httpStatus===503)
    assert.equal(attempts,3)
  } finally {
    if(previous.key===undefined)delete process.env.STRIPE_SECRET_KEY;else process.env.STRIPE_SECRET_KEY=previous.key
    if(previous.price===undefined)delete process.env.STRIPE_TEST_PRICE_ID;else process.env.STRIPE_TEST_PRICE_ID=previous.price
    globalThis.fetch=previous.fetch
  }
})

test('email sandbox reports a terminal outage after bounded retries',async()=>{
  const previous={token:process.env.MAILTRAP_TOKEN,inbox:process.env.MAILTRAP_INBOX_ID,fetch:globalThis.fetch}
  let attempts=0;process.env.MAILTRAP_TOKEN='test-mail-token';process.env.MAILTRAP_INBOX_ID='test-inbox'
  globalThis.fetch=async()=>{attempts++;return new Response('',{status:503})}
  try{await assert.rejects(deliverEmail({to:'viewer@streamsphere.test',subject:'Test',text:'Synthetic'}),/rejected/);assert.equal(attempts,3)}
  finally{if(previous.token===undefined)delete process.env.MAILTRAP_TOKEN;else process.env.MAILTRAP_TOKEN=previous.token;if(previous.inbox===undefined)delete process.env.MAILTRAP_INBOX_ID;else process.env.MAILTRAP_INBOX_ID=previous.inbox;globalThis.fetch=previous.fetch}
})

test('Stripe webhook signature accepts exact bytes and rejects tampering',()=>{
  const previous=process.env.PAYMENT_WEBHOOK_SECRET
  process.env.PAYMENT_WEBHOOK_SECRET='sandbox-only-secret'
  try {
    const raw=Buffer.from('{"id":"evt_test","type":"customer.subscription.updated"}')
    const signature=createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET).update(raw).digest('hex')
    assert.equal(validPaymentSignature(raw,signature),true)
    assert.equal(validPaymentSignature(Buffer.concat([raw,Buffer.from(' ')]),signature),false)
  } finally { if(previous===undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;else process.env.PAYMENT_WEBHOOK_SECRET=previous }
})

test('Paddle webhook verifies raw body, five-minute timestamp, and constant-time signature',()=>{
  const previous=process.env.PADDLE_WEBHOOK_SECRET
  process.env.PADDLE_WEBHOOK_SECRET='sandbox-paddle-notification-secret'
  try{
    const raw=Buffer.from('{"event_id":"evt_paddle_test","event_type":"subscription.activated","data":{"status":"active"}}')
    const timestamp=Math.floor(Date.now()/1000)
    const digest=createHmac('sha256',process.env.PADDLE_WEBHOOK_SECRET).update(`${timestamp}:`).update(raw).digest('hex')
    const header=`ts=${timestamp};h1=${digest}`
    assert.equal(validPaddleSignature(raw,header),true)
    assert.equal(validPaddleSignature(Buffer.concat([raw,Buffer.from(' ')]),header),false)
    assert.equal(validPaddleSignature(raw,`ts=${timestamp-301};h1=${digest}`),false)
  }finally{if(previous===undefined)delete process.env.PADDLE_WEBHOOK_SECRET;else process.env.PADDLE_WEBHOOK_SECRET=previous}
})
