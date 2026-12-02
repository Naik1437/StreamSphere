import { app } from './app.js'
import { db } from './db.js'
import { cache } from './cache.js'
const server=app.listen(Number(process.env.PORT || 41414),process.env.HOST || '127.0.0.1')
for (const signal of ['SIGINT','SIGTERM']) {
  process.once(signal,()=>server.close(()=>{
    if (cache?.isOpen) cache.destroy()
    void db.end()
  }))
}
