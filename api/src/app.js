import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { randomUUID, createHmac } from 'node:crypto'
import multer from 'multer'
import { db, transaction } from './db.js'
import { cache, categories as cachedCategories } from './cache.js'
import { startCheckout, validPaymentSignature, applyPaymentEvent, deliverEmail } from './integrations.js'
import expressRaw from 'express'
import { storage } from './storage.js'
import { readiness } from './observability.js'
import { authenticate, permit, matches, dummy, digest, token, failure } from './security.js'

export const app = express()
const api = express.Router()
const uuid = z.uuid()
const cookie = { httpOnly:true, sameSite:'strict', secure:process.env.NODE_ENV==='production', path:'/', maxAge:8*3600000 }
const startedAt=Date.now()
const validate = (schema, data) => schema.parse(data)
const query = (sql, params) => db.query(sql, params).then(result => result.rows)
const contentInput = z.object({title:z.string().trim().min(1).max(120),description:z.string().trim().min(1).max(2000),category:z.string().trim().min(1).max(50)})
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
api.get('/catalog',async(req,res)=>{
  const {search,category,page}=validate(z.object({search:z.string().max(100).default(''),category:z.string().max(50).default(''),page:z.coerce.number().int().min(1).max(1000).default(1)}),req.query)
  const items=await query(`SELECT c.*,p.seconds,EXISTS(SELECT 1 FROM assets a JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=c.id) AS playable
    FROM content c LEFT JOIN progress p ON p.content_id=c.id AND p.account_id=$1
    WHERE c.published AND ($2='' OR strpos(lower(c.title),lower($2))>0) AND ($3='' OR c.category=$3)
    ORDER BY c.created_at DESC,c.id LIMIT 13 OFFSET $4`,[req.user.id,search,category,(page-1)*12])
  const categories=await cachedCategories(async()=>(await query('SELECT DISTINCT category FROM content WHERE published ORDER BY category')).map(item=>item.category))
  res.json({items:items.slice(0,12),next:items.length>12,categories})
})
api.get('/catalog/:id',async(req,res)=>{
  const [item]=await query(`SELECT c.*,EXISTS(SELECT 1 FROM assets a JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=c.id) AS playable,
    (SELECT p.seconds FROM progress p WHERE p.account_id=$2 AND p.content_id=c.id) AS seconds FROM content c WHERE c.id=$1 AND c.published`,[uuid.parse(req.params.id),req.user.id])
  if (!item) throw failure(404,'Title unavailable.')
  res.json(item)
})
api.get('/history',async(req,res)=>{
  res.json(await query('SELECT c.id,c.title,p.seconds,p.updated_at FROM progress p JOIN content c ON c.id=p.content_id WHERE p.account_id=$1 AND c.published ORDER BY p.updated_at DESC LIMIT 100',[req.user.id]))
})
api.get('/editor/content',permit('editor','operations','admin'),async(_req,res)=>res.json(await query('SELECT * FROM content ORDER BY created_at DESC LIMIT 100')))
api.post('/editor/content',permit('editor','admin'),async(req,res)=>{
  const item=contentInput.parse(req.body)
  const [created]=await query('INSERT INTO content(slug,title,description,category) VALUES($1,$2,$3,$4) RETURNING *',[randomUUID(),item.title,item.description,item.category])
  res.status(201).json(created)
})
api.patch('/editor/content/:id',permit('editor','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  const changes=z.object({title:z.string().trim().min(1).max(120),description:z.string().trim().min(1).max(2000),category:z.string().trim().min(1).max(50),published:z.boolean()}).partial().refine(value=>Object.keys(value).length>0).parse(req.body)
  const row=await transaction(async client=>{
    const {rows:[item]}=await client.query('UPDATE content SET title=coalesce($1,title),description=coalesce($2,description),category=coalesce($3,category),published=coalesce($4,published) WHERE id=$5 RETURNING *',[changes.title,changes.description,changes.category,changes.published,id])
    if (!item) throw failure(404,'Title unavailable.')
    if(changes.published!==undefined)await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,changes.published?'publish':'unpublish',id])
    return item
  })
  if (cache?.isReady) await cache.del('catalog:categories').catch(()=>{})
  res.json(row)
})
api.get('/playlists',async(req,res)=>res.json(await query(`SELECT p.id,p.name,coalesce(json_agg(json_build_object('id',c.id,'title',c.title)) FILTER(WHERE c.id IS NOT NULL),'[]') AS items
  FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id=p.id LEFT JOIN content c ON c.id=i.content_id AND c.published
  WHERE p.account_id=$1 GROUP BY p.id ORDER BY p.name`,[req.user.id])))
const nameInput=z.object({name:z.string().trim().min(1).max(80)})
api.post('/playlists',async(req,res)=>res.status(201).json((await query('INSERT INTO playlists(account_id,name) VALUES($1,$2) RETURNING id,name',[req.user.id,nameInput.parse(req.body).name]))[0]))
api.patch('/playlists/:id',async(req,res)=>{
  const rows=await query('UPDATE playlists SET name=$1 WHERE id=$2 AND account_id=$3 RETURNING id,name',[nameInput.parse(req.body).name,uuid.parse(req.params.id),req.user.id])
  if (!rows.length) throw failure(404,'Playlist unavailable.')
  res.json(rows[0])
})
api.delete('/playlists/:id',async(req,res)=>{
  const rows=await query('DELETE FROM playlists WHERE id=$1 AND account_id=$2 RETURNING id',[uuid.parse(req.params.id),req.user.id])
  if (!rows.length) throw failure(404,'Playlist unavailable.')
  res.sendStatus(204)
})
api.put('/playlists/:id/items/:content',async(req,res)=>{
  const id=uuid.parse(req.params.id)
  const content=uuid.parse(req.params.content)
  const [owned]=await query('SELECT p.id FROM playlists p JOIN content c ON c.id=$2 AND c.published WHERE p.id=$1 AND p.account_id=$3',[id,content,req.user.id])
  if (!owned) throw failure(404,'Playlist or title unavailable.')
  await query('INSERT INTO playlist_items VALUES($1,$2) ON CONFLICT DO NOTHING',[id,content])
  res.sendStatus(204)
})
api.delete('/playlists/:id/items/:content',async(req,res)=>{
  await query('DELETE FROM playlist_items i USING playlists p WHERE i.playlist_id=p.id AND p.id=$1 AND p.account_id=$2 AND i.content_id=$3',[uuid.parse(req.params.id),req.user.id,uuid.parse(req.params.content)])
  res.sendStatus(204)
})

const active=`JOIN subscriptions s ON s.account_id=d.account_id AND s.state='active' AND s.expires_at>now()
  JOIN entitlements e ON e.account_id=d.account_id AND e.enabled`
api.post('/playback/:content',async(req,res)=>{
  const content=uuid.parse(req.params.content)
  const user=req.user
  const session=await transaction(async client=>{
    await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[user.id])
    const {rowCount}=await client.query(`SELECT d.id FROM devices d ${active} WHERE d.id=$1 AND d.account_id=$2 AND d.revoked_at IS NULL`,[user.device_id,user.id])
    if (!rowCount) throw failure(403,'An active subscription is required.')
    const {rows:[asset]}=await client.query('SELECT a.id,r.duration FROM content c JOIN assets a ON a.content_id=c.id JOIN renditions r ON r.asset_id=a.id WHERE c.id=$1 AND c.published ORDER BY a.id LIMIT 1',[content])
    if (!asset) throw failure(404,'Playable media is unavailable.')
    const {rows:[policy]}=await client.query(`SELECT count(DISTINCT p.device_id)::int AS devices FROM playback_sessions p JOIN devices d ON d.id=p.device_id
      WHERE p.account_id=$1 AND p.device_id<>$2 AND p.expires_at>now() AND d.revoked_at IS NULL`,[user.id,user.device_id])
    if (policy.devices>=2) throw failure(409,'The concurrent device limit has been reached.')
    await client.query('DELETE FROM playback_sessions WHERE account_id=$1 AND (device_id=$2 OR expires_at<=now())',[user.id,user.device_id])
    const {rows:[entry]}=await client.query("INSERT INTO playback_sessions(account_id,device_id,content_id,asset_id,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes') RETURNING id",[user.id,user.device_id,content,asset.id])
    const {rows:[saved]}=await client.query('SELECT seconds FROM progress WHERE account_id=$1 AND content_id=$2',[user.id,content])
    return {id:entry.id,url:'/api/v1/media/'+entry.id,seconds:saved?.seconds ?? 0,duration:asset.duration}
  })
  res.status(201).json(session)
})
const currentSession=`FROM playback_sessions p JOIN devices d ON d.id=p.device_id
  ${active} JOIN content c ON c.id=p.content_id AND c.published
  JOIN renditions r ON r.asset_id=p.asset_id
  WHERE p.id=$1 AND p.account_id=$2 AND p.device_id=$3 AND d.revoked_at IS NULL AND p.expires_at>now()`
const scope=req=>[uuid.parse(req.params.id),req.user.id,req.user.device_id]
api.get('/media/:id',async(req,res,next)=>{
  const [entry]=await query('SELECT r.media_key '+currentSession,scope(req))
  if (!entry) throw failure(403,'Playback authorization expired or was withdrawn.')
  try {
    const object=await storage.get(entry.media_key,req.get('range'))
    res.set({'Accept-Ranges':'bytes','Content-Type':'video/mp4','Content-Length':String(object.end-object.start+1),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'})
    if(object.partial){res.status(206).set('Content-Range','bytes '+object.start+'-'+object.end+'/'+object.size)}
    object.stream.on('error',error=>res.destroy(error))
    object.stream.pipe(res)
  } catch(error) {
    if(error.status===416)return res.status(416).set('Content-Range','bytes */'+(error.size||'*')).end()
    next(failure(503,'Media temporarily unavailable.'))
  }
})
api.get('/thumbnails/:content',async(req,res,next)=>{
 const content=uuid.parse(req.params.content)
 const [asset]=await query(`SELECT r.thumbnail_key FROM content c JOIN assets a ON a.content_id=c.id JOIN renditions r ON r.asset_id=a.id WHERE c.id=$1 AND c.published AND r.thumbnail_key IS NOT NULL ORDER BY a.id LIMIT 1`,[content])
 if(!asset)throw failure(404,'Thumbnail unavailable.')
 const allowed=['editor','operations','admin'].includes(req.user.role) || (await query(`SELECT 1 FROM devices d ${active} WHERE d.id=$1 AND d.account_id=$2 AND d.revoked_at IS NULL LIMIT 1`,[req.user.device_id,req.user.id])).length>0
 if(!allowed)throw failure(403,'An active subscription is required.')
 try{const object=await storage.get(asset.thumbnail_key);res.set({'Content-Type':'image/jpeg','Content-Length':String(object.size),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});object.stream.pipe(res)}catch{next(failure(503,'Thumbnail temporarily unavailable.'))}
})
api.put('/playback/:id/progress',async(req,res)=>{
  const seconds=z.object({seconds:z.number().min(0).max(86400)}).parse(req.body).seconds
  const rows=await query(`INSERT INTO progress(account_id,content_id,seconds)
    SELECT p.account_id,p.content_id,least($4,r.duration) ${currentSession}
    ON CONFLICT(account_id,content_id) DO UPDATE SET seconds=excluded.seconds,updated_at=now() RETURNING seconds`,[...scope(req),seconds])
  if (!rows.length) throw failure(403,'Playback authorization expired or was withdrawn.')
  res.json(rows[0])
})
api.get('/support/accounts',permit('support','admin'),async(req,res)=>{
  const {search,page}=z.object({search:z.string().trim().max(100).default(''),page:z.coerce.number().int().min(1).max(1000).default(1)}).parse(req.query)
  const items=await query(`SELECT a.id,a.email,a.role,s.state,s.expires_at,e.enabled FROM accounts a LEFT JOIN subscriptions s ON s.account_id=a.id LEFT JOIN entitlements e ON e.account_id=a.id WHERE $1='' OR a.email ILIKE '%'||$1||'%' ORDER BY a.email LIMIT 21 OFFSET $2`,[search,(page-1)*20])
  res.json({items:items.slice(0,20),next:items.length>20,page})
})
api.get('/editor/content/:id/assets',permit('editor','operations','admin'),async(req,res)=>{
 const id=uuid.parse(req.params.id)
 const [owned]=await query('SELECT id FROM content WHERE id=$1',[id]);if(!owned)throw failure(404,'Title unavailable.')
 res.json(await query(`SELECT a.id,j.state,j.attempts,r.duration,(r.thumbnail_key IS NOT NULL) AS has_thumbnail FROM assets a LEFT JOIN jobs j ON j.asset_id=a.id LEFT JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=$1 ORDER BY a.created_at DESC`,[id]))
})
api.get('/subscription',async(req,res)=>{
  const [subscription]=await query('SELECT s.state,s.expires_at,e.enabled FROM subscriptions s JOIN entitlements e USING(account_id) WHERE s.account_id=$1',[req.user.id])
  if(!subscription) throw failure(404,'Subscription unavailable.')
  res.json(subscription)
})
api.post('/subscription/cancel',async(req,res)=>{
  await transaction(async client=>{
    const {rows:[row]}=await client.query("UPDATE subscriptions SET state='canceled' WHERE account_id=$1 AND state='active' AND expires_at>now() RETURNING account_id",[req.user.id])
    if(!row) throw failure(409,'There is no active subscription to cancel.')
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,'cancel_subscription',req.user.id])
  })
  const updated=await query('SELECT state,expires_at FROM subscriptions WHERE account_id=$1',[req.user.id]).then(rows=>rows[0])
  if(process.env.MAILTRAP_TOKEN) void deliverEmail({to:req.user.email,subject:'Subscription cancellation confirmed',text:'Your subscription stays active until '+updated.expires_at+'.'}).catch(error=>console.error(JSON.stringify({event:'sandbox_email_failed',type:error.name})))
  res.json(updated)
})
api.post('/subscription/checkout',async(req,res)=>{
  const key=req.get('Idempotency-Key');if(!key||key.length>100)throw failure(400,'Idempotency-Key header is required.')
  const url=await startCheckout(req.user.id,req.user.email,key)
  res.json({url})
})
api.post('/subscription/dev-checkout',async(req,res)=>{
  if(process.env.NODE_ENV==='production') throw failure(404,'Endpoint unavailable.')
  const id=req.get('Idempotency-Key')
  if(!id||id.length>100) throw failure(400,'Idempotency-Key header is required.')
  const event={id:'dev_'+id,type:'checkout.session.completed',data:{object:{client_reference_id:req.user.id}}}
  await applyPaymentEvent(event)
  res.json(await query('SELECT state,expires_at FROM subscriptions WHERE account_id=$1',[req.user.id]).then(rows=>rows[0]))
})
api.post('/webhooks/dev-entitlement',async(req,res)=>{
  if(process.env.NODE_ENV==='production'||!process.env.PAYMENT_WEBHOOK_SECRET) throw failure(404,'Endpoint unavailable.')
  const accountId=uuid.parse(req.body.accountId)
  const event={id:req.get('Idempotency-Key'),type:req.body.enabled?'checkout.session.completed':'subscription.deleted',data:{object:{client_reference_id:accountId}}}
  if(!event.id) throw failure(400,'Idempotency-Key header is required.')
  const body=JSON.stringify(event)
  const signature=createHmac('sha256',process.env.PAYMENT_WEBHOOK_SECRET).update(body).digest('hex')
  if(!validPaymentSignature(Buffer.from(body),signature)) throw failure(400,'Webhook signature is invalid.')
  await applyPaymentEvent(event)
  res.json({received:true})
})
api.put('/support/accounts/:id',permit('support','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  const {enabled}=z.object({enabled:z.boolean()}).parse(req.body)
  await transaction(async client=>{
    const result=await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[id])
    if (!result.rowCount) throw failure(404,'Account unavailable.')
    await client.query("INSERT INTO subscriptions VALUES($1,now()+interval '30 days',$2) ON CONFLICT(account_id) DO UPDATE SET state=excluded.state,expires_at=excluded.expires_at",[id,enabled?'active':'expired'])
    await client.query('INSERT INTO entitlements VALUES($1,$2) ON CONFLICT(account_id) DO UPDATE SET enabled=excluded.enabled',[id,enabled])
    if (!enabled) await client.query('DELETE FROM playback_sessions WHERE account_id=$1',[id])
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,enabled?'extend_entitlement':'expire_entitlement',id])
  })
  res.sendStatus(204)
})
api.patch('/admin/accounts/:id',permit('admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  const {role}=z.object({role:z.enum(['viewer','editor','operations','support','admin'])}).parse(req.body)
  if (id===req.user.id) throw failure(409,'You cannot change your own role.')
  await transaction(async client=>{
    const result=await client.query('UPDATE accounts SET role=$1 WHERE id=$2',[role,id])
    if (!result.rowCount) throw failure(404,'Account unavailable.')
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,'change_role',id])
  })
  res.sendStatus(204)
})
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:12*1024*1024,files:1,fields:0,parts:1}})
api.post('/editor/content/:id/upload',permit('editor','admin'),upload.single('media'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  if (!req.file || !['video/mp4','video/quicktime','video/webm'].includes(req.file.mimetype)) throw failure(400,'Choose an MP4, MOV, or WebM video.')
  const bytes=req.file.buffer
  const valid=bytes.subarray(4,8).toString()==='ftyp' || bytes.subarray(0,4).toString('hex')==='1a45dfa3'
  if (!valid) throw failure(400,'The file does not contain a supported video container.')
  const checksum=digest(bytes)
  const key=randomUUID()+'.source'
  await storage.put(key,bytes)
  let used=false
  try {
    const job=await transaction(async client=>{
      const {rowCount}=await client.query('SELECT id FROM content WHERE id=$1',[id])
      if (!rowCount) throw failure(404,'Title unavailable.')
      const {rows:[inserted]}=await client.query('INSERT INTO assets(content_id,source_key,checksum) VALUES($1,$2,$3) ON CONFLICT(content_id,checksum) DO NOTHING RETURNING id',[id,key,checksum])
      const asset=inserted || (await client.query('SELECT id FROM assets WHERE content_id=$1 AND checksum=$2',[id,checksum])).rows[0]
      await client.query('INSERT INTO jobs(asset_id) VALUES($1) ON CONFLICT DO NOTHING',[asset.id])
      const {rows:[row]}=await client.query('SELECT id,state FROM jobs WHERE asset_id=$1',[asset.id])
      return {...row,inserted:!!inserted}
    })
    used=job.inserted
    res.status(202).json({id:job.id,state:job.state})
  } finally {
    if (!used) await storage.remove(key).catch(()=>{})
  }
})
api.get('/jobs',permit('operations','admin'),async(_req,res)=>{
  res.json(await query('SELECT j.id,j.state,j.attempts,j.error,c.title FROM jobs j JOIN assets a ON a.id=j.asset_id JOIN content c ON c.id=a.content_id ORDER BY j.available_at DESC LIMIT 100'))
})
api.post('/jobs/:id/retry',permit('operations','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  await transaction(async client=>{
    const result=await client.query("UPDATE jobs SET state='queued',attempts=0,error=NULL,claim=NULL,lease_until=NULL,available_at=now() WHERE id=$1 AND state='failed'",[id])
    if (!result.rowCount) throw failure(409,'Only failed jobs can be retried.')
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,'retry_job',id])
  })
  res.sendStatus(204)
})
api.get('/recommendations',async(req,res)=>{
  const catalog=await query("SELECT c.*, EXISTS(SELECT 1 FROM assets a JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=c.id) AS playable FROM content c WHERE published ORDER BY created_at DESC,id LIMIT 100")
  const history=await query('SELECT c.id,c.category,p.seconds FROM progress p JOIN content c ON c.id=p.content_id WHERE p.account_id=$1 ORDER BY p.updated_at DESC LIMIT 100',[req.user.id])
  const fallback={items:catalog.slice(0,12),watch_seconds:history.reduce((sum,item)=>sum+item.seconds,0)}
  if (!process.env.ANALYTICS_URL) return res.json(fallback)
  try {
    const result=await fetch(process.env.ANALYTICS_URL+'/recommend',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({catalog,history}),signal:AbortSignal.timeout(1500)})
    if (!result.ok) return res.json(fallback)
    const {ids,watch_seconds}=z.object({ids:z.array(uuid).max(12),watch_seconds:z.number()}).parse(await result.json())
    const items=new Map(catalog.map(item=>[item.id,item]))
    res.json({items:ids.map(id=>items.get(id)).filter(Boolean),watch_seconds})
  } catch {
    res.json(fallback)
  }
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
