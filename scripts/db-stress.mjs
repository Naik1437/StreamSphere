import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import pg from 'pg'

const { Client } = pg
const schema = 'ss_stress_' + randomUUID().replaceAll('-', '')
const connect = async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 })
  await client.connect()
  await client.query(`SET search_path TO "${schema}"`)
  return client
}
const admin = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 })
await admin.connect()
try {
  await admin.query(`CREATE SCHEMA "${schema}"`)
  const ddl = await connect()
  for (const file of ['001_initial.sql', '002_webhook_events.sql', '003_integrity_indexes.sql'])
    await ddl.query(await readFile(`db/migrations/${file}`, 'utf8'))
  const [{ rows: [account] }, { rows: [content] }] = await Promise.all([
    ddl.query("INSERT INTO accounts(email,password_hash,role) VALUES($1,'test','viewer') RETURNING id", [`stress-${schema}@invalid.test`]),
    ddl.query("INSERT INTO content(slug,title,description,category) VALUES($1,'Stress','Isolated fixture','Test') RETURNING id", [schema]),
  ])
  await assert.rejects(ddl.query("INSERT INTO accounts(email,password_hash,role) VALUES('bad-role@test','x','invalid')"), error => error.code === '23514')
  await assert.rejects(ddl.query('INSERT INTO progress(account_id,content_id,seconds) VALUES(NULL,$1,0)', [content.id]), error => error.code === '23502')
  await assert.rejects(ddl.query('INSERT INTO progress(account_id,content_id,seconds) VALUES($1,$2,86401)', [account.id,content.id]), error => error.code === '23514')
  const eventId='evt_'+schema
  const firstEvent=await ddl.query('INSERT INTO webhook_events(provider,event_id) VALUES(\'stripe\',$1) ON CONFLICT DO NOTHING RETURNING event_id',[eventId])
  const duplicateEvent=await ddl.query('INSERT INTO webhook_events(provider,event_id) VALUES(\'stripe\',$1) ON CONFLICT DO NOTHING RETURNING event_id',[eventId])
  assert.equal(firstEvent.rowCount,1);assert.equal(duplicateEvent.rowCount,0)
  const assets = []
  for (let i=0;i<32;i++) {
    const { rows:[asset] } = await ddl.query('INSERT INTO assets(content_id,source_key,checksum) VALUES($1,$2,$3) RETURNING id', [content.id, `${schema}-${i}.source`, `${i}-${schema}`])
    await ddl.query('INSERT INTO jobs(asset_id) VALUES($1)', [asset.id])
    assets.push(asset.id)
  }
  await ddl.end()
  const claim = async () => {
    const client = await connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(`WITH candidate AS (
        SELECT id FROM jobs WHERE attempts<3 AND state IN ('queued','retry') AND available_at<=now()
        ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
        UPDATE jobs j SET state='running',attempts=attempts+1,claim=$1,lease_until=now()+interval '3 minutes'
        FROM candidate c WHERE j.id=c.id RETURNING j.id`, [randomUUID()])
      await client.query('COMMIT')
      return rows[0]?.id
    } catch(error) { await client.query('ROLLBACK'); throw error }
    finally { await client.end() }
  }
  const claims = await Promise.all(Array.from({length:16}, claim))
  assert.equal(claims.filter(Boolean).length,16)
  assert.equal(new Set(claims).size,16)
  const save = async seconds => {
    const client = await connect()
    try { await client.query(`INSERT INTO progress(account_id,content_id,seconds) VALUES($1,$2,$3)
      ON CONFLICT(account_id,content_id) DO UPDATE SET seconds=excluded.seconds,updated_at=now()`, [account.id,content.id,seconds]) }
    finally { await client.end() }
  }
  await Promise.all(Array.from({length:32},(_,i)=>save(i)))
  const verify = await connect()
  const { rows:[progress] } = await verify.query('SELECT count(*)::int AS rows,max(seconds) AS seconds FROM progress WHERE account_id=$1 AND content_id=$2',[account.id,content.id])
  assert.equal(progress.rows,1)
  assert.ok(progress.seconds>=0 && progress.seconds<32)
  console.log('PASS isolated schema constraints: role, NOT NULL and progress bounds')
  console.log('PASS duplicate Stripe event is idempotently ignored')
  console.log('PASS 16 concurrent worker claims are unique (SKIP LOCKED)')
  console.log('PASS 32 concurrent progress upserts preserve one row')
  await verify.end()
} finally {
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
  await admin.end()
}
