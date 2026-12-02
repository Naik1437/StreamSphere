import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import pg from 'pg'

const pool=new pg.Pool({connectionString:process.env.DATABASE_URL})
const origin='http://127.0.0.1:41414/api/v1',created=[]
async function call(path,{method='GET',cookie,body,headers={}}={}){return fetch(origin+path,{method,headers:{...headers,...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body&&JSON.stringify(body)})}
async function login(role){const r=await call('/login',{method:'POST',body:{email:role+'@streamsphere.test',password:process.env.DEMO_PASSWORD}});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie').split(';')[0];const hash=createHash('sha256').update(cookie.slice('streamsphere='.length)).digest('hex');const {rows:[s]}=await pool.query('SELECT device_id FROM auth_sessions WHERE token_hash=$1',[hash]);created.push(s.device_id);return cookie}
try{
  assert.equal((await call('/me')).status,401)
  const support=await login('support'),rotated=await call('/refresh',{method:'POST',cookie:support});assert.equal(rotated.status,200)
  const fresh=rotated.headers.get('set-cookie').split(';')[0];assert.equal((await call('/me',{cookie:support})).status,401);assert.equal((await call('/me',{cookie:fresh})).status,200)
  const hash=createHash('sha256').update(fresh.slice('streamsphere='.length)).digest('hex');await pool.query("UPDATE auth_sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1",[hash]);assert.equal((await call('/me',{cookie:fresh})).status,401)
  console.log('PASS refresh rotation, old-token rejection and expired auth-token rejection')

  const viewer=await login('viewer'),catalog=await (await call('/catalog',{cookie:viewer})).json(),title=catalog.items.find(item=>item.playable);assert.ok(title)
  const createdPlayback=await call('/playback/'+title.id,{method:'POST',cookie:viewer});assert.equal(createdPlayback.status,201);const playback=await createdPlayback.json()
  const mediaPath=new URL(playback.url,'http://local').pathname.replace('/api/v1','');assert.equal((await call(mediaPath,{cookie:viewer,headers:{Range:'bytes=0-7'}})).status,206)
  await pool.query("UPDATE playback_sessions SET expires_at=now()-interval '1 second' WHERE id=$1",[playback.id]);assert.equal((await call(mediaPath,{cookie:viewer,headers:{Range:'bytes=0-7'}})).status,403)
  console.log('PASS expired playback session rejects previously valid byte-range URL')
}finally{
  for(const id of created){await pool.query('DELETE FROM playback_sessions WHERE device_id=$1',[id]);await pool.query('DELETE FROM auth_sessions WHERE device_id=$1',[id]);await pool.query('DELETE FROM devices WHERE id=$1',[id])}
  await pool.end()
}
