import express from 'express'
import { createHmac } from 'node:crypto'
import { z } from 'zod'
import { db, transaction } from '../db.js'
import { failure } from '../security.js'
import { applyPaymentEvent, deliverEmail, startCheckout, validPaymentSignature } from '../integrations.js'
import { cancelPaddleSubscription, createPaddleCheckout, paddleClientConfig, paddleEnabled } from '../paddle.js'

const routes=express.Router()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
const uuid=z.uuid()
routes.get('/subscription',async(req,res)=>{
  const [subscription]=await query('SELECT s.state,s.expires_at,e.enabled FROM subscriptions s JOIN entitlements e USING(account_id) WHERE s.account_id=$1',[req.user.id])
  if(!subscription)throw failure(404,'Subscription unavailable.')
  res.json(subscription)
})
routes.get('/paddle/config',async(_req,res)=>res.json(paddleClientConfig()))
routes.post('/subscription/cancel',async(req,res)=>{
  const [current]=await query('SELECT provider,provider_subscription_id FROM subscriptions WHERE account_id=$1 AND state=$2 AND expires_at>now()',[req.user.id,'active'])
  if(current?.provider==='paddle'&&current.provider_subscription_id) await cancelPaddleSubscription(current.provider_subscription_id)
  await transaction(async client=>{
    const {rows:[row]}=await client.query("UPDATE subscriptions SET state='canceled' WHERE account_id=$1 AND state='active' AND expires_at>now() RETURNING account_id",[req.user.id])
    if(!row)throw failure(409,'There is no active subscription to cancel.')
    await client.query('UPDATE entitlements SET enabled=false WHERE account_id=$1',[req.user.id])
    await client.query('DELETE FROM playback_sessions WHERE account_id=$1',[req.user.id])
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,'cancel_subscription',req.user.id])
  })
  const updated=(await query('SELECT state,expires_at FROM subscriptions WHERE account_id=$1',[req.user.id]))[0]
  if(process.env.MAILTRAP_TOKEN)void deliverEmail({to:req.user.email,subject:'Subscription cancellation confirmed',text:'Your subscription stays active until '+updated.expires_at+'.'}).catch(error=>console.error(JSON.stringify({event:'sandbox_email_failed',type:error.name})))
  res.json(updated)
})
routes.post('/subscription/checkout',async(req,res)=>{
  const key=req.get('Idempotency-Key');if(!key||key.length>100)throw failure(400,'Idempotency-Key header is required.')
  if(paddleEnabled())return res.json({provider:'paddle',...await createPaddleCheckout(req.user.id,key)})
  res.json({url:await startCheckout(req.user.id,req.user.email,key)})
})
routes.post('/subscription/dev-checkout',async(req,res)=>{
  if(process.env.NODE_ENV==='production')throw failure(404,'Endpoint unavailable.')
  const id=req.get('Idempotency-Key');if(!id||id.length>100)throw failure(400,'Idempotency-Key header is required.')
  await applyPaymentEvent({id:'dev_'+id,type:'checkout.session.completed',data:{object:{client_reference_id:req.user.id}}})
  res.json((await query('SELECT state,expires_at FROM subscriptions WHERE account_id=$1',[req.user.id]))[0])
})
routes.post('/webhooks/dev-entitlement',async(req,res)=>{
  if(process.env.NODE_ENV==='production'||!process.env.PAYMENT_WEBHOOK_SECRET)throw failure(404,'Endpoint unavailable.')
  const accountId=uuid.parse(req.body.accountId)
  const event={id:req.get('Idempotency-Key'),type:req.body.enabled?'checkout.session.completed':'subscription.deleted',data:{object:{client_reference_id:accountId,metadata:{account_id:accountId}}}}
  if(!event.id)throw failure(400,'Idempotency-Key header is required.')
  const body=JSON.stringify(event),signature=createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET).update(body).digest('hex')
  if(!validPaymentSignature(Buffer.from(body),signature))throw failure(400,'Webhook signature is invalid.')
  await applyPaymentEvent(event)
  res.json({received:true})
})
export default routes
