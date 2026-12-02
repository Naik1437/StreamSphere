import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const password=process.env.DEMO_PASSWORD || readFileSync('.env','utf8').match(/^DEMO_PASSWORD=(.+)$/m)?.[1].trim() || ''
test.afterEach(async({page})=>{await page.request.post('/api/v1/logout').catch(()=>undefined)})
// Paddle-configured stacks hide the local renewal shortcut and use the Paddle overlay (not exercised: no real or sandbox payment is made in E2E).
// Renewal idempotency is then proven server-side through the non-production sandbox endpoint with a repeated Idempotency-Key.
async function renewInSandbox(page:import('@playwright/test').Page){
 await page.getByRole('navigation').getByRole('button',{name:'Account'}).click()
 const panel=page.locator('article.panel');await expect(panel).toContainText('Subscription ·')
 if((await page.request.get('/api/v1/paddle/config')).ok()){
  await expect(page.getByRole('button',{name:'Renew sandbox subscription'})).toHaveCount(0)
  await expect(panel).toContainText(/Recurring subscription renewals are managed by the payment provider|with Paddle sandbox/)
  const headers={'Idempotency-Key':'e2e-renewal-'+Date.now()}
  const first=await page.request.post('/api/v1/subscription/dev-checkout',{headers});expect(first.status()).toBe(200)
  const second=await page.request.post('/api/v1/subscription/dev-checkout',{headers});expect(second.status()).toBe(200)
  const [a,b]=[await first.json(),await second.json()];expect(a.state).toBe('active');expect(b.expires_at).toBe(a.expires_at)
  expect((await page.request.post('/api/v1/subscription/dev-checkout')).status()).toBe(400)
  await page.reload();await page.getByRole('navigation').getByRole('button',{name:'Account'}).click();await expect(page.locator('article.panel')).toContainText('Subscription · active')
 }else{
  await page.getByRole('button',{name:'Renew sandbox subscription'}).click();await expect(page.getByRole('status')).toContainText('Sandbox subscription renewed.');await expect(page.locator('article.panel')).toContainText('active')
 }
}

test('sign-in controls have labels and a visible keyboard focus order',async({page})=>{
  await page.goto('/')
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link',{name:'Skip to content'})).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link',{name:'StreamSphere'})).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Email')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Password')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button',{name:'Sign in'})).toBeFocused()
})

test('sign in, filter titles, play protected media, and resume after reload',async({page},info)=>{
  const errors:string[]=[]
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto('/')
  await page.getByLabel('Email').fill('viewer@streamsphere.test')
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button',{name:'Sign in'}).click()
  await expect(page.getByRole('heading',{name:'Explore the collection'})).toBeVisible()
  await expect(page.getByRole('button',{name:/Blue Hour Nature/}).first()).toBeVisible()
  await page.screenshot({path:info.outputPath('discovery.png'),fullPage:true})
  await page.getByLabel('Search titles').fill('Blue Hour')
  await page.getByRole('button',{name:'Search',exact:true}).click()
  await page.getByRole('button',{name:/Blue Hour Nature/}).first().click()
  await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible()
  await page.getByRole('button',{name:/Play film|Resume playback/}).click()
  const video=page.locator('video')
  await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.readyState)).toBeGreaterThan(1)
  const saved=page.waitForResponse(response=>response.url().endsWith('/progress') && response.ok() && response.request().postDataJSON().seconds>=3)
  await video.evaluate((element:HTMLVideoElement)=>{element.pause();element.currentTime=3})
  await saved
  await page.reload()
  await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible()
  await page.getByRole('button',{name:'Resume playback'}).click()
  await expect.poll(()=>page.locator('video').evaluate((element:HTMLVideoElement)=>element.currentTime)).toBeGreaterThanOrEqual(3)
  expect(errors).toEqual([])
})

for (const [role,nav,heading] of [
  ['viewer','Discover','Explore the collection'],
  ['editor','Studio','Content studio'],
  ['operations','Operations','Media operations'],
  ['support','Accounts','Subscription support'],
  ['admin','Accounts','User administration'],
]){
  test(role+' can open the authorized workspace',async({page})=>{
    await page.goto('/')
    await page.getByLabel('Email').fill(role+'@streamsphere.test')
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button',{name:'Sign in'}).click()
    await page.getByRole('navigation').getByRole('button',{name:nav,exact:true}).click()
    await expect(page.getByRole('heading',{name:heading,exact:true})).toBeVisible()
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy()
  })
}
test('title URLs are deep-linkable and browser Back restores discovery',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click()
 await expect(page.getByRole('heading',{name:'Explore the collection'})).toBeVisible()
 await page.getByRole('button',{name:/Blue Hour Nature/}).first().click();await expect(page).toHaveURL(/\/title\/[0-9a-f-]+$/);await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible()
 const titleUrl=page.url();await page.reload();await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible();await page.goBack();await expect(page.getByRole('heading',{name:'Explore the collection'})).toBeVisible();await page.goto(titleUrl);await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible()
})
test('sign-in validation reports bad credentials accessibly',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill('incorrect-password');await page.getByRole('button',{name:'Sign in'}).click();await expect(page.locator('p.alert')).toContainText('incorrect')
})
test('authenticated history and device screens load from API and show private artwork',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click()
 await expect(page.getByRole('heading',{name:'Explore the collection'})).toBeVisible()
 const artwork=page.locator('img.poster').first();await expect.poll(()=>artwork.evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBeGreaterThan(0)
 await page.getByRole('navigation').getByRole('button',{name:'History'}).click();await expect(page.getByRole('heading',{name:'Watch history'})).toBeVisible()
 await page.getByRole('navigation').getByRole('button',{name:'Devices'}).click();await expect(page.getByRole('heading',{name:'Signed-in devices'})).toBeVisible();await expect(page.getByText('This device')).toBeVisible()
})
test('editor creates and updates content metadata through the protected API',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('editor@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('navigation').getByRole('button',{name:'Studio'}).click()
 const form=page.locator('form.panel');const title='Prompt 4 draft '+Date.now();await form.getByLabel('Title',{exact:true}).fill(title);await form.getByLabel('Category',{exact:true}).fill('Test');await form.getByLabel('Description',{exact:true}).fill('Synthetic metadata edit regression.');const created=page.waitForResponse(response=>response.url().endsWith('/editor/content')&&response.request().method()==='POST');await form.getByRole('button',{name:'Create draft'}).click();const createResult=await created;expect(createResult.status()).toBe(201);
 const card=page.locator('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible();await card.getByText('Edit details').click();await card.getByLabel('Edit title').fill(title+' edited');await card.getByRole('button',{name:'Save metadata'}).click();await expect(page.getByRole('heading',{name:title+' edited',exact:true})).toBeVisible()
})
test('support account search uses authorized paginated API data',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('support@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('navigation').getByRole('button',{name:'Accounts'}).click()
 const search=page.getByLabel('Search accounts');await search.fill('viewer@streamsphere.test');await page.getByRole('button',{name:'Search',exact:true}).click();await expect(page.getByRole('heading',{name:'viewer@streamsphere.test',exact:true})).toBeVisible()
})
test('viewer can create, populate and delete an owned playlist',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('navigation').getByRole('button',{name:'Playlists'}).click()
 const name='Prompt 2 playlist '+Date.now();await page.getByLabel('Playlist name').fill(name);await page.getByRole('button',{name:'Create playlist'}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()
 await page.getByRole('navigation').getByRole('button',{name:'Discover'}).click();await page.getByRole('button',{name:/Blue Hour Nature/}).first().click();await page.getByLabel('Save to playlist').selectOption({label:name});await page.getByRole('button',{name:'Add',exact:true}).click();await page.getByRole('navigation').getByRole('button',{name:'Playlists'}).click()
 const card=page.locator('article').filter({has:page.getByRole('heading',{name,exact:true})});await expect(card.getByText('Blue Hour')).toBeVisible();await card.getByRole('button',{name:'Remove'}).click();await card.getByRole('button',{name:'Delete playlist'}).click();await expect(card).toHaveCount(0)
})
test('viewer renewal is idempotent and device revocation invalidates its session',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click()
 const browser=page.context().browser();if(!browser)throw new Error('Browser context unavailable')
 const secondContext=await browser.newContext(),secondPage=await secondContext.newPage()
 try{
  await secondPage.goto(new URL(page.url()).origin);await secondPage.getByLabel('Email').fill('viewer@streamsphere.test');await secondPage.getByLabel('Password').fill(password);await secondPage.getByRole('button',{name:'Sign in'}).click();await expect(secondPage.getByRole('heading',{name:'Explore the collection'})).toBeVisible()
  await renewInSandbox(page)
  await page.getByRole('navigation').getByRole('button',{name:'Devices'}).click();const revoke=page.getByRole('button',{name:'Sign out device'}).first();await expect(revoke).toBeVisible();await revoke.click();await expect(page.getByRole('status')).toContainText('Device signed out.')
  await expect((await secondPage.request.get(new URL('/api/v1/me',page.url()).href)).status()).toBe(401)
 }finally{await secondContext.close()}
})
test('editor upload reports byte progress while the API accepts a synthetic failure fixture',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('editor@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('navigation').getByRole('button',{name:'Studio'}).click()
 const form=page.locator('form.panel'),title='Prompt 2 upload '+Date.now();await form.getByLabel('Title',{exact:true}).fill(title);await form.getByLabel('Category',{exact:true}).fill('Test');await form.getByLabel('Description',{exact:true}).fill('Synthetic invalid media to exercise upload progress and worker failure reporting.');await form.getByRole('button',{name:'Create draft'}).click();
 const card=page.locator('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible()
 const bytes=Buffer.alloc(8*1024*1024);Buffer.from('0000000c6674797069736f6d','hex').copy(bytes)
 await card.getByLabel('Upload media').setInputFiles({name:'synthetic-failure.mp4',mimeType:'video/mp4',buffer:bytes});await card.getByRole('button',{name:'Upload',exact:true}).click();await expect(card.getByRole('progressbar',{name:'Upload progress'})).toBeVisible();await expect(page.getByRole('status')).toContainText('Upload accepted for processing.',{timeout:30000})
})
test('viewer can renew in the development payment sandbox',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await renewInSandbox(page)
})
test('viewer can create and remove a playlist with a real title',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('navigation').getByRole('button',{name:'Playlists'}).click();const name='Prompt 2 playlist '+Date.now();await page.getByLabel('Playlist name').fill(name);await page.getByRole('button',{name:'Create playlist'}).click();await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()
 await page.getByRole('navigation').getByRole('button',{name:'Discover'}).click();await page.getByRole('button',{name:/Blue Hour Nature/}).first().click();await page.getByLabel('Save to playlist').selectOption({label:name});await page.getByRole('button',{name:'Add',exact:true}).click();await page.getByRole('navigation').getByRole('button',{name:'Playlists'}).click();const card=page.locator('article').filter({has:page.getByRole('heading',{name,exact:true})});await expect(card.getByText('Blue Hour')).toBeVisible();await card.getByRole('button',{name:'Remove'}).click();await card.getByRole('button',{name:'Delete playlist'}).click();await expect(card).toHaveCount(0)
})

const login=async(page:import('@playwright/test').Page,role:string)=>{await page.goto('/');await page.getByLabel('Email').fill(role+'@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await expect(page.getByRole('navigation')).toBeVisible()}
test('editor uploads a valid video that FFmpeg processes, publishes it, and a viewer plays it',async({page,browser},info)=>{
 test.skip(info.project.name!=='desktop','One end-to-end transcode per run keeps the suite bounded.')
 test.setTimeout(180000)
 await login(page,'editor');await page.getByRole('navigation').getByRole('button',{name:'Studio'}).click()
 const form=page.locator('form.panel'),title='E2E valid upload '+Date.now()
 await form.getByLabel('Title',{exact:true}).fill(title);await form.getByLabel('Category',{exact:true}).fill('Test');await form.getByLabel('Description',{exact:true}).fill('Synthetic test-pattern clip for the upload to playback regression.');await form.getByRole('button',{name:'Create draft'}).click()
 const card=page.locator('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible()
 await card.getByLabel('Upload media').setInputFiles('ui/e2e/fixtures/synthetic-demo.mp4');await card.getByRole('button',{name:'Upload',exact:true}).click()
 await expect(page.getByRole('status').filter({hasText:'Upload accepted for processing.'})).toBeVisible()
 await expect(card.getByText('Video ready')).toBeVisible({timeout:150000})
 await expect.poll(()=>card.locator('img.thumb').evaluate((image:HTMLImageElement)=>image.naturalWidth),{timeout:15000}).toBeGreaterThan(0)
 await card.getByRole('button',{name:'Publish',exact:true}).click();await expect(card.getByText('Published',{exact:true})).toBeVisible()
 await page.screenshot({path:info.outputPath('studio-ready.png'),fullPage:false})
 const viewerContext=await browser.newContext(),viewer=await viewerContext.newPage()
 try{
  await login(viewer,'viewer');await viewer.getByLabel('Search titles').fill(title);await viewer.getByRole('button',{name:'Search',exact:true}).click();await viewer.getByRole('button',{name:new RegExp(title)}).first().click()
  await viewer.getByRole('button',{name:/Play film|Resume playback/}).click()
  const video=viewer.locator('video');await video.evaluate((element:HTMLVideoElement)=>{element.muted=true;return element.play()})
  await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.currentTime),{timeout:15000}).toBeGreaterThan(1)
  const paused=await video.evaluate((element:HTMLVideoElement)=>{element.pause();return element.currentTime})
  await viewer.waitForTimeout(800);expect(await video.evaluate((element:HTMLVideoElement)=>element.paused&&element.currentTime)).toBeCloseTo(paused,1)
  await video.evaluate((element:HTMLVideoElement)=>element.play());await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.currentTime)).toBeGreaterThan(paused+0.3)
  await viewer.screenshot({path:info.outputPath('viewer-playing.png')})
  await viewer.request.post('/api/v1/logout')
 }finally{await viewerContext.close()}
 await card.getByRole('button',{name:'Unpublish',exact:true}).click();await expect(card.getByText('Draft',{exact:true})).toBeVisible()
})
