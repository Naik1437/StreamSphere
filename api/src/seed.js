import { readFile } from 'node:fs/promises'
import { db, transaction } from './db.js'
import { hashPassword } from './security.js'
if (!process.env.DEMO_PASSWORD || process.env.DEMO_PASSWORD.length < 12) throw new Error('Set a local demo password.')
try {
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(31314202)')
    for (const name of ['001_initial.sql','002_webhook_events.sql','003_integrity_indexes.sql','004_paddle_payments.sql']) {
      await client.query(await readFile(new URL('../../db/migrations/'+name, import.meta.url), 'utf8'))
    }
    for (const role of ['viewer','editor','operations','support','admin']) {
      const { rows: [account] } = await client.query(`INSERT INTO accounts(email,password_hash,role) VALUES ($1,$2,$3)
        ON CONFLICT(email) DO UPDATE SET password_hash=excluded.password_hash RETURNING id`, [role+'@streamsphere.test',hashPassword(process.env.DEMO_PASSWORD),role])
      await client.query("INSERT INTO subscriptions(account_id,expires_at,state) VALUES ($1,now()+interval '30 days','active') ON CONFLICT DO NOTHING", [account.id])
      await client.query('INSERT INTO entitlements(account_id) VALUES ($1) ON CONFLICT DO NOTHING',[account.id])
    }
    for (const item of [
      ['blue-hour','Blue Hour','A quiet study of light, motion and the coast after dusk.','Nature','ocean'],
      ['afterlight','Afterlight','An abstract journey through a field of shifting color.','Experimental','amber'],
      ['night-signal','Night Signal','An original motion study inspired by radio observatories.','Science','violet']
    ]) {
      await client.query('INSERT INTO content(slug,title,description,category,theme,published) VALUES($1,$2,$3,$4,$5,true) ON CONFLICT DO NOTHING',item)
    }
  })
} finally { await db.end() }
