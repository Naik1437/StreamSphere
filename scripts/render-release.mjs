const sha = process.env.RELEASE_SHA
const key = process.env.RENDER_API_KEY
const ids = (process.env.RENDER_SERVICE_IDS || '').trim().split(/\s+/)
if (!/^[a-f0-9]{40}$/.test(sha) || !key || ids.length !== 4 ||
    new Set(ids).size !== 4 || ids.some(id => !/^srv-[a-z0-9]+$/.test(id))) {
  throw new Error('Configure an exact release commit, deploy API key, and four distinct Render service IDs.')
}

async function request(service, path = '', body) {
  const response = await fetch('https://api.render.com/v1/services/' + service + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  })
  if (!response.ok) throw new Error(`Render ${service}${path} returned HTTP ${response.status}`)
  return response.json()
}

const settings = await Promise.all(ids.map(id => request(id)))
for (const service of settings) {
  if (service.autoDeploy !== 'no' || service.serviceDetails?.plan !== 'free' ||
      service.branch !== 'main' || service.type !== 'web_service' ||
      service.repo !== 'https://github.com/' + process.env.GITHUB_REPOSITORY) {
    throw new Error(`Service ${service.id} must be a Free web service on this repository's main branch with auto-deploy off.`)
  }
}

const deploying = ['created', 'build_in_progress', 'pre_deploy_in_progress', 'update_in_progress']
await Promise.all(ids.map(async service => {
  const { id } = await request(service, '/deploys', { commitId: sha })
  if (!/^dep-[a-z0-9]+$/.test(id)) throw new Error(`Render returned an invalid deploy ID for ${service}`)
  const deadline = Date.now() + 14 * 60_000
  while (Date.now() < deadline) {
    const deploy = await request(service, '/deploys/' + id)
    if (deploy.status === 'live' && deploy.commit?.id === sha) {
      console.log(`${service} ${id} live at ${sha}`)
      return
    }
    if (!deploying.includes(deploy.status)) throw new Error(`${service} ${id} ended with ${deploy.status}`)
    await new Promise(resolve => setTimeout(resolve, 8000))
  }
  throw new Error(`Timed out waiting for ${service} ${id}`)
}))
