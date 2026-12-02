import type { NextConfig } from 'next'

const config: NextConfig = {
  // Playwright and local evaluation use the loopback host; allow Next dev
  // resources from that origin so the client bundle can hydrate the app.
  allowedDevOrigins: ['127.0.0.1'],
  async rewrites() {
    return [{ source: '/api/:path*', destination: (process.env.API_ORIGIN || 'http://localhost:41414') + '/api/:path*' }]
  }
}
export default config
