import express from 'express'
import { z } from 'zod'
import { db, transaction } from '../db.js'
import { failure } from '../security.js'
import { storage } from '../storage.js'

const routes=express.Router()
const uuid=z.uuid()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
const active=`JOIN subscriptions s ON s.account_id=d.account_id AND s.state='active' AND s.expires_at>now()
  JOIN entitlements e ON e.account_id=d.account_id AND e.enabled`
routes.post('/playback/:content',async(req,res)=>{
  const content=uuid.parse(req.params.content),user=req.user
  const session=await transaction(async client=>{
    await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[user.id])
    const {rowCount}=await client.query(`SELECT d.id FROM devices d ${active} WHERE d.id=$1 AND d.account_id=$2 AND d.revoked_at IS NULL`,[user.device_id,user.id])
    if(!rowCount)throw failure(403,'An active subscription is required.')
    const {rows:[asset]}=await client.query('SELECT a.id,r.duration FROM content c JOIN assets a ON a.content_id=c.id JOIN renditions r ON r.asset_id=a.id WHERE c.id=$1 AND c.published ORDER BY a.id LIMIT 1',[content])
    if(!asset)throw failure(404,'Playable media is unavailable.')
    const {rows:[policy]}=await client.query(`SELECT count(DISTINCT p.device_id)::int AS devices FROM playback_sessions p JOIN devices d ON d.id=p.device_id WHERE p.account_id=$1 AND p.device_id<>$2 AND p.expires_at>now() AND d.revoked_at IS NULL`,[user.id,user.device_id])
    if(policy.devices>=2)throw failure(409,'The concurrent device limit has been reached.')
    await client.query('DELETE FROM playback_sessions WHERE account_id=$1 AND (device_id=$2 OR expires_at<=now())',[user.id,user.device_id])
    const {rows:[entry]}=await client.query("INSERT INTO playback_sessions(account_id,device_id,content_id,asset_id,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes') RETURNING id",[user.id,user.device_id,content,asset.id])
    const {rows:[saved]}=await client.query('SELECT seconds FROM progress WHERE account_id=$1 AND content_id=$2',[user.id,content])
    return {id:entry.id,url:'/api/v1/media/'+entry.id,seconds:saved?.seconds??0,duration:asset.duration}
  })
  res.status(201).json(session)
})
const currentSession=`FROM playback_sessions p JOIN devices d ON d.id=p.device_id ${active} JOIN content c ON c.id=p.content_id AND c.published JOIN renditions r ON r.asset_id=p.asset_id WHERE p.id=$1 AND p.account_id=$2 AND p.device_id=$3 AND d.revoked_at IS NULL AND p.expires_at>now()`
const scope=req=>[uuid.parse(req.params.id),req.user.id,req.user.device_id]
routes.get('/media/:id',async(req,res,next)=>{
  const [entry]=await query('SELECT r.media_key '+currentSession,scope(req))
  if(!entry)throw failure(403,'Playback authorization expired or was withdrawn.')
  try{const object=await storage.get(entry.media_key,req.get('range'));res.set({'Accept-Ranges':'bytes','Content-Type':'video/mp4','Content-Length':String(object.end-object.start+1),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});if(object.partial)res.status(206).set('Content-Range','bytes '+object.start+'-'+object.end+'/'+object.size);object.stream.on('error',error=>res.destroy(error));object.stream.pipe(res)}catch(error){if(error.status===416)return res.status(416).set('Content-Range','bytes */'+(error.size||'*')).end();next(failure(503,'Media temporarily unavailable.'))}
})
routes.put('/playback/:id/progress',async(req,res)=>{
  const seconds=z.object({seconds:z.number().min(0).max(86400)}).parse(req.body).seconds
  const rows=await query(`INSERT INTO progress(account_id,content_id,seconds) SELECT p.account_id,p.content_id,least($4,r.duration) ${currentSession} ON CONFLICT(account_id,content_id) DO UPDATE SET seconds=excluded.seconds,updated_at=now() RETURNING seconds`,[...scope(req),seconds])
  if(!rows.length)throw failure(403,'Playback authorization expired or was withdrawn.')
  res.json(rows[0])
})
routes.get('/thumbnails/:content',async(req,res,next)=>{
  const content=uuid.parse(req.params.content)
  const staff=['editor','operations','admin'].includes(req.user.role)
  const [asset]=await query('SELECT r.thumbnail_key FROM content c JOIN assets a ON a.content_id=c.id JOIN renditions r ON r.asset_id=a.id WHERE c.id=$1 AND (c.published OR $2) AND r.thumbnail_key IS NOT NULL ORDER BY a.id LIMIT 1',[content,staff])
  if(!asset)throw failure(404,'Thumbnail unavailable.')
  const entitled=staff||(await query(`SELECT 1 FROM devices d ${active} WHERE d.id=$1 AND d.account_id=$2 AND d.revoked_at IS NULL LIMIT 1`,[req.user.device_id,req.user.id])).length>0
  if(!entitled)throw failure(403,'An active subscription is required.')
  try{const object=await storage.get(asset.thumbnail_key);res.set({'Content-Type':'image/jpeg','Content-Length':String(object.size),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});object.stream.pipe(res)}catch{next(failure(503,'Thumbnail temporarily unavailable.'))}
})
export default routes
