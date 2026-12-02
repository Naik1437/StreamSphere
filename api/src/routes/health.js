import express from 'express'
import { db } from '../db.js'
import { readiness } from '../observability.js'
import { failure } from '../security.js'

const routes = express.Router()
const startedAt = Date.now()
routes.get('/health', (_req, res) => res.json({ status: 'ok' }))
routes.get('/ready', async (_req, res) => {
  const status = await readiness()
  res.status(status.ready ? 200 : 503).json(status)
})
routes.get('/metrics', async (req, res) => {
  const expected = process.env.METRICS_TOKEN
  if (expected && req.get('authorization') !== 'Bearer ' + expected) throw failure(401, 'Metrics authorization required.')
  const { rows: [jobs] } = await db.query("SELECT count(*)::int AS total,count(*) FILTER(WHERE state='failed')::int AS failed,count(*) FILTER(WHERE state='queued')::int AS queued,count(*) FILTER(WHERE state='running')::int AS running FROM jobs")
  res.type('text/plain').send('# HELP streamsphere_uptime_seconds API uptime in seconds\n# TYPE streamsphere_uptime_seconds gauge\nstreamsphere_uptime_seconds ' + Math.floor((Date.now() - startedAt) / 1000) + '\n# TYPE streamsphere_jobs gauge\nstreamsphere_jobs{state="queued"} ' + jobs.queued + '\nstreamsphere_jobs{state="running"} ' + jobs.running + '\nstreamsphere_jobs{state="failed"} ' + jobs.failed + '\n')
})
export default routes
