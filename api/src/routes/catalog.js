import express from 'express'
import { z } from 'zod'
import { db } from '../db.js'
import { categories as cachedCategories } from '../cache.js'
import { failure } from '../security.js'

const routes=express.Router(),uuid=z.uuid()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
routes.get('/catalog',async(req,res)=>{
  const {search,category,page}=z.object({search:z.string().max(100).default(''),category:z.string().max(50).default(''),page:z.coerce.number().int().min(1).max(1000).default(1)}).parse(req.query)
  const items=await query(`SELECT c.*,p.seconds,EXISTS(SELECT 1 FROM assets a JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=c.id) AS playable FROM content c LEFT JOIN progress p ON p.content_id=c.id AND p.account_id=$1 WHERE c.published AND ($2='' OR strpos(lower(c.title),lower($2))>0) AND ($3='' OR c.category=$3) ORDER BY c.created_at DESC,c.id LIMIT 13 OFFSET $4`,[req.user.id,search,category,(page-1)*12])
  const categories=await cachedCategories(async()=>(await query('SELECT DISTINCT category FROM content WHERE published ORDER BY category')).map(item=>item.category))
  res.json({items:items.slice(0,12),next:items.length>12,categories})
})
routes.get('/catalog/:id',async(req,res)=>{
  const [item]=await query(`SELECT c.*,EXISTS(SELECT 1 FROM assets a JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=c.id) AS playable,(SELECT p.seconds FROM progress p WHERE p.account_id=$2 AND p.content_id=c.id) AS seconds FROM content c WHERE c.id=$1 AND c.published`,[uuid.parse(req.params.id),req.user.id])
  if(!item)throw failure(404,'Title unavailable.')
  res.json(item)
})
routes.get('/history',async(req,res)=>res.json(await query('SELECT c.id,c.title,p.seconds,p.updated_at FROM progress p JOIN content c ON c.id=p.content_id WHERE p.account_id=$1 AND c.published ORDER BY p.updated_at DESC LIMIT 100',[req.user.id])))
export default routes
