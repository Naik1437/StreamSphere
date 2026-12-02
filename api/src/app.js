import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import { z } from 'zod'
import { randomUUID, createHmac } from 'node:crypto'
import multer from 'multer'
import { applyPaymentEvent } from './integrations.js'
import expressRaw from 'express'
import { authenticate, failure } from './security.js'
import healthRoutes from './routes/health.js'
import authRoutes from './routes/auth.js'
import accountRoutes from './routes/accounts.js'
import playbackRoutes from './routes/playback.js'
import subscriptionRoutes from './routes/subscriptions.js'
import catalogRoutes from './routes/catalog.js'
import contentRoutes from './routes/content.js'
import jobRoutes from './routes/jobs.js'
import recommendationRoutes from './routes/recommendations.js'
import { applyPaddleEvent, validPaddleSignature } from './paddle.js'

export const app = express()
const api = express.Router()
app.disable('x-powered-by')
app.use(helmet(),cookieParser())
app.use((req,res,next) => {
  const id=randomUUID()
  res.set({'X-Request-Id':id,'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'})
  const started=Date.now()
  res.on('finish',()=>console.log(JSON.stringify({id,method:req.method,route:req.route?.path,status:res.statusCode,ms:Date.now()-started})))
  if (!['GET','HEAD','OPTIONS'].includes(req.method) && req.get('Sec-Fetch-Site') && !['same-origin','none'].includes(req.get('Sec-Fetch-Site'))) return next(failure(403,'Use the StreamSphere application to make changes.'))
  next()
})
app.post('/api/v1/webhooks/stripe',expressRaw.raw({type:'application/json',limit:'128kb'}),async(req,res)=>{
  const secret=process.env.PAYMENT_WEBHOOK_SECRET
  const supplied=req.get('stripe-signature')?.split(',').map(part=>part.trim()).find(part=>part.startsWith('v1='))?.slice(3)
  const timestamp=req.get('stripe-signature')?.split(',').map(part=>part.trim()).find(part=>part.startsWith('t='))?.slice(2)
  const signed=createHmac('sha256',secret||'').update((timestamp||'')+'.').update(req.body).digest()
  if(!secret||!timestamp||Math.abs(Date.now()/1000-Number(timestamp))>300||!/^[a-f0-9]{64}$/i.test(supplied||'')||!signed.equals(Buffer.from(supplied,'hex'))) throw failure(400,'Webhook signature is invalid.')
  let event
  try { event=JSON.parse(req.body.toString('utf8')) } catch { throw failure(400,'Webhook payload is invalid.') }
  await applyPaymentEvent(event)
  res.json({received:true})
})
app.post('/api/v1/webhooks/paddle',expressRaw.raw({type:'application/json',limit:'128kb'}),async(req,res)=>{
  if(!validPaddleSignature(req.body,req.get('paddle-signature')))throw failure(400,'Paddle webhook signature is invalid.')
  let event
  try{event=JSON.parse(req.body.toString('utf8'))}catch{throw failure(400,'Paddle webhook payload is invalid.')}
  await applyPaddleEvent(event)
  res.json({received:true})
})
app.use(express.json({limit:'32kb'}))
app.use('/api/v1',api)
api.use(healthRoutes)
api.use(authRoutes)
api.use(authenticate)
api.use(accountRoutes)
api.use(playbackRoutes)
api.use(subscriptionRoutes)
api.use(catalogRoutes)
api.use(contentRoutes)
api.use(jobRoutes)
api.use(recommendationRoutes)
app.use((_req,_res,next)=>next(failure(404,'Endpoint unavailable.')))
app.use((error,req,res,next)=>{
  if (res.headersSent) return next(error)
  const status=error.code==='LIMIT_FILE_SIZE' || error.type==='entity.too.large' ? 413 : error instanceof multer.MulterError || error instanceof z.ZodError || error.type==='entity.parse.failed' ? 400 : error.code==='23505' ? 409 : error.httpStatus || 500
  if (status>=500) console.error(JSON.stringify({requestId:res.get('X-Request-Id'),type:error.code || error.name,...(error.providerCode?{providerCode:error.providerCode,providerStatus:error.providerStatus}:{})}))
  res.status(status).json({error:error.httpStatus ? error.message : ({
    400:'Check the supplied fields and try again.',409:'That record already exists.',413:'The request is too large.'
  }[status] || 'The service could not complete this request.'),requestId:res.get('X-Request-Id')})
})
