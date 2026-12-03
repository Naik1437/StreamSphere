import express from 'express'
import { z } from 'zod'
import { db, transaction } from '../db.js'
import { permit, failure } from '../security.js'
import { dispatchMediaJob } from '../media-queue.js'

const routes=express.Router(),uuid=z.uuid()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
const jobStates=z.enum(['queued','running','retry','failed','ready'])
const jobColumns=`j.id,j.state,j.attempts,j.error,j.available_at,j.lease_until,c.id AS content_id,c.title,c.published,
  r.duration,r.metadata,(r.thumbnail_key IS NOT NULL) AS has_thumbnail FROM jobs j JOIN assets a ON a.id=j.asset_id
  JOIN content c ON c.id=a.content_id LEFT JOIN renditions r ON r.asset_id=a.id`
routes.get('/jobs',permit('operations','admin'),async(req,res)=>{
  const state=req.query.state?jobStates.parse(req.query.state):null
  res.json(await query(`SELECT ${jobColumns} WHERE ($1::text IS NULL OR j.state=$1) ORDER BY j.available_at DESC LIMIT 100`,[state]))
})
routes.get('/jobs/:id',permit('operations','admin'),async(req,res)=>{
  const [job]=await query(`SELECT ${jobColumns} WHERE j.id=$1`,[uuid.parse(req.params.id)])
  if(!job)throw failure(404,'Job unavailable.')
  res.json(job)
})
routes.post('/jobs/:id/retry',permit('operations','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id)
  await transaction(async client=>{
    const result=await client.query("UPDATE jobs SET state='queued',attempts=0,error=NULL,claim=NULL,lease_until=NULL,available_at=now() WHERE id=$1 AND state='failed'",[id])
    if(!result.rowCount)throw failure(409,'Only failed jobs can be retried.')
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,'retry_job',id])
    await dispatchMediaJob(id)
  })
  res.sendStatus(204)
})
export default routes
