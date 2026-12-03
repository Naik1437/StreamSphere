import express from 'express'
import { z } from 'zod'
import { db } from '../db.js'

const routes=express.Router(),uuid=z.uuid()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
routes.get('/recommendations',async(req,res)=>{
  const catalog=await query("SELECT c.*,EXISTS(SELECT 1 FROM assets a JOIN renditions r ON r.asset_id=a.id WHERE a.content_id=c.id) AS playable FROM content c WHERE published ORDER BY created_at DESC,id LIMIT 100",[])
  const history=await query('SELECT c.id,c.category,p.seconds FROM progress p JOIN content c ON c.id=p.content_id WHERE p.account_id=$1 ORDER BY p.updated_at DESC LIMIT 100',[req.user.id])
  const fallback={items:catalog.slice(0,12),watch_seconds:history.reduce((sum,item)=>sum+item.seconds,0)}
  if(!process.env.ANALYTICS_URL)return res.json(fallback)
  try{
    const token=process.env.ANALYTICS_TOKEN
    const response=await fetch(process.env.ANALYTICS_URL+'/recommend',{method:'POST',headers:{'Content-Type':'application/json',...(token ? {Authorization:'Bearer '+token} : {})},body:JSON.stringify({catalog,history}),signal:AbortSignal.timeout(token ? 5000 : 1500)})
    if(!response.ok)return res.json(fallback)
    const {ids,watch_seconds}=z.object({ids:z.array(uuid).max(12),watch_seconds:z.number()}).parse(await response.json())
    const indexed=new Map(catalog.map(item=>[item.id,item]))
    res.json({items:ids.map(id=>indexed.get(id)).filter(Boolean),watch_seconds})
  }catch{res.json(fallback)}
})
export default routes
