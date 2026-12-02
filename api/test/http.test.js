import { test } from 'node:test'
import assert from 'node:assert/strict'
import request from 'supertest'
import { app } from '../src/app.js'

test('health responds with request ID and no-store',async()=>{
  const response=await request(app).get('/api/v1/health').expect(200)
  assert.ok(response.headers['x-request-id'])
  assert.match(response.headers['cache-control'],/no-store/)
})
test('invalid login shape is rejected before database access',async()=>{
  await request(app).post('/api/v1/login').send({email:'invalid'}).expect(400)
})
test('anonymous catalog access is denied',async()=>{
  await request(app).get('/api/v1/catalog').expect(401)
})
test('anonymous media access is denied',async()=>{
  await request(app).get('/api/v1/media/6bb10ace-794b-4969-a5a2-a78f39c135c5').expect(401)
})
test('private thumbnail, device, support and renewal routes require an authenticated session',async()=>{
  await request(app).get('/api/v1/thumbnails/6bb10ace-794b-4969-a5a2-a78f39c135c5').expect(401)
  await request(app).get('/api/v1/devices').expect(401)
  await request(app).get('/api/v1/support/accounts?search=viewer&page=1').expect(401)
  await request(app).post('/api/v1/subscription/checkout').expect(401)
})
test('authenticated route modules keep profile, refresh, logout, devices and role administration protected',async()=>{
  await request(app).get('/api/v1/me').expect(401)
  await request(app).post('/api/v1/refresh').expect(401)
  await request(app).post('/api/v1/logout').expect(401)
  await request(app).delete('/api/v1/devices/6bb10ace-794b-4969-a5a2-a78f39c135c5').expect(401)
  await request(app).patch('/api/v1/admin/accounts/6bb10ace-794b-4969-a5a2-a78f39c135c5').send({role:'admin'}).expect(401)
})
test('cross-origin write is rejected',async()=>{
  await request(app).post('/api/v1/login').set('Sec-Fetch-Site','cross-site').send({}).expect(403)
})
test('Stripe webhook is checked against the raw request body',async()=>{
  const previous=process.env.PAYMENT_WEBHOOK_SECRET
  delete process.env.PAYMENT_WEBHOOK_SECRET
  try {
    await request(app).post('/api/v1/webhooks/stripe').set('Content-Type','application/json').send('{"id":"evt_invalid_signature","type":"customer.subscription.updated"}').expect(400)
  } finally {
    if(previous===undefined) delete process.env.PAYMENT_WEBHOOK_SECRET
    else process.env.PAYMENT_WEBHOOK_SECRET=previous
  }
})
test('Paddle sandbox webhook rejects unsigned raw requests before event persistence',async()=>{
  const previous=process.env.PADDLE_WEBHOOK_SECRET
  delete process.env.PADDLE_WEBHOOK_SECRET
  try{
    await request(app).post('/api/v1/webhooks/paddle').set('Content-Type','application/json').send('{"event_id":"evt_unsigned","event_type":"subscription.activated","data":{}}').expect(400)
  }finally{if(previous===undefined)delete process.env.PADDLE_WEBHOOK_SECRET;else process.env.PADDLE_WEBHOOK_SECRET=previous}
})
