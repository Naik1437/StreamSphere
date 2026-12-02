import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
const password=process.env.DEMO_PASSWORD || readFileSync('.env','utf8').match(/^DEMO_PASSWORD=(.+)$/m)?.[1].trim() || ''
test.afterEach(async({page})=>{await page.request.post('/api/v1/logout').catch(()=>undefined)})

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
  await page.getByRole('button',{name:/Blue Hour Nature/}).click()
  await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible()
  await page.getByRole('button',{name:/Play film|Resume playback/}).click()
  const video=page.locator('video')
  await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.readyState)).toBeGreaterThan(1)
  const saved=page.waitForResponse(response=>response.url().endsWith('/progress') && response.ok() && response.request().postDataJSON().seconds>=3)
  await video.evaluate((element:HTMLVideoElement)=>{element.pause();element.currentTime=3})
  await saved
  await page.reload()
  await page.getByRole('button',{name:/Blue Hour Nature/}).first().click()
  await page.getByRole('button',{name:'Resume playback'}).click()
  await expect.poll(()=>page.locator('video').evaluate((element:HTMLVideoElement)=>element.currentTime)).toBeGreaterThanOrEqual(3)
  expect(errors).toEqual([])
})

for (const [role,nav,heading] of [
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
  })
}
test('title URLs are deep-linkable and browser Back restores discovery',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('viewer@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click()
 await expect(page.getByRole('heading',{name:'Explore the collection'})).toBeVisible()
 await page.getByRole('button',{name:/Blue Hour Nature/}).first().click();await expect(page).toHaveURL(/\/title\/[0-9a-f-]+$/);await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible()
 const titleUrl=page.url();await page.reload();await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible();await page.goBack();await expect(page.getByRole('heading',{name:'Explore the collection'})).toBeVisible();await page.goto(titleUrl);await expect(page.getByRole('heading',{name:'Blue Hour'})).toBeVisible()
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
 const card=page.locator('article').filter({has:page.getByRole('heading',{name:title,exact:true})});await expect(card).toBeVisible();await card.getByLabel('Edit title').fill(title+' edited');await card.getByRole('button',{name:'Save metadata'}).click();await expect(page.getByRole('heading',{name:title+' edited',exact:true})).toBeVisible()
})
test('support account search uses authorized paginated API data',async({page})=>{
 await page.goto('/');await page.getByLabel('Email').fill('support@streamsphere.test');await page.getByLabel('Password').fill(password);await page.getByRole('button',{name:'Sign in'}).click();await page.getByRole('navigation').getByRole('button',{name:'Accounts'}).click()
 const search=page.getByLabel('Search accounts');await search.fill('viewer@streamsphere.test');await page.getByRole('button',{name:'Search',exact:true}).click();await expect(page.getByRole('heading',{name:'viewer@streamsphere.test',exact:true})).toBeVisible()
})
