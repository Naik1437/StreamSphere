import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { db } from './db.js'
export const digest = value => createHash('sha256').update(value).digest('hex')
export const token = () => randomBytes(32).toString('hex')
export function hashPassword(password, salt = token()) {
  return salt + ':' + scryptSync(password, salt, 64).toString('hex')
}
export const dummy = hashPassword(token())
export function matches(password, stored) {
  const derived = hashPassword(password, stored.split(':')[0])
  return timingSafeEqual(Buffer.from(derived), Buffer.from(stored))
}
export function failure(status, message) {
  return Object.assign(new Error(message), { httpStatus: status })
}
export async function authenticate(req, _res, next) {
  if (!/^[a-f0-9]{64}$/.test(req.cookies.streamsphere || '')) throw failure(401, 'Sign in to continue.')
  const { rows: [user] } = await db.query(`SELECT a.id,a.email,a.role,s.device_id,s.token_hash
    FROM auth_sessions s JOIN accounts a ON a.id=s.account_id JOIN devices d ON d.id=s.device_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND d.revoked_at IS NULL`, [digest(req.cookies.streamsphere)])
  if (!user) throw failure(401, 'Your session expired. Sign in again.')
  req.user = user
  next()
}
export const permit = (...roles) => (req, _res, next) => {
  if (!roles.includes(req.user.role)) throw failure(403, 'Your role cannot perform this action.')
  next()
}
