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
await call('/support/accounts',{cookie:viewer,status:403})
console.log('PASS viewer cannot access support records')
const accounts=await (await call('/support/accounts',{cookie:support})).json()
const owner=accounts.find(item=>item.email==='viewer@streamsphere.test')
assert.ok(owner?.enabled,'Seed viewer entitlement must be enabled')
const catalog=await (await call('/catalog',{cookie:viewer})).json()
const title=catalog.items.find(item=>item.playable)
assert.ok(title,'Worker must have produced playable media')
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
  console.log('PASS old media URL denied after entitlement expiration')
} finally {
  await call('/support/accounts/'+owner.id,{method:'PUT',cookie:support,body:{enabled:true},status:204})
}
const original='/media/'+resumed.id
await call(original,{cookie:viewer,status:403})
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
