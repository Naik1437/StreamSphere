import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const env=Object.fromEntries((await readFile('.env','utf8')).split(/\r?\n/).filter(line=>line&&line.includes('=')).map(line=>{const at=line.indexOf('=');return[line.slice(0,at),line.slice(at+1)]}))
const origin=process.env.API_ORIGIN||'http://127.0.0.1:41414/api/v1'
async function call(path,{method='GET',cookie,body,headers={}}={}){
  return fetch(origin+path,{method,headers:{...headers,...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body),signal:AbortSignal.timeout(5000)})
}
async function login(role){
  const response=await call('/login',{method:'POST',body:{email:role+'@streamsphere.test',password:env.DEMO_PASSWORD}})
  assert.equal(response.status,200,`login ${role}`)
  return response.headers.get('set-cookie').split(';')[0]
}

if(process.argv[2]==='interruption'){
  const support=await login('support'),viewer=await login('viewer')
  const accounts=await (await call('/support/accounts',{cookie:support})).json()
  const target=accounts.find(item=>item.email==='viewer@streamsphere.test')
  assert.ok(target)
  await call('/support/accounts/'+target.id,{method:'PUT',cookie:support,body:{enabled:false}})
  await call('/support/accounts/'+target.id,{method:'PUT',cookie:support,body:{enabled:true}})
  const catalog=await (await call('/catalog',{cookie:viewer})).json()
  const title=catalog.items.find(item=>item.playable)
  assert.ok(title,'seeded playable catalog title exists')
  const session=await (await call('/playback/'+title.id,{method:'POST',cookie:viewer})).json()
  await call('/support/accounts/'+target.id,{method:'PUT',cookie:support,body:{enabled:false}})
  const denied=await call(new URL(session.url,'http://local').pathname.replace('/api/v1',''),{cookie:viewer,headers:{Range:'bytes=0-1'}})
  assert.equal(denied.status,403)
  const deniedId=denied.headers.get('x-request-id')
  await call('/support/accounts/'+target.id,{method:'PUT',cookie:support,body:{enabled:true}})
  const renewed=await (await call('/playback/'+title.id,{method:'POST',cookie:viewer})).json()
  const media=await call(new URL(renewed.url,'http://local').pathname.replace('/api/v1',''),{cookie:viewer,headers:{Range:'bytes=0-1'}})
  assert.ok(media.status===206||media.status===200)
  console.log(JSON.stringify({incident:'playback entitlement interruption',denialStatus:denied.status,denialRequestId:deniedId,recoveryStatus:media.status,recoveryRequestId:media.headers.get('x-request-id')}))
}else if(process.argv[2]==='recommendations'){
  const viewer=await login('viewer')
  const start=Date.now(),response=await call('/recommendations',{cookie:viewer}),elapsed=Date.now()-start
  assert.equal(response.status,200)
  const data=await response.json()
  assert.ok(Array.isArray(data.items))
  console.log(JSON.stringify({incident:'analytics dependency latency/unavailable',fallbackStatus:response.status,items:data.items.length,elapsedMs:elapsed,requestId:response.headers.get('x-request-id')}))
}else throw new Error('Usage: node scripts/incident-drill.mjs interruption|recommendations')
