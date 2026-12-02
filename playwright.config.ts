import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir:'./ui/e2e',
  timeout:45000,
  use:{baseURL:process.env.STREAMSPHERE_URL || 'http://127.0.0.1:31414',channel:process.env.PW_CHANNEL || undefined,screenshot:'only-on-failure'},
  projects:[
    {name:'desktop',use:{viewport:{width:1440,height:960}}},
    {name:'mobile',use:{viewport:{width:390,height:844},isMobile:true,hasTouch:true}}
  ],
  workers:1,
})
