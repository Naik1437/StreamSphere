import assert from 'node:assert/strict'
import pg from 'pg'
import { randomUUID } from 'node:crypto'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
const suffix = randomUUID().replaceAll('-', '')
const failingEmail = `rollback-probe-${suffix}@invalid.test`
const concurrentEmail = `concurrent-probe-${suffix}@invalid.test`
const trigger = 'ss_fail_registration_' + suffix
const endpoint = 'http://127.0.0.1:41414/api/v1/register'
const signup = email => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Synthetic-only-test-password-483!' }) })

try {
  await pool.query(`CREATE FUNCTION public.${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS (SELECT 1 FROM accounts WHERE id=NEW.account_id AND email=$q$${failingEmail}$q$) THEN RAISE EXCEPTION 'injected registration rollback'; END IF; RETURN NEW; END $$`)
  await pool.query(`CREATE TRIGGER ${trigger} BEFORE INSERT ON subscriptions FOR EACH ROW EXECUTE FUNCTION public.${trigger}()`)
  const failed = await signup(failingEmail)
  assert.equal(failed.status, 500)
  const { rows: [rolledBack] } = await pool.query('SELECT count(*)::int AS count FROM accounts WHERE email=$1', [failingEmail])
  assert.equal(rolledBack.count, 0, 'account insert must roll back when subscription creation fails')
  console.log('PASS registration mid-transaction failure leaves no account')

  const outcomes = await Promise.all([signup(concurrentEmail), signup(concurrentEmail)])
  assert.deepEqual(outcomes.map(result => result.status).sort(), [201, 409])
  const { rows: [integrity] } = await pool.query(`SELECT
    (SELECT count(*)::int FROM accounts WHERE email=$1) AS accounts,
    (SELECT count(*)::int FROM subscriptions s JOIN accounts a ON a.id=s.account_id WHERE a.email=$1) AS subscriptions,
    (SELECT count(*)::int FROM entitlements e JOIN accounts a ON a.id=e.account_id WHERE a.email=$1) AS entitlements,
    (SELECT count(*)::int FROM devices d JOIN accounts a ON a.id=d.account_id WHERE a.email=$1) AS devices,
    (SELECT count(*)::int FROM auth_sessions s JOIN accounts a ON a.id=s.account_id WHERE a.email=$1) AS sessions`, [concurrentEmail])
  for (const key of ['accounts', 'subscriptions', 'entitlements', 'devices', 'sessions']) assert.equal(integrity[key], 1, key + ' must commit exactly once')
  console.log('PASS concurrent registration commits one complete account graph')
} finally {
  await pool.query(`DROP TRIGGER IF EXISTS ${trigger} ON subscriptions`).catch(() => {})
  await pool.query(`DROP FUNCTION IF EXISTS public.${trigger}()`).catch(() => {})
  const { rows: [row] } = await pool.query('SELECT id FROM accounts WHERE email=$1', [concurrentEmail])
  if (row) {
    await pool.query('DELETE FROM auth_sessions WHERE account_id=$1', [row.id])
    await pool.query('DELETE FROM devices WHERE account_id=$1', [row.id])
    await pool.query('DELETE FROM entitlements WHERE account_id=$1', [row.id])
    await pool.query('DELETE FROM subscriptions WHERE account_id=$1', [row.id])
    await pool.query('DELETE FROM accounts WHERE id=$1', [row.id])
  }
  await pool.end()
}
