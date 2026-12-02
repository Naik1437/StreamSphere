import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
const env = Object.fromEntries((await readFile('.env','utf8')).split(/\r?\n/).filter(Boolean).map(line=>line.split('=')))
const origin=process.env.SMOKE_ORIGIN || 'http://127.0.0.1:41414'
async function call(path,{method='GET',cookie,body,status=200,headers={}}={}){
  const response=await fetch(origin+'/api/v1'+path,{method,signal:AbortSignal.timeout(10000),headers:{...headers,...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},body:body && JSON.stringify(body)})
  assert.equal(response.status,status,method+' '+path+' '+await response.clone().text().then(s=>s.slice(0,300)))
  return response
}
async function login(role){
  const result=await call('/login',{method:'POST',body:{email:role+'@streamsphere.test',password:env.DEMO_PASSWORD}})
  return result.headers.get('set-cookie').split(';')[0]
}
const viewer=await login('viewer')
const support=await login('support')
const admin=await login('admin')
const editor=await login('editor')
const operations=await login('operations')
const authProbe=await login('support')
const refreshed=await call('/refresh',{method:'POST',cookie:authProbe})
const refreshedCookie=refreshed.headers.get('set-cookie').split(';')[0]
await call('/me',{cookie:authProbe,status:401})
await call('/me',{cookie:refreshedCookie})
await call('/logout',{method:'POST',cookie:refreshedCookie,status:204})
await call('/me',{cookie:refreshedCookie,status:401})
console.log('PASS refresh rotates sessions and logout invalidates the session')
await call('/support/accounts',{cookie:viewer,status:403})
console.log('PASS viewer cannot access support records')
const accounts=await (await call('/support/accounts',{cookie:support})).json()
const owner=accounts.items.find(item=>item.email==='viewer@streamsphere.test')
assert.ok(owner?.enabled,'Seed viewer entitlement must be enabled')
const editorAccount=accounts.items.find(item=>item.email==='editor@streamsphere.test')
const adminAccount=accounts.items.find(item=>item.email==='admin@streamsphere.test')
await call('/admin/accounts/'+editorAccount.id,{method:'PATCH',cookie:support,body:{role:'editor'},status:403})
await call('/admin/accounts/'+editorAccount.id,{method:'PATCH',cookie:admin,body:{role:'editor'},status:204})
await call('/admin/accounts/'+adminAccount.id,{method:'PATCH',cookie:admin,body:{role:'viewer'},status:409})
console.log('PASS administrator role protection and self-demotion denial')
// The viewer is a synthetic fixture; revoking and restoring it clears only test playback sessions,
// making this concurrency check safe to rerun after an interrupted exercise.
await call('/support/accounts/'+owner.id,{method:'PUT',cookie:support,body:{enabled:false},status:204})
await call('/support/accounts/'+owner.id,{method:'PUT',cookie:support,body:{enabled:true},status:204})
const catalog=await (await call('/catalog',{cookie:viewer})).json()
const title=catalog.items.find(item=>item.playable)
assert.ok(title,'Worker must have produced playable media')
const thumbnail=await call('/thumbnails/'+title.id,{cookie:viewer})
assert.match(thumbnail.headers.get('content-type')||'',/image\/jpeg/)
assert.ok(Number(thumbnail.headers.get('content-length'))>0)
const playback=await (await call('/playback/'+title.id,{method:'POST',cookie:viewer,status:201})).json()
const url='/media/'+playback.id
const media=await call(url,{cookie:viewer,status:206,headers:{Range:'bytes=0-31'}})
assert.equal((await media.arrayBuffer()).byteLength,32)
await call(url,{cookie:admin,status:403})
console.log('PASS protected byte-range playback and device binding')
await call('/playback/'+playback.id+'/progress',{method:'PUT',cookie:viewer,body:{seconds:3}})
const resumed=await (await call('/playback/'+title.id,{method:'POST',cookie:viewer,status:201})).json()
assert.equal(resumed.seconds,3)
console.log('PASS persistent resume')
const second=await login('viewer')
const third=await login('viewer')
const contenders=await Promise.all([second,third].map(cookie=>fetch(origin+'/api/v1/playback/'+title.id,{method:'POST',headers:{Cookie:cookie}})))
assert.deepEqual(contenders.map(result=>result.status).sort(),[201,409])
console.log('PASS parallel third-device attempt rejected')
try {
  await call('/support/accounts/'+owner.id,{method:'PUT',cookie:support,body:{enabled:false},status:204})
  await call('/media/'+resumed.id,{cookie:viewer,status:403})
  await call('/thumbnails/'+title.id,{cookie:viewer,status:403})
  console.log('PASS old media and thumbnail denied after entitlement expiration')
} finally {
  await call('/support/accounts/'+owner.id,{method:'PUT',cookie:support,body:{enabled:true},status:204})
}
const original='/media/'+resumed.id
await call(original,{cookie:viewer,status:403})
const cancelPlayback=await (await call('/playback/'+title.id,{method:'POST',cookie:viewer,status:201})).json()
await call('/subscription/cancel',{method:'POST',cookie:viewer})
await call('/media/'+cancelPlayback.id,{cookie:viewer,status:403})
const idem='smoke-renewal-'+Date.now()
const renewed=await (await call('/subscription/dev-checkout',{method:'POST',cookie:viewer,headers:{'Idempotency-Key':idem}})).json()
const renewedAgain=await (await call('/subscription/dev-checkout',{method:'POST',cookie:viewer,headers:{'Idempotency-Key':idem}})).json()
assert.equal(renewed.expires_at,renewedAgain.expires_at,'a repeated payment key must not extend twice')
await call('/media/'+cancelPlayback.id,{cookie:viewer,status:403})
const recovered=await (await call('/playback/'+title.id,{method:'POST',cookie:viewer,status:201})).json()
await call('/media/'+recovered.id,{cookie:viewer,status:206,headers:{Range:'bytes=0-7'}})
console.log('PASS cancellation revokes old sessions; idempotent renewal restores new playback only')
const playlist=await (await call('/playlists',{method:'POST',cookie:viewer,body:{name:'Smoke '+Date.now()},status:201})).json()
await call('/playlists/'+playlist.id+'/items/'+title.id,{method:'PUT',cookie:viewer,status:204})
await call('/playlists/'+playlist.id,{method:'PATCH',cookie:admin,body:{name:'Cross-account'},status:404})
await call('/playlists/'+playlist.id,{method:'DELETE',cookie:admin,status:404})
await call('/playlists/'+playlist.id+'/items/'+title.id,{method:'DELETE',cookie:viewer,status:204})
await call('/playlists/'+playlist.id,{method:'DELETE',cookie:viewer,status:204})
console.log('PASS playlist ownership and CRUD')
const adminDevice=(await (await call('/devices',{cookie:admin})).json()).find(device=>device.current)
await call('/devices/'+adminDevice.id,{method:'DELETE',cookie:viewer,status:404})
const activeCookieIndex=contenders.findIndex(result=>result.status===201)
const activeCookie=activeCookieIndex===0?second:third
const activePlayback=await (await contenders[activeCookieIndex].clone().json())
const currentDevice=(await (await call('/devices',{cookie:activeCookie})).json()).find(device=>device.current)
await call('/devices/'+currentDevice.id,{method:'DELETE',cookie:viewer,status:204})
await call('/me',{cookie:activeCookie,status:401})
await call(activePlayback.url,{cookie:activeCookie,status:401})
console.log('PASS cross-account device isolation and revoked-session invalidation')
const hidden=await (await call('/editor/content',{method:'POST',cookie:editor,status:201,body:{
  title:'Processing check '+Date.now(),category:'Test',description:'Synthetic isolated processing regression.'
}})).json()
await call('/catalog/'+hidden.id,{cookie:viewer,status:404})
async function upload(bytes,cookie=editor){
  const fields=new FormData()
  fields.set('media',new Blob([bytes],{type:'video/mp4'}),'sample.mp4')
  return fetch(origin+'/api/v1/editor/content/'+hidden.id+'/upload',{method:'POST',headers:{Cookie:cookie},body:fields})
}
assert.equal((await upload('bad file')).status,400)
assert.equal((await upload('bad file',viewer)).status,403)
const corrupt=Buffer.from('0000000c6674797069736f6d','hex')
const copies=await Promise.all([upload(corrupt),upload(corrupt)])
assert.deepEqual(copies.map(response=>response.status),[202,202])
const ids=await Promise.all(copies.map(response=>response.json()))
assert.equal(ids[0].id,ids[1].id)
const deadline=Date.now()+35000
let job
while(Date.now()<deadline){
  job=(await (await call('/jobs',{cookie:operations})).json()).find(item=>item.id===ids[0].id)
  if(job?.state==='failed') break
  await new Promise(resolve=>setTimeout(resolve,1000))
}
assert.equal(job?.state,'failed')
assert.equal(job?.attempts,3)
console.log('PASS draft permissions, failed upload, duplicate job, and bounded processing retries')
