import express from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { db, transaction } from '../db.js'
import { authenticate, digest, dummy, failure, hashPassword, matches, token } from '../security.js'

const routes = express.Router()
const cookie = { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 8 * 3600000 }
const query = (sql, params) => db.query(sql, params).then(result => result.rows)
const uuid = z.uuid()

routes.post('/login', rateLimit({ windowMs: 60000, limit: process.env.NODE_ENV === 'production' ? 10 : 80, legacyHeaders: false, message: { error: 'Too many attempts. Try again shortly.' } }), async (req, res) => {
  const { email, password } = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) }).parse(req.body)
  const [account] = await query('SELECT * FROM accounts WHERE email=$1', [email.toLowerCase()])
  if (!matches(password, account?.password_hash || dummy) || !account) throw failure(401, 'Email or password is incorrect.')
  const secret = token()
  await transaction(async client => {
    const { rows: [device] } = await client.query('INSERT INTO devices(account_id) VALUES($1) RETURNING id', [account.id])
    await client.query("INSERT INTO auth_sessions VALUES($1,$2,$3,now()+interval '8 hours')", [digest(secret), account.id, device.id])
  })
  res.cookie('streamsphere', secret, cookie).json({ email: account.email, role: account.role })
})
routes.post('/register', async (req, res) => {
  const { email, password } = z.object({ email: z.email().max(254), password: z.string().min(12).max(128) }).parse(req.body)
  const account = await transaction(async client => {
    const { rows: [created] } = await client.query("INSERT INTO accounts(email,password_hash,role) VALUES($1,$2,'viewer') RETURNING id,email,role", [email.toLowerCase(), hashPassword(password)])
    await client.query("INSERT INTO subscriptions(account_id,expires_at,state) VALUES($1,now()+interval '30 days','active')", [created.id])
    await client.query('INSERT INTO entitlements(account_id) VALUES($1)', [created.id])
    const { rows: [device] } = await client.query('INSERT INTO devices(account_id) VALUES($1) RETURNING id', [created.id])
    const secret = token()
    await client.query("INSERT INTO auth_sessions VALUES($1,$2,$3,now()+interval '8 hours')", [digest(secret), created.id, device.id])
    return { created, secret }
  })
  res.cookie('streamsphere', account.secret, cookie).status(201).json(account.created)
})

routes.use(authenticate)
routes.get('/me', async (req, res) => {
  const [subscription] = await query('SELECT state,expires_at FROM subscriptions WHERE account_id=$1', [req.user.id])
  res.json({ email: req.user.email, role: req.user.role, subscription })
})
routes.post('/refresh', async (req, res) => {
  const secret = token()
  const result = await db.query("UPDATE auth_sessions SET token_hash=$1,expires_at=now()+interval '8 hours' WHERE token_hash=$2 AND expires_at>now()", [digest(secret), req.user.token_hash])
  if (!result.rowCount) throw failure(401, 'Sign in again.')
  res.cookie('streamsphere', secret, cookie).json({ ok: true })
})
routes.post('/logout', async (req, res) => {
  await db.query('UPDATE devices SET revoked_at=now() WHERE id=$1', [req.user.device_id])
  res.clearCookie('streamsphere', { ...cookie, maxAge: undefined }).sendStatus(204)
})
routes.get('/devices', async (req, res) => res.json(await query('SELECT d.id,d.created_at,d.revoked_at,(d.id=$2) AS current FROM devices d WHERE d.account_id=$1 ORDER BY d.created_at DESC LIMIT 50', [req.user.id, req.user.device_id])))
routes.delete('/devices/:id', async (req, res) => {
  const id = uuid.parse(req.params.id)
  if (id === req.user.device_id) throw failure(409, 'Use sign out to end this device session.')
  await transaction(async client => {
    const { rows: [device] } = await client.query('SELECT id FROM devices WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL FOR UPDATE', [id, req.user.id])
    if (!device) throw failure(404, 'Device unavailable.')
    await client.query('UPDATE devices SET revoked_at=now() WHERE id=$1', [id])
    await client.query('DELETE FROM playback_sessions WHERE device_id=$1', [id])
    await client.query('DELETE FROM auth_sessions WHERE device_id=$1', [id])
  })
  res.sendStatus(204)
})
export default routes
