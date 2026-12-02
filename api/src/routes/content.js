import express from 'express'
import multer from 'multer'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { db, transaction } from '../db.js'
import { cache } from '../cache.js'
import { permit, failure, digest } from '../security.js'
import { storage } from '../storage.js'
import { dispatchMediaJob } from '../media-queue.js'

const routes=express.Router(),uuid=z.uuid()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
const contentInput=z.object({title:z.string().trim().min(1).max(120),description:z.string().trim().min(1).max(2000),category:z.string().trim().min(1).max(50)})
const studioQuery=`SELECT c.*,m.state AS media_state,m.attempts AS media_attempts,m.error AS media_error,m.duration,coalesce(m.has_thumbnail,false) AS has_thumbnail
  FROM content c LEFT JOIN LATERAL (SELECT j.state,j.attempts,j.error,r.duration,(r.thumbnail_key IS NOT NULL) AS has_thumbnail FROM assets a JOIN jobs j ON j.asset_id=a.id
  LEFT JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=c.id ORDER BY (j.state='ready') DESC,j.available_at DESC LIMIT 1) m ON true
  ORDER BY c.published DESC,c.created_at DESC LIMIT 200`
routes.get('/editor/content',permit('editor','operations','admin'),async(_req,res)=>res.json(await query(studioQuery,[])))
routes.post('/editor/content',permit('editor','admin'),async(req,res)=>{
  const item=contentInput.parse(req.body)
  const [created]=await query('INSERT INTO content(slug,title,description,category) VALUES($1,$2,$3,$4) RETURNING *',[randomUUID(),item.title,item.description,item.category])
  res.status(201).json(created)
})
routes.patch('/editor/content/:id',permit('editor','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id),changes=z.object({title:z.string().trim().min(1).max(120),description:z.string().trim().min(1).max(2000),category:z.string().trim().min(1).max(50),published:z.boolean()}).partial().refine(value=>Object.keys(value).length>0).parse(req.body)
  const row=await transaction(async client=>{
    const {rows:[item]}=await client.query('UPDATE content SET title=coalesce($1,title),description=coalesce($2,description),category=coalesce($3,category),published=coalesce($4,published) WHERE id=$5 RETURNING *',[changes.title,changes.description,changes.category,changes.published,id])
    if(!item)throw failure(404,'Title unavailable.')
    if(changes.published!==undefined)await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,changes.published?'publish':'unpublish',id])
    return item
  })
  if(cache?.isReady)await cache.del('catalog:categories').catch(()=>{})
  res.json(row)
})
routes.get('/editor/content/:id/assets',permit('editor','operations','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id),[owned]=await query('SELECT id FROM content WHERE id=$1',[id])
  if(!owned)throw failure(404,'Title unavailable.')
  res.json(await query('SELECT a.id,j.state,j.attempts,r.duration,(r.thumbnail_key IS NOT NULL) AS has_thumbnail FROM assets a LEFT JOIN jobs j ON j.asset_id=a.id LEFT JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=$1 ORDER BY a.id DESC',[id]))
})
routes.get('/playlists',async(req,res)=>res.json(await query(`SELECT p.id,p.name,coalesce(json_agg(json_build_object('id',c.id,'title',c.title)) FILTER(WHERE c.id IS NOT NULL),'[]') AS items FROM playlists p LEFT JOIN playlist_items i ON i.playlist_id=p.id LEFT JOIN content c ON c.id=i.content_id AND c.published WHERE p.account_id=$1 GROUP BY p.id ORDER BY p.name`,[req.user.id])))
const nameInput=z.object({name:z.string().trim().min(1).max(80)})
routes.post('/playlists',async(req,res)=>res.status(201).json((await query('INSERT INTO playlists(account_id,name) VALUES($1,$2) RETURNING id,name',[req.user.id,nameInput.parse(req.body).name]))[0]))
routes.patch('/playlists/:id',async(req,res)=>{
  const rows=await query('UPDATE playlists SET name=$1 WHERE id=$2 AND account_id=$3 RETURNING id,name',[nameInput.parse(req.body).name,uuid.parse(req.params.id),req.user.id])
  if(!rows.length)throw failure(404,'Playlist unavailable.')
  res.json(rows[0])
})
routes.delete('/playlists/:id',async(req,res)=>{
  const rows=await query('DELETE FROM playlists WHERE id=$1 AND account_id=$2 RETURNING id',[uuid.parse(req.params.id),req.user.id])
  if(!rows.length)throw failure(404,'Playlist unavailable.')
  res.sendStatus(204)
})
routes.put('/playlists/:id/items/:content',async(req,res)=>{
  const id=uuid.parse(req.params.id),content=uuid.parse(req.params.content)
  const [owned]=await query('SELECT p.id FROM playlists p JOIN content c ON c.id=$2 AND c.published WHERE p.id=$1 AND p.account_id=$3',[id,content,req.user.id])
  if(!owned)throw failure(404,'Playlist or title unavailable.')
  await query('INSERT INTO playlist_items VALUES($1,$2) ON CONFLICT DO NOTHING',[id,content]);res.sendStatus(204)
})
routes.delete('/playlists/:id/items/:content',async(req,res)=>{
  await query('DELETE FROM playlist_items i USING playlists p WHERE i.playlist_id=p.id AND p.id=$1 AND p.account_id=$2 AND i.content_id=$3',[uuid.parse(req.params.id),req.user.id,uuid.parse(req.params.content)])
  res.sendStatus(204)
})
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:12*1024*1024,files:1,fields:0,parts:1}})
routes.post('/editor/content/:id/upload',permit('editor','admin'),upload.single('media'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  if(!req.file||!['video/mp4','video/quicktime','video/webm'].includes(req.file.mimetype))throw failure(400,'Choose an MP4, MOV, or WebM video.')
  const bytes=req.file.buffer,valid=bytes.subarray(4,8).toString()==='ftyp'||bytes.subarray(0,4).toString('hex')==='1a45dfa3'
  if(!valid)throw failure(400,'The file does not contain a supported video container.')
  const checksum=digest(bytes),key=randomUUID()+'.source';await storage.put(key,bytes);let used=false
  try{
    const job=await transaction(async client=>{
      const {rowCount}=await client.query('SELECT id FROM content WHERE id=$1',[id]);if(!rowCount)throw failure(404,'Title unavailable.')
      const {rows:[inserted]}=await client.query('INSERT INTO assets(content_id,source_key,checksum) VALUES($1,$2,$3) ON CONFLICT(content_id,checksum) DO NOTHING RETURNING id',[id,key,checksum])
      const asset=inserted||(await client.query('SELECT id FROM assets WHERE content_id=$1 AND checksum=$2',[id,checksum])).rows[0]
      await client.query('INSERT INTO jobs(asset_id) VALUES($1) ON CONFLICT DO NOTHING',[asset.id])
      const {rows:[row]}=await client.query('SELECT id,state FROM jobs WHERE asset_id=$1',[asset.id]);return {...row,inserted:!!inserted}
    })
    used=job.inserted
    if (['queued','retry'].includes(job.state)) await dispatchMediaJob(job.id)
    res.status(202).json({id:job.id,state:job.state})
  }finally{if(!used)await storage.remove(key).catch(()=>{})}
})
export default routes
