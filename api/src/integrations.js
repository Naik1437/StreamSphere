import { createHmac, timingSafeEqual } from 'node:crypto'
import { createHash } from 'node:crypto'
import { db, transaction } from './db.js'

export function validPaymentSignature(rawBody, supplied) {
  if (!process.env.PAYMENT_WEBHOOK_SECRET || !/^[a-f0-9]{64}$/i.test(supplied || '')) return false
  return timingSafeEqual(createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET).update(rawBody).digest(), Buffer.from(supplied,'hex'))
}
export async function deliverEmail({to,subject,text}) {
  if (!process.env.MAILTRAP_TOKEN || !process.env.MAILTRAP_INBOX_ID) throw new Error('Email sandbox credentials are not configured.')
  let response
  for(let attempt=0;attempt<3;attempt++){
    try {
      response=await fetch('https://sandbox.api.mailtrap.io/api/send/'+encodeURIComponent(process.env.MAILTRAP_INBOX_ID),{
        method:'POST',headers:{Authorization:'Bearer '+process.env.MAILTRAP_TOKEN,'Content-Type':'application/json'},
        body:JSON.stringify({from:{email:'noreply@streamsphere.test',name:'StreamSphere'},to:[{email:to}],subject,text}),
        signal:AbortSignal.timeout(5000)
      })
      if(response.ok||response.status<500)break
    } catch(error) {
      if(attempt===2)throw error
    }
    await new Promise(resolve=>setTimeout(resolve,250*2**attempt))
  }
  if(!response.ok) throw new Error('Email sandbox rejected the message.')
}
export async function startCheckout(accountId, email, requestKey) {
  if(!process.env.STRIPE_SECRET_KEY) throw Object.assign(new Error('Sandbox checkout is not configured.'),{httpStatus:503})
  const form=new URLSearchParams({mode:'subscription','success_url':process.env.CHECKOUT_SUCCESS_URL || 'http://localhost:31414/?subscription=success','cancel_url':process.env.CHECKOUT_CANCEL_URL || 'http://localhost:31414/?subscription=cancel','customer_email':email,'client_reference_id':accountId,'metadata[account_id]':accountId,'line_items[0][price]':process.env.STRIPE_TEST_PRICE_ID || '', 'line_items[0][quantity]':'1'})
  if(!process.env.STRIPE_TEST_PRICE_ID) throw Object.assign(new Error('Stripe test price is not configured.'),{httpStatus:503})
  const idempotency=createHash('sha256').update(accountId+':'+requestKey).digest('hex')
  let result
  for(let attempt=0;attempt<3;attempt++){
    try {
      const response=await fetch('https://api.stripe.com/v1/checkout/sessions',{method:'POST',headers:{Authorization:'Bearer '+process.env.STRIPE_SECRET_KEY,'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':idempotency},body:form,signal:AbortSignal.timeout(5000)})
      result=await response.json()
      if(response.ok&&result.url)return result.url
      if(response.status<500)break
    } catch(error) { if(attempt===2)throw Object.assign(new Error('Sandbox checkout is temporarily unavailable.'),{httpStatus:503,cause:error}) }
    await new Promise(resolve=>setTimeout(resolve,250*2**attempt))
  }
  throw Object.assign(new Error('Sandbox checkout is temporarily unavailable.'),{httpStatus:503})
}
export async function applyPaymentEvent(event) {
  if(!event?.id || typeof event.type!=='string') throw Object.assign(new Error('Invalid webhook event.'),{httpStatus:400})
  await transaction(async client=>{
    const inserted=await client.query('INSERT INTO webhook_events(provider,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id',['stripe',event.id])
    if(!inserted.rowCount) return
    if(event.type==='checkout.session.completed'){
      const accountId=event.data?.object?.client_reference_id || event.data?.object?.metadata?.account_id
      if(!accountId) throw Object.assign(new Error('Checkout event has no account reference.'),{httpStatus:400})
      const lock=await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[accountId])
      if(!lock.rowCount) throw Object.assign(new Error('Account unavailable.'),{httpStatus:404})
      await client.query("INSERT INTO subscriptions(account_id,expires_at,state) VALUES($1,now()+interval '30 days','active') ON CONFLICT(account_id) DO UPDATE SET expires_at=now()+interval '30 days',state='active'",[accountId])
      await client.query('INSERT INTO entitlements(account_id,enabled) VALUES($1,true) ON CONFLICT(account_id) DO UPDATE SET enabled=true',[accountId])
      await client.query('DELETE FROM playback_sessions WHERE account_id=$1',[accountId])
    } else if(event.type==='customer.subscription.deleted' || event.type==='subscription.deleted') {
      const accountId=event.data?.object?.metadata?.account_id || event.data?.object?.client_reference_id
      if(!accountId) throw Object.assign(new Error('Subscription event has no account reference.'),{httpStatus:400})
      const lock=await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[accountId])
      if(!lock.rowCount) throw Object.assign(new Error('Account unavailable.'),{httpStatus:404})
      await client.query("UPDATE subscriptions SET state='expired' WHERE account_id=$1",[accountId])
      await client.query('UPDATE entitlements SET enabled=false WHERE account_id=$1',[accountId])
      await client.query('DELETE FROM playback_sessions WHERE account_id=$1',[accountId])
    }
  })
}
