import { readFile } from 'node:fs/promises'

const [source, openapiText, postmanText] = await Promise.all([
  readFile(new URL('../api/src/app.js', import.meta.url), 'utf8'),
  readFile(new URL('../docs/openapi.json', import.meta.url), 'utf8'),
  readFile(new URL('../docs/postman.json', import.meta.url), 'utf8'),
])
const openapi = JSON.parse(openapiText)
const postman = JSON.parse(postmanText)
const routes = []
for (const [, owner, method, rawPath] of source.matchAll(/\b(app|api)\.(get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)/g)) {
  routes.push({ path: owner === 'api' ? `/api/v1${rawPath}` : rawPath, method: method.toLowerCase() })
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
