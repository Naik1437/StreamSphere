import { createClient } from 'redis'

export const cache = process.env.REDIS_URL ? createClient({
  url: process.env.REDIS_URL,
  disableOfflineQueue: true,
  socket: { connectTimeout: 2000 }
}) : null

if (cache) {
  cache.on('error',error=>console.error(JSON.stringify({event:'catalog_cache_unavailable',type:error.code||error.name})))
  void cache.connect().catch(()=>{})
}

export async function categories(read) {
  if (!cache?.isReady) return read()
  const stored=await cache.get('catalog:categories').catch(()=>null)
  if (stored) {
    try {
      const entries=JSON.parse(stored)
      if (Array.isArray(entries) && entries.every(value=>typeof value==='string')) return entries
    } catch {}
  }
  const result=await read()
  await cache.set('catalog:categories',JSON.stringify(result),{EX:15}).catch(()=>{})
  return result
}
