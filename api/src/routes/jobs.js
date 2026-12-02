import express from 'express'
import { z } from 'zod'
import { db, transaction } from '../db.js'
import { permit, failure } from '../security.js'

const routes=express.Router(),uuid=z.uuid()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
routes.get('/jobs',permit('operations','admin'),async(_req,res)=>res.json(await query('SELECT j.id,j.state,j.attempts,j.error,c.title FROM jobs j JOIN assets a ON a.id=j.asset_id JOIN content c ON c.id=a.content_id ORDER BY j.available_at DESC LIMIT 100',[])))
routes.post('/jobs/:id/retry',permit('operations','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  await transaction(async client=>{
    const result=await client.query("UPDATE jobs SET state='queued',attempts=0,error=NULL,claim=NULL,lease_until=NULL,available_at=now() WHERE id=$1 AND state='failed'",[id])
    if(!result.rowCount)throw failure(409,'Only failed jobs can be retried.')
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,'retry_job',id])
  })
  res.sendStatus(204)
})
export default routes
