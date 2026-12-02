import { readFile, readdir } from 'node:fs/promises'

const routeFiles=await readdir(new URL('../api/src/routes/',import.meta.url)).catch(()=>[])
const [source, ...rest] = await Promise.all([
  readFile(new URL('../api/src/app.js', import.meta.url), 'utf8'),
  ...routeFiles.filter(file=>file.endsWith('.js')).map(file=>readFile(new URL('../api/src/routes/'+file,import.meta.url),'utf8')),
])
const [openapiText, postmanText]=await Promise.all([
  readFile(new URL('../docs/openapi.json', import.meta.url), 'utf8'),
  readFile(new URL('../docs/postman.json', import.meta.url), 'utf8'),
])
const sources=[source,...rest]
const openapi = JSON.parse(openapiText)
const postman = JSON.parse(postmanText)
const routes = []
for (const content of sources)for (const [, owner, method, rawPath] of content.matchAll(/\b(app|api|routes)\.(get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)/g)) {
  routes.push({ path: owner === 'api' || owner==='routes' ? `/api/v1${rawPath}` : rawPath, method: method.toLowerCase() })
}
const serverBase = new URL(openapi.servers[0].url).pathname.replace(/\/$/, '')
const operations = Object.entries(openapi.paths).flatMap(([path, value]) => Object.keys(value)
  .filter(method => ['get', 'post', 'put', 'patch', 'delete'].includes(method))
  .map(method => ({ path: path.startsWith(`${serverBase}/`) ? path : `${serverBase}${path}`, method })))
const normalize = path => path.replace(/:[A-Za-z][A-Za-z0-9_]*/g, '{param}').replace(/\{[^}]+\}/g, '{param}')
const undocumented = routes.filter(route => !operations.some(operation => operation.method === route.method && normalize(operation.path) === normalize(route.path)))
let postmanRequests = 0
function count(items = []) { for (const item of items) { if (item.request) postmanRequests++; count(item.item) } }
count(postman.item)
console.log(JSON.stringify({ sourceRoutes: routes.length, openapiOperations: operations.length, postmanRequests, undocumented }, null, 2))
if (undocumented.length) process.exitCode = 1
