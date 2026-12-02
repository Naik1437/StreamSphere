import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchSupportAccounts } from '../src/repositories/support-accounts.js'

test('support account repository applies search and bounded pagination',async()=>{
  let call
  const rows=Array.from({length:21},(_,i)=>({id:String(i),email:`viewer${i}@streamsphere.test`}))
  const db={query:async(sql,params)=>{call={sql,params};return {rows}}}
  const page=await searchSupportAccounts(db,{search:'viewer',page:3})
  assert.deepEqual(call.params,['viewer',40])
  assert.match(call.sql,/ILIKE/)
  assert.equal(page.items.length,20)
  assert.equal(page.next,true)
  assert.equal(page.page,3)
})
