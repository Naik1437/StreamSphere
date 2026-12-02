import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'streamsphere-media-'))
process.env.MEDIA_ROOT = root
const { storage, s3Storage, vercelBlobStorage } = await import('../src/storage.js')

test('private local storage serves the worker rendition key and requested byte range', async () => {
  const asset = randomUUID()
  const claim = randomUUID()
  const key = asset + '-' + claim + '.mp4'
  const bytes = Buffer.from('0123456789')
  await writeFile(join(root, key), bytes)
  const result = await storage.get(key, 'bytes=2-5')
  const chunks = []
  for await (const chunk of result.stream) chunks.push(chunk)
  assert.equal(result.partial, true)
  assert.equal(result.size, 10)
  assert.equal(result.start, 2)
  assert.equal(result.end, 5)
  assert.equal(Buffer.concat(chunks).toString(), '2345')
})

test('private local storage rejects malformed and out-of-bounds range requests', async () => {
  const key = randomUUID() + '.mp4'
  await writeFile(join(root, key), Buffer.from('abc'))
  await assert.rejects(storage.get(key, 'items=0-1'), error => error.status === 416)
  await assert.rejects(storage.get(key, 'bytes=9-10'), error => error.status === 416)
  await assert.rejects(storage.get('../secret.mp4'), /Invalid media key/)
})

test('local storage outage is diagnosed and the same private object recovers after restore', async () => {
  const key=randomUUID()+'.mp4',bytes=Buffer.from('recovered-media')
  await storage.put(key,bytes)
  await storage.remove(key)
  await assert.rejects(storage.get(key),error=>error.code==='ENOENT')
  await storage.put(key,bytes)
  const recovered=await storage.get(key,'bytes=0-8')
  const chunks=[];for await(const chunk of recovered.stream)chunks.push(chunk)
  assert.equal(Buffer.concat(chunks).toString(),'recovered')
})

test('S3 adapter signs payloads, retries transient responses and streams requested ranges', async t => {
  let putAttempts=0
  const server=createServer(async(req,res)=>{
    const auth=/Credential=test-access\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([a-f0-9]+)/.exec(req.headers.authorization)
    assert.ok(auth,'request must carry a SigV4 credential and signature')
    const names=auth[3].split(';')
    const canonicalHeaders=names.map(name=>name+':'+req.headers[name].trim()+'\n').join('')
    const payloadHash=req.headers['x-amz-content-sha256']
    const canonical=[req.method,req.url,'',canonicalHeaders,auth[3],payloadHash].join('\n')
    const time=req.headers['x-amz-date']
    const stringToSign=['AWS4-HMAC-SHA256',time,`${auth[1]}/${auth[2]}/s3/aws4_request`,createHash('sha256').update(canonical).digest('hex')].join('\n')
    const hmac=(key,value)=>createHmac('sha256',key).update(value).digest()
    const signingKey=hmac(hmac(hmac(hmac('AWS4test-secret',auth[1]),auth[2]),'s3'),'aws4_request')
    assert.equal(auth[4],createHmac('sha256',signingKey).update(stringToSign).digest('hex'),'signature must match the canonical request')
    if(req.method==='PUT'){
      const chunks=[];for await(const chunk of req) chunks.push(chunk)
      assert.equal(req.headers['x-amz-content-sha256'],createHash('sha256').update(Buffer.concat(chunks)).digest('hex'))
      putAttempts++
      res.writeHead(putAttempts===1?503:200).end()
    } else if(req.method==='GET'){
      assert.equal(req.headers.range,'bytes=0-3')
      res.writeHead(206,{'Content-Length':'4','Content-Range':'bytes 0-3/8'}).end('data')
    } else res.writeHead(204).end()
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const address=server.address()
  const store=s3Storage({endpoint:`http://127.0.0.1:${address.port}`,bucket:'private',accessKey:'test-access',secretKey:'test-secret',region:'auto'})
  const key='12345678-1234-1234-1234-123456789abc-abcdefab-cdef-cdef-cdef-abcdefabcdef.mp4'
  await store.put(key,Buffer.from('fixture'))
  assert.equal(putAttempts,2)
  const object=await store.get(key,'bytes=0-3')
  let content='';for await(const chunk of object.stream) content+=chunk.toString()
  assert.equal(content,'data')
  assert.equal(object.size,8)
  assert.equal(object.partial,true)
  await store.remove(key)
})

test('S3 adapter surfaces a terminal private-object outage after bounded retries',async t=>{
  let attempts=0
  const server=createServer((_req,res)=>{attempts++;res.writeHead(503).end()})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close())
  const address=server.address(),store=s3Storage({endpoint:`http://127.0.0.1:${address.port}`,bucket:'private',accessKey:'test-access',secretKey:'test-secret',region:'auto'})
  await assert.rejects(store.get(randomUUID()+'.mp4'),error=>error.status===503)
  assert.equal(attempts,3)
})

test('Vercel private Blob adapter enforces private access and forwards byte ranges',async()=>{
  const calls=[];let putAttempts=0
  const store=vercelBlobStorage({
    putBlob:async(path,body,options)=>{calls.push(['put',path,Buffer.from(body).toString(),options]);if(++putAttempts===1)throw Object.assign(new Error('temporary outage'),{status:503});return {pathname:path}},
    getBlob:async(path,options)=>{calls.push(['get',path,options]);return {statusCode:206,stream:new ReadableStream({start(controller){controller.enqueue(Buffer.from('2345'));controller.close()}}),headers:new Headers({'content-range':'bytes 2-5/10','content-length':'4'}),blob:{size:10}}},
    deleteBlob:async path=>calls.push(['delete',path])
  })
  const key=randomUUID()+'.mp4'
  assert.equal(await store.put(key,Buffer.from('fixture')),key)
  const range=await store.get(key,'bytes=2-5');let body='';for await(const chunk of range.stream)body+=chunk.toString()
  assert.equal(body,'2345');assert.deepEqual([range.size,range.start,range.end,range.partial],[10,2,5,true])
  await store.remove(key)
  assert.equal(putAttempts,2);assert.equal(calls[0][3].access,'private');assert.equal(calls[2][2].access,'private');assert.equal(calls[2][2].headers.range,'bytes=2-5')
  assert.equal(calls[3][1],'streamsphere/'+key)
  await assert.rejects(store.get('../public.jpg','bytes=0-1'),/Invalid media key/)
})

process.on('exit', () => { void rm(root, { recursive: true, force: true }) })
