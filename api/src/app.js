import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { randomUUID, createHmac } from 'node:crypto'
import multer from 'multer'
import { db, transaction } from './db.js'
import { applyPaymentEvent } from './integrations.js'
import expressRaw from 'express'
import { readiness } from './observability.js'
import { authenticate, matches, dummy, digest, token, failure } from './security.js'
import accountRoutes from './routes/accounts.js'
import playbackRoutes from './routes/playback.js'
import subscriptionRoutes from './routes/subscriptions.js'
import catalogRoutes from './routes/catalog.js'
import contentRoutes from './routes/content.js'
import jobRoutes from './routes/jobs.js'
import recommendationRoutes from './routes/recommendations.js'

export const app = express()
const api = express.Router()
const uuid = z.uuid()
const cookie = { httpOnly:true, sameSite:'strict', secure:process.env.NODE_ENV==='production', path:'/', maxAge:8*3600000 }
const startedAt=Date.now()
const validate = (schema, data) => schema.parse(data)
const query = (sql, params) => db.query(sql, params).then(result => result.rows)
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
app.use(express.json({limit:'32kb'}))
app.use('/api/v1',api)
api.get('/health',(_req,res)=>res.json({status:'ok'}))
api.get('/metrics',async(req,res)=>{
  const expected=process.env.METRICS_TOKEN
  if(expected&&req.get('authorization')!=='Bearer '+expected) throw failure(401,'Metrics authorization required.')
  const [jobs]=await query("SELECT count(*)::int AS total,count(*) FILTER(WHERE state='failed')::int AS failed,count(*) FILTER(WHERE state='queued')::int AS queued,count(*) FILTER(WHERE state='running')::int AS running FROM jobs")
  res.type('text/plain').send('# HELP streamsphere_uptime_seconds API uptime in seconds\n# TYPE streamsphere_uptime_seconds gauge\nstreamsphere_uptime_seconds '+Math.floor((Date.now()-startedAt)/1000)+'\n# TYPE streamsphere_jobs gauge\nstreamsphere_jobs{state="queued"} '+jobs.queued+'\nstreamsphere_jobs{state="running"} '+jobs.running+'\nstreamsphere_jobs{state="failed"} '+jobs.failed+'\n')
})
api.get('/ready',async(_req,res)=>{const status=await readiness();res.status(status.ready?200:503).json(status)})
api.post('/login',rateLimit({windowMs:60000,limit:process.env.NODE_ENV==='production'?10:80,legacyHeaders:false,message:{error:'Too many attempts. Try again shortly.'}}),async(req,res)=>{
  const {email,password}=validate(z.object({email:z.email().max(254),password:z.string().min(1).max(128)}),req.body)
  const [account]=await query('SELECT * FROM accounts WHERE email=$1',[email.toLowerCase()])
  if (!matches(password,account?.password_hash || dummy) || !account) throw failure(401,'Email or password is incorrect.')
  const secret=token()
  await transaction(async client=>{
    const {rows:[device]}=await client.query('INSERT INTO devices(account_id) VALUES($1) RETURNING id',[account.id])
    await client.query("INSERT INTO auth_sessions VALUES($1,$2,$3,now()+interval '8 hours')",[digest(secret),account.id,device.id])
  })
  res.cookie('streamsphere',secret,cookie).json({email:account.email,role:account.role})
})
api.post('/register',async(req,res)=>{
  const {email,password}=z.object({email:z.email().max(254),password:z.string().min(12).max(128)}).parse(req.body)
  const account=await transaction(async client=>{
    const {rows:[created]}=await client.query("INSERT INTO accounts(email,password_hash,role) VALUES($1,$2,'viewer') RETURNING id,email,role",[email.toLowerCase(),(await import('./security.js')).hashPassword(password)])
    await client.query("INSERT INTO subscriptions(account_id,expires_at,state) VALUES($1,now()+interval '30 days','active')",[created.id])
    await client.query("INSERT INTO entitlements(account_id) VALUES($1)",[created.id])
    const {rows:[device]}=await client.query('INSERT INTO devices(account_id) VALUES($1) RETURNING id',[created.id])
    const secret=token()
    await client.query("INSERT INTO auth_sessions VALUES($1,$2,$3,now()+interval '8 hours')",[(await import('./security.js')).digest(secret),created.id,device.id])
    return {created,secret}
  })
  res.cookie('streamsphere',account.secret,cookie).status(201).json(account.created)
})
api.use(authenticate)
api.use(accountRoutes)
api.use(playbackRoutes)
api.use(subscriptionRoutes)
api.use(catalogRoutes)
api.use(contentRoutes)
api.use(jobRoutes)
api.use(recommendationRoutes)
api.get('/me',async(req,res)=>{
  const [subscription]=await query('SELECT state,expires_at FROM subscriptions WHERE account_id=$1',[req.user.id])
  res.json({email:req.user.email,role:req.user.role,subscription})
})
api.post('/refresh',async(req,res)=>{
  const secret=token()
  const result=await db.query("UPDATE auth_sessions SET token_hash=$1,expires_at=now()+interval '8 hours' WHERE token_hash=$2 AND expires_at>now()",[digest(secret),req.user.token_hash])
  if (!result.rowCount) throw failure(401,'Sign in again.')
  res.cookie('streamsphere',secret,cookie).json({ok:true})
})
api.post('/logout',async(req,res)=>{
  await db.query('UPDATE devices SET revoked_at=now() WHERE id=$1',[req.user.device_id])
  res.clearCookie('streamsphere',{...cookie,maxAge:undefined}).sendStatus(204)
})
api.get('/devices',async(req,res)=>res.json(await query(`SELECT d.id,d.created_at,d.revoked_at,(d.id=$2) AS current FROM devices d WHERE d.account_id=$1 ORDER BY d.created_at DESC LIMIT 50`,[req.user.id,req.user.device_id])))
api.delete('/devices/:id',async(req,res)=>{
 const id=uuid.parse(req.params.id);if(id===req.user.device_id)throw failure(409,'Use sign out to end this device session.')
 const count=await transaction(async client=>{const {rows:[d]}=await client.query('SELECT id FROM devices WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR UPDATE',[id,req.user.id]);if(!d)throw failure(404,'Device unavailable.');await client.query('UPDATE devices SET revoked_at=now() WHERE id=$1',[id]);await client.query('DELETE FROM playback_sessions WHERE device_id=$1',[id]);await client.query('DELETE FROM auth_sessions WHERE device_id=$1',[id]);return 1})
 res.sendStatus(204)
})
app.use((_req,_res,next)=>next(failure(404,'Endpoint unavailable.')))
app.use((error,req,res,next)=>{
  if (res.headersSent) return next(error)
  const status=error.code==='LIMIT_FILE_SIZE' || error.type==='entity.too.large' ? 413 : error instanceof multer.MulterError || error instanceof z.ZodError || error.type==='entity.parse.failed' ? 400 : error.code==='23505' ? 409 : error.httpStatus || 500
  if (status>=500) console.error(JSON.stringify({requestId:res.get('X-Request-Id'),type:error.code || error.name}))
  res.status(status).json({error:error.httpStatus ? error.message : ({
    400:'Check the supplied fields and try again.',409:'That record already exists.',413:'The request is too large.'
  }[status] || 'The service could not complete this request.'),requestId:res.get('X-Request-Id')})
})
