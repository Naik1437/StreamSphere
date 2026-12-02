import express from 'express'
import { z } from 'zod'
import { db, transaction } from '../db.js'
import { permit, failure } from '../security.js'
import { searchSupportAccounts } from '../repositories/support-accounts.js'

const routes=express.Router()
const query=(sql,params)=>db.query(sql,params).then(result=>result.rows)
const uuid=z.uuid()

routes.get('/support/accounts',permit('support','admin'),async(req,res)=>{
  const {search,page}=z.object({search:z.string().trim().max(100).default(''),page:z.coerce.number().int().min(1).max(1000).default(1)}).parse(req.query)
  res.json(await searchSupportAccounts(db,{search,page}))
})
routes.put('/support/accounts/:id',permit('support','admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id),{enabled}=z.object({enabled:z.boolean()}).parse(req.body)
  await transaction(async client=>{
    const result=await client.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE',[id])
    if(!result.rowCount)throw failure(404,'Account unavailable.')
    await client.query("INSERT INTO subscriptions VALUES($1,now()+interval '30 days',$2) ON CONFLICT(account_id) DO UPDATE SET state=excluded.state,expires_at=excluded.expires_at",[id,enabled?'active':'expired'])
    await client.query('INSERT INTO entitlements VALUES($1,$2) ON CONFLICT(account_id) DO UPDATE SET enabled=excluded.enabled',[id,enabled])
    if(!enabled)await client.query('DELETE FROM playback_sessions WHERE account_id=$1',[id])
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,enabled?'extend_entitlement':'expire_entitlement',id])
  })
  res.sendStatus(204)
})
routes.patch('/admin/accounts/:id',permit('admin'),async(req,res)=>{
  const id=uuid.parse(req.params.id),{role}=z.object({role:z.enum(['viewer','editor','operations','support','admin'])}).parse(req.body)
  if(id===req.user.id)throw failure(409,'You cannot change your own role.')
  await transaction(async client=>{
    const result=await client.query('UPDATE accounts SET role=$1 WHERE id=$2',[role,id])
    if(!result.rowCount)throw failure(404,'Account unavailable.')
    await client.query('INSERT INTO audit_events(actor_id,action,target_id) VALUES($1,$2,$3)',[req.user.id,'change_role',id])
  })
  res.sendStatus(204)
})
export default routes
