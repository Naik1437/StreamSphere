'use client'
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react'
import Script from 'next/script'
import { usePathname, useRouter } from 'next/navigation'
import Image from 'next/image'
import Link from 'next/link'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'

const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
const roles=['viewer','editor','operations','support','admin']
const contentSchema=z.object({title:z.string().trim().min(1).max(120),description:z.string().trim().min(1).max(2000),category:z.string().trim().min(1).max(50)})
type Title={id:string;title:string;description:string;category:string;theme:string;playable:boolean;seconds?:number;published:boolean;media_state?:string|null;media_attempts?:number|null;media_error?:string|null;duration?:number|null;has_thumbnail?:boolean}
type Account={id:string;email:string;role:string;state:string;enabled:boolean}
type Me={email:string;role:string;subscription?:{state:string;expires_at:string}}
type Catalog={items:Title[];categories:string[];next:boolean}
type Playback={id:string;url:string;seconds:number}
type Playlist={id:string;name:string;items:{id:string;title:string}[]}
type Job={id:string;title:string;state:string;attempts:number;error?:string|null;available_at:string;lease_until?:string|null;content_id:string;published:boolean;duration?:number|null;metadata?:{width?:number;height?:number}|null;has_thumbnail:boolean}
type PaddleEvent={name:string}
type PaddleSDK={Environment:{set:(environment:'sandbox')=>void};Initialize:(options:{token:string;eventCallback:(event:PaddleEvent)=>void})=>void;Checkout:{open:(options:{transactionId:string;settings:{displayMode:'overlay';theme:'light';successUrl:string;}})=>void}}
declare global { interface Window { Paddle?:PaddleSDK; __streamSpherePaddleReady?:boolean } }
class RequestError extends Error {
  constructor(message:string, readonly status:number){super(message)}
}
async function request<T>(path:string, method='GET', data?:unknown, headers:Record<string,string>={}):Promise<T>{
  const init:RequestInit={method,cache:'no-store'}
  if(data instanceof FormData) init.body=data
  else if(data!==undefined){init.headers={'Content-Type':'application/json'};init.body=JSON.stringify(data)}
  init.headers={...(init.headers as Record<string,string>|undefined),...headers}
  const response=await fetch('/api/v1'+path,init)
  if(response.status===204) return undefined as T
  const result=await response.json()
  if(!response.ok) throw new RequestError(result.error || 'The request failed.',response.status)
  return result
}
function uploadWithProgress(path:string,form:FormData,onProgress:(percent:number)=>void):Promise<unknown>{return new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open('POST','/api/v1'+path);xhr.upload.onprogress=event=>{if(event.lengthComputable)onProgress(Math.round(event.loaded/event.total*100))};xhr.onload=()=>{let body:{error?:string}={};try{body=JSON.parse(xhr.responseText) as {error?:string}}catch{};if(xhr.status>=200&&xhr.status<300)resolve(body);else reject(new RequestError(body.error||'Upload failed.',xhr.status))};xhr.onerror=()=>reject(new Error('Upload connection failed.'));xhr.send(form)})}
function message(error:unknown){return error instanceof Error ? error.message : 'Something went wrong.'}
function data(event:FormEvent<HTMLFormElement>){event.preventDefault();return new FormData(event.currentTarget)}
export default function Page(){return <QueryClientProvider client={client}><StreamSphere/></QueryClientProvider>}
function StreamSphere(){
  const cache=useQueryClient()
  const me=useQuery({queryKey:['me'],queryFn:()=>request<Me>('/me'),retry:false,staleTime:Infinity})
  const pathname=usePathname(), router=useRouter()
  const titlePath=pathname.match(/^\/title\/([^/]+)$/)
  const view=titlePath?'Discover':(({discover:'Discover',playlists:'Playlists',account:'Account',studio:'Studio',operations:'Operations',accounts:'Accounts',history:'History',devices:'Devices'} as Record<string,string>)[pathname.split('/')[1]||'discover']||'Discover')
  const [playback,setPlayback]=useState<Playback>()
  const [search,setSearch]=useState('')
  const [searchInput,setSearchInput]=useState('')
  const [loginMode,setLoginMode]=useState<'login'|'register'>('login')
  const [category,setCategory]=useState('')
  const [uploadProgress,setUploadProgress]=useState<{id:string;percent:number}|null>(null)
  const [renewalKey,setRenewalKey]=useState('')
  const [accountSearch,setAccountSearch]=useState('')
  const [accountPage,setAccountPage]=useState(1)
  const [page,setPage]=useState(1)
  const [studioSearch,setStudioSearch]=useState('')
  const [studioFilter,setStudioFilter]=useState('all')
  const [showFixtures,setShowFixtures]=useState(false)
  const [createdIds,setCreatedIds]=useState<string[]>([])
  const [jobFilter,setJobFilter]=useState('')
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [paddleScriptReady,setPaddleScriptReady]=useState(false)
  const lastSave=useRef(0)
  const video=useRef<HTMLVideoElement>(null)
  const paddleBaseline=useRef('')
  const paddleInitialized=useRef(false)
  const paddleConfig=useQuery({queryKey:['paddle-config'],enabled:!!me.data,queryFn:()=>request<{environment:'sandbox';clientToken:string;successUrl:string;}>('/paddle/config'),retry:false,staleTime:Infinity})
  const catalog=useQuery({queryKey:['catalog',search,category,page],enabled:!!me.data,queryFn:()=>request<Catalog>('/catalog?'+new URLSearchParams({search,category,page:String(page)}))})
  const lists=useQuery({queryKey:['playlists'],enabled:!!me.data && (view==='Playlists'||!!titlePath),queryFn:()=>request<Playlist[]>('/playlists')})
  const staff=useQuery({queryKey:['staff'],enabled:!!me.data && view==='Studio',refetchInterval:query=>(query.state.data as Title[]|undefined)?.some(item=>['queued','running','retry'].includes(item.media_state||''))?4000:false,queryFn:()=>request<Title[]>('/editor/content')})
  const accounts=useQuery({queryKey:['accounts',accountSearch,accountPage],enabled:!!me.data && view==='Accounts',queryFn:()=>request<{items:Account[];next:boolean;page:number}>('/support/accounts?'+new URLSearchParams({search:accountSearch,page:String(accountPage)}))})
  const jobs=useQuery({queryKey:['jobs',jobFilter],enabled:!!me.data && view==='Operations',queryFn:()=>request<Job[]>('/jobs'+(jobFilter?'?state='+jobFilter:'')),refetchInterval:4000})
  const recommendations=useQuery({queryKey:['recommendations'],enabled:!!me.data && view==='Discover',queryFn:()=>request<{items:Title[];watch_seconds:number}>('/recommendations')})
  const history=useQuery({queryKey:['history'],enabled:!!me.data&&view==='History',queryFn:()=>request<Title[]>('/history')})
  const devices=useQuery({queryKey:['devices'],enabled:!!me.data&&view==='Devices',queryFn:()=>request<{id:string;current:boolean;revoked_at:string|null;created_at:string}[]>('/devices')})
  const deepTitle=useQuery({queryKey:['title',pathname],enabled:!!me.data&&pathname.startsWith('/title/'),queryFn:()=>request<Title>('/catalog/'+pathname.split('/')[2])})
  const title=titlePath?deepTitle.data:undefined
  const refetchMe=me.refetch
  const verifyPaddleSubscription=useCallback(async()=>{
    setNotice('Checkout completed. Confirming your subscription with Paddle…')
    for(let attempt=0;attempt<20;attempt++){
      try{
        const fresh=await request<Me>('/me')
        const expires=fresh.subscription?.expires_at||''
        if(fresh.subscription?.state==='active'&&expires&&(!paddleBaseline.current||Date.parse(expires)>Date.parse(paddleBaseline.current))){
          paddleBaseline.current=expires;await refetchMe();await cache.invalidateQueries();setNotice('Paddle confirmed your active subscription.');return
        }
      }catch{}
      await new Promise(resolve=>setTimeout(resolve,1000))
    }
    setError('Checkout returned, but the verified subscription update is still pending. Refresh your account shortly.')
  },[refetchMe,cache])
  useEffect(()=>{
    if(!paddleScriptReady||!paddleConfig.data||!window.Paddle||paddleInitialized.current)return
    window.Paddle.Environment.set('sandbox')
    window.Paddle.Initialize({token:paddleConfig.data.clientToken,eventCallback:event=>{
      if(event.name==='checkout.completed')void verifyPaddleSubscription()
      else if(event.name==='checkout.closed')setNotice('Paddle checkout closed.')
      else if(event.name==='checkout.error')setError('Paddle checkout could not be completed. Try again.')
    }})
    paddleInitialized.current=true
  },[paddleScriptReady,paddleConfig.data,verifyPaddleSubscription])
  async function action(run:()=>Promise<unknown>, success=''){
    setBusy(true);setError('');setNotice('')
    try{await run();setNotice(success)}
    catch(cause){setError(message(cause))}
    finally{setBusy(false)}
  }
  function navigate(next:string){const path=({Discover:'/discover',Playlists:'/playlists',Account:'/account',Studio:'/studio',Operations:'/operations',Accounts:'/accounts',History:'/history',Devices:'/devices'} as Record<string,string>)[next]||'/discover';router.push(path);setPlayback(undefined);setError('');setNotice('')}
  async function save(seconds:number,id:string){
    try{await request('/playback/'+id+'/progress','PUT',{seconds})}
    catch(cause){setError(message(cause))}
  }
  function show(item:Title){setPlayback(undefined);setError('');router.push('/title/'+item.id)}
  const access=me.data?.role
  const staffViews=[...(['editor','admin'].includes(access||'')?['Studio']:[]),...(['operations','admin'].includes(access||'')?['Operations']:[]),...(['support','admin'].includes(access||'')?['Accounts']:[])]
  const cards=catalog.data?.items || []
  const featured=cards[0]
  return <>
    <Script src="https://cdn.paddle.com/paddle/v2/paddle.js" strategy="afterInteractive" onLoad={()=>setPaddleScriptReady(true)} onError={()=>setError('Paddle checkout could not load. Check your connection and retry.')}/>
    <a className="skip" href="#main">Skip to content</a>
    <header><Link className="wordmark" href="/discover">Stream<span>Sphere</span></Link>{me.data && <span className="badge" aria-label={'Signed in role: '+roleLabel(me.data.role)}>{roleLabel(me.data.role)}</span>}{me.data && <nav aria-label="Main navigation">{['Discover','Playlists','History','Devices','Account',...staffViews].map(item=><button key={item} aria-current={view===item?'page':undefined} onClick={()=>navigate(item)}>{item}</button>)}</nav>}</header>
    <main id="main">
      {error && <p className="alert" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {!me.data ? <section className="landing">
        <div><p className="eyebrow">Independent cinema</p><h1>See things in a different light.</h1><p className="lede">Explore an original collection of short films and motion studies.</p></div>
        <form className="panel login" onSubmit={event=>{const values=data(event);void action(async()=>{
          const credentials=z.object({email:z.email(),password:z.string().min(12).max(128)}).parse(Object.fromEntries(values))
          await request(values.get('mode')==='register'?'/register':'/login','POST',credentials);await me.refetch()
        })}}>
          <h2>{loginMode==='register'?'Create your viewer account':'Sign in'}</h2><label>Email<input name="email" type="email" autoComplete="username" required/></label>
          <label>Password<input name="password" type="password" autoComplete={loginMode==='register'?'new-password':'current-password'} minLength={12} required/></label>
          <button className="primary" disabled={busy}>{busy?(loginMode==='register'?'Creating…':'Signing in…'):loginMode==='register'?'Create account':'Sign in'}</button>
          <button type="button" onClick={()=>setLoginMode(loginMode==='register'?'login':'register')}>{loginMode==='register'?'I already have an account':'Create a viewer account'}</button>
        </form>
        {me.isPending && <p role="status">Checking your saved session…</p>}
        {me.isError && !(me.error instanceof RequestError && me.error.status===401) && <p role="alert">{message(me.error)} <button onClick={()=>me.refetch()}>Retry</button></p>}
      </section> : <>
      {title ? <section className={'feature detail '+title.theme}>
        <button className="back" onClick={()=>{router.push('/discover');setPlayback(undefined);void catalog.refetch()}}>Back to discovery</button>
        <p className="eyebrow">{title.category}</p><h1>{title.title}</h1><p className="lede">{title.description}</p>
        {playback ? <video ref={video} autoPlay controls playsInline src={playback.url} onLoadedMetadata={event=>{event.currentTarget.currentTime=Math.min(playback.seconds,event.currentTarget.duration||0)}} onTimeUpdate={event=>{if(Date.now()-lastSave.current>=5000){lastSave.current=Date.now();void save(event.currentTarget.currentTime,playback.id)}}} onPause={event=>void save(event.currentTarget.currentTime,playback.id)} onSeeked={event=>void save(event.currentTarget.currentTime,playback.id)} onError={()=>setError('Playback was interrupted. Return to discovery and try again.')}/> :
          <button className="primary" disabled={!title.playable||busy} onClick={()=>action(async()=>{setPlayback(await request<Playback>('/playback/'+title.id,'POST'));lastSave.current=Date.now()})}>{!title.playable?'Processing media':title.seconds?'Resume playback':'Play film'}</button>}
        {lists.data?.length ? <form className="inline" onSubmit={event=>{const values=data(event);void action(async()=>{await request('/playlists/'+values.get('playlist')+'/items/'+title.id,'PUT');await lists.refetch()},'Added to playlist.')}}><label>Save to playlist<select name="playlist">{lists.data.map(list=><option value={list.id} key={list.id}>{list.name}</option>)}</select></label><button disabled={busy}>Add</button></form> : <button onClick={()=>navigate('Playlists')}>Create a playlist to save this film</button>}
      </section> : view==='Discover' ? <>
        {featured && !search && !category && page===1 && <section className={'feature '+featured.theme}><p className="eyebrow">Featured · {featured.category}</p><h1>{featured.title}</h1><p className="lede">{featured.description}</p><button className="primary" onClick={()=>show(featured)}>Explore film</button></section>}
        <section className="shelf"><div className="shelf-head"><h2>Explore the collection</h2><form className="inline" onSubmit={event=>{event.preventDefault();setSearch(searchInput.trim());setPage(1)}}><label>Search titles<input value={searchInput} onChange={event=>setSearchInput(event.target.value)} type="search" maxLength={100}/></label><button>Search</button><label>Category<select value={category} onChange={event=>{setCategory(event.target.value);setPage(1)}}><option value="">All categories</option>{catalog.data?.categories.map(item=><option key={item}>{item}</option>)}</select></label></form></div>
        {catalog.isPending ? <p role="status">Loading the collection…</p> : catalog.isError ? <p role="alert">{message(catalog.error)} <button onClick={()=>catalog.refetch()}>Retry</button></p> : !cards.length ? <p>No titles match your filters.</p> : <div className="grid">{cards.map(item=><button className="card" key={item.id} onClick={()=>show(item)}><Image className={'poster '+item.theme} src={'/api/v1/thumbnails/'+item.id} alt="" unoptimized width={640} height={360} sizes="(max-width: 700px) 85vw, 30vw" onError={event=>{event.currentTarget.style.display='none'}}/><strong>{item.title}</strong><span>{item.category}{item.seconds?' · Continue watching':''}</span></button>)}</div>}
        {(page>1||catalog.data?.next)&&<div className="inline"><button disabled={page<=1} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page}</span><button disabled={!catalog.data?.next} onClick={()=>setPage(page+1)}>Next</button></div>}</section>
        {!!recommendations.data?.items.length && <section className="shelf"><h2>Recommended for you</h2><div className="grid">{recommendations.data.items.map(item=><button className="card" key={item.id} onClick={()=>show(item)}><Image className={'poster '+item.theme} src={'/api/v1/thumbnails/'+item.id} alt="" unoptimized width={640} height={360} sizes="(max-width: 700px) 85vw, 30vw" onError={event=>{event.currentTarget.style.display='none'}}/><strong>{item.title}</strong><span>{item.category}</span></button>)}</div></section>}
      </> : view==='History' ? <section className="shelf"><h1>Watch history</h1><QueryStatus query={history} empty="Your watch history is empty."/><div className="grid">{history.data?.map(item=><button className="card" key={item.id} onClick={()=>show(item)}><Image className="poster" src={'/api/v1/thumbnails/'+item.id} alt="" unoptimized width={640} height={360} sizes="(max-width: 700px) 85vw, 30vw"/><strong>{item.title}</strong><span>{item.seconds?`Resume at ${Math.floor(item.seconds/60)} min`:''}</span></button>)}</div></section>
      : view==='Devices' ? <section className="shelf"><h1>Signed-in devices</h1><QueryStatus query={devices} empty="No devices."/>{devices.data?.map(device=><article className="panel row" key={device.id}><div><h2>{device.current?'This device':'StreamSphere device'}</h2><p>{device.revoked_at?'Signed out':new Date(device.created_at).toLocaleString()}</p></div>{!device.current&&!device.revoked_at&&<button disabled={busy} onClick={()=>action(async()=>{await request('/devices/'+device.id,'DELETE');await devices.refetch()},'Device signed out.')}>Sign out device</button>}</article>)}</section>
      : view==='Playlists' ? <section className="shelf"><h1>Playlists</h1><form className="inline" onSubmit={event=>{const values=data(event);void action(async()=>{await request('/playlists','POST',{name:values.get('name')});await lists.refetch()},'Playlist created.')}}><label>Playlist name<input name="name" required maxLength={80}/></label><button className="primary" disabled={busy}>Create playlist</button></form>
        <QueryStatus query={lists} empty="You have no playlists yet."/>
        {lists.data?.map(list=><article className="panel" key={list.id}><h2>{list.name}</h2><form className="inline" onSubmit={event=>{const values=data(event);void action(async()=>{await request('/playlists/'+list.id,'PATCH',{name:values.get('name')});await lists.refetch()},'Playlist renamed.')}}><label>New name<input name="name" defaultValue={list.name} required maxLength={80}/></label><button disabled={busy}>Rename</button><button type="button" disabled={busy} onClick={()=>action(async()=>{await request('/playlists/'+list.id,'DELETE');await lists.refetch()},'Playlist deleted.')}>Delete playlist</button></form>
        {list.items.length===0 && <p>No films in this playlist.</p>}{list.items.map(item=><div className="row" key={item.id}><span>{item.title}</span><button disabled={busy} onClick={()=>action(async()=>{await request('/playlists/'+list.id+'/items/'+item.id,'DELETE');await lists.refetch()},'Film removed.')}>Remove</button></div>)}</article>)}</section>
      : view==='Account' ? <section className="shelf"><h1>Account</h1><article className="panel"><p>{me.data.email}</p><p>Role · {me.data.role}</p><p>Subscription · {me.data.subscription?.state||'None'}</p>{me.data.subscription && <p>Expires · {new Date(me.data.subscription.expires_at).toLocaleDateString()}</p>}<button disabled={busy||me.data.subscription?.state!=='active'} onClick={()=>action(async()=>{await request('/subscription/cancel','POST');await me.refetch();await cache.invalidateQueries()},'Subscription canceled.')}>Cancel subscription</button> {process.env.NODE_ENV==='development'&&paddleConfig.isError&&<button disabled={busy} onClick={()=>action(async()=>{
        const key=renewalKey||crypto.randomUUID()
        setRenewalKey(key)
        await request('/subscription/dev-checkout','POST',undefined,{'Idempotency-Key':key})
        setRenewalKey('')
        await me.refetch()
      },'Sandbox subscription renewed.')}>Renew sandbox subscription</button>} {me.data.subscription?.state==='active'?<p>Recurring subscription renewals are managed by the payment provider.</p>:<button className="primary" disabled={busy||!!paddleConfig.isPending} onClick={()=>action(async()=>{const key=renewalKey||crypto.randomUUID();setRenewalKey(key);const checkout=await request<{provider?:string;transactionId?:string;url?:string}>('/subscription/checkout','POST',undefined,{'Idempotency-Key':key});if(checkout.provider==='paddle'){if(!window.Paddle||!paddleConfig.data)throw new Error('Paddle checkout is still loading. Try again.');paddleBaseline.current=me.data?.subscription?.expires_at||'';window.Paddle.Checkout.open({transactionId:checkout.transactionId!,settings:{displayMode:'overlay',theme:'light',successUrl:paddleConfig.data.successUrl}});setRenewalKey('');return}if(checkout.url)window.location.assign(checkout.url);else throw new Error('Checkout could not be opened.')})}>{me.data.subscription?'Renew with Paddle sandbox':'Subscribe with Paddle sandbox'}</button>}{!paddleConfig.data&&<button disabled={busy} onClick={()=>action(async()=>{const key=renewalKey||crypto.randomUUID();setRenewalKey(key);const checkout=await request<{url:string}>('/subscription/checkout','POST',undefined,{'Idempotency-Key':key});if(checkout.url)window.location.assign(checkout.url)})}>Stripe sandbox checkout</button>} <button onClick={()=>action(async()=>{await request('/logout','POST');cache.removeQueries();navigate('Discover');await me.refetch()})} disabled={busy}>Sign out</button></article></section>
      : view==='Studio' ? <section className="shelf"><h1>Content studio</h1><p className="lede">Create a film, save its details, upload a video, wait for processing to finish, then publish it to viewers.</p><form className="panel" onSubmit={event=>{event.preventDefault();const form=event.currentTarget;const parsed=contentSchema.safeParse(Object.fromEntries(new FormData(form)));if(!parsed.success){setError(parsed.error.issues[0]?.message||'Check the content details.');return}void action(async()=>{const created=await request<Title>('/editor/content','POST',parsed.data);setCreatedIds(ids=>[created.id,...ids]);form.reset();await staff.refetch()},'Draft created. Upload a video to it below.')}}><h2>1. Create a film draft</h2><label>Title<input name="title" required maxLength={120}/></label><label>Category<input name="category" required maxLength={50}/></label><label>Description<textarea name="description" required maxLength={2000}/></label><button type="submit" className="primary" disabled={busy}>Create draft</button></form>
        <div className="toolbar" role="search"><label>Find a film<input type="search" value={studioSearch} maxLength={100} onChange={event=>setStudioSearch(event.target.value)}/></label><label>Status<select value={studioFilter} onChange={event=>setStudioFilter(event.target.value)}><option value="all">All films</option><option value="published">Published</option><option value="draft">Drafts</option><option value="ready">Ready to publish</option><option value="processing">Processing</option><option value="failed">Processing failed</option><option value="none">No video yet</option></select></label><label className="check"><input type="checkbox" checked={showFixtures} onChange={event=>setShowFixtures(event.target.checked)}/>Show automated test drafts</label></div>
        <QueryStatus query={staff} empty="No content yet."/>
        {(()=>{const term=studioSearch.trim().toLowerCase();const items=(staff.data||[]).filter(item=>(showFixtures||!isFixture(item.title)||createdIds.includes(item.id))&&(!term||item.title.toLowerCase().includes(term)||item.category.toLowerCase().includes(term))&&matchesStudioFilter(item,studioFilter));const hidden=(staff.data||[]).filter(item=>isFixture(item.title)&&!createdIds.includes(item.id)).length;return <><p className="muted" aria-live="polite">{items.length} film{items.length===1?'':'s'} shown{!showFixtures&&hidden?` · ${hidden} automated test draft${hidden===1?'':'s'} hidden`:''}</p>{staff.data&&!items.length&&<p>No films match these filters.</p>}
        {items.map(item=><article className="panel studio-item" key={item.id}><div className="studio-head">{item.has_thumbnail?<Image className={'thumb '+item.theme} src={'/api/v1/thumbnails/'+item.id} alt={'Thumbnail for '+item.title} unoptimized width={320} height={180}/>:<div className={'thumb poster '+item.theme} aria-hidden="true"/>}<div className="studio-meta"><h2>{item.title}</h2><p className="row-tags"><span className={'tag '+(item.published?'ok':'')}>{item.published?'Published':'Draft'}</span><span className={'tag '+mediaTone(item.media_state)}>{mediaLabel(item.media_state)}</span>{isFixture(item.title)&&<span className="tag">Automated test</span>}</p><p className="muted">{item.category}{item.duration?` · ${Math.round(item.duration)} s video`:''}{item.media_attempts?` · ${item.media_attempts} processing attempt${item.media_attempts===1?'':'s'}`:''}</p>{item.media_state==='failed'&&<p className="muted">{item.media_error||'Processing failed.'} Upload a different file, or ask Media Operations to retry.</p>}{!item.published&&item.media_state!=='ready'&&<p className="muted">Viewers cannot play this film until its video is ready.</p>}</div><button className={item.published?'':'primary'} disabled={busy} onClick={()=>action(async()=>{await request('/editor/content/'+item.id,'PATCH',{published:!item.published});await staff.refetch();await catalog.refetch()},item.published?`"${item.title}" unpublished.`:`"${item.title}" published.`)}>{item.published?'Unpublish':'Publish'}</button></div>
        <details><summary>Edit details</summary><form className="inline" onSubmit={event=>{const values=data(event);const parsed=contentSchema.safeParse(Object.fromEntries(values));if(!parsed.success){setError(parsed.error.issues[0]?.message||'Check the content details.');return}void action(async()=>{await request('/editor/content/'+item.id,'PATCH',parsed.data);await staff.refetch()},'Metadata saved.')}}><label>Edit title<input name="title" defaultValue={item.title} required maxLength={120}/></label><label>Category<input name="category" defaultValue={item.category} required maxLength={50}/></label><label>Description<textarea name="description" defaultValue={item.description} required maxLength={2000}/></label><button disabled={busy}>Save metadata</button></form></details>
        <form className="inline" onSubmit={event=>{const values=data(event);void action(async()=>{setUploadProgress({id:item.id,percent:0});try{await uploadWithProgress('/editor/content/'+item.id+'/upload',values,percent=>setUploadProgress({id:item.id,percent}));setUploadProgress({id:item.id,percent:100})}catch(error){setUploadProgress(null);throw error}await staff.refetch()},'Upload accepted for processing.')}}><label>Upload media<input name="media" type="file" accept="video/mp4,video/quicktime,video/webm" required/></label><button disabled={busy}>Upload</button>{uploadProgress?.id===item.id&&<progress aria-label="Upload progress" max={100} value={uploadProgress.percent}>{uploadProgress.percent}%</progress>}<span className="muted">MP4, MOV or WebM, up to 12 MB and 2 minutes.</span></form></article>)}</>})()}</section>
      : view==='Accounts' ? <section className="shelf"><h1>{access==='admin'?'User administration':'Subscription support'}</h1><form className="inline" onSubmit={event=>{event.preventDefault();setAccountPage(1);void accounts.refetch()}}><label>Search accounts<input value={accountSearch} maxLength={100} onChange={event=>setAccountSearch(event.target.value)}/></label><button>Search</button></form><QueryStatus query={{...accounts,data:accounts.data?.items}} empty="No accounts found."/>
        {accounts.data?.items.map(account=><article className="panel" key={account.id}><h2>{account.email}</h2><p>Role · {roleLabel(account.role)} · Subscription · {account.state||'None'} · {account.enabled?'Entitled':'Access disabled'}</p><div className="inline"><button disabled={busy} onClick={()=>action(async()=>{await request('/support/accounts/'+account.id,'PUT',{enabled:!account.enabled});await accounts.refetch()},'Entitlement updated.')}>{account.enabled?'Expire access':'Grant 30 days'}</button>{access==='admin'&&account.email!==me.data.email&&<label>Role<select value={account.role} disabled={busy} onChange={event=>{const role=event.target.value;void action(async()=>{await request('/admin/accounts/'+account.id,'PATCH',{role});await accounts.refetch()},'Role updated.')}}>{roles.map(role=><option key={role}>{role}</option>)}</select></label>}</div></article>)}<div className="inline"><button disabled={accountPage<=1} onClick={()=>setAccountPage(accountPage-1)}>Previous</button><span>Page {accountPage}</span><button disabled={!accounts.data?.next} onClick={()=>setAccountPage(accountPage+1)}>Next</button></div></section>
      : <section className="shelf"><h1>Media operations</h1><p className="lede">Monitor FFmpeg processing jobs. The list refreshes every 4 seconds.</p><div className="toolbar"><label>Job state<select value={jobFilter} onChange={event=>setJobFilter(event.target.value)}><option value="">All jobs</option><option value="queued">Queued</option><option value="running">Running</option><option value="retry">Waiting to retry</option><option value="failed">Failed</option><option value="ready">Ready</option></select></label><p className="muted" aria-live="polite">{jobs.data?`${jobs.data.length} job${jobs.data.length===1?'':'s'} · updated ${new Date(jobs.dataUpdatedAt).toLocaleTimeString()}`:''}</p></div><QueryStatus query={jobs} empty="No processing jobs match this filter."/>
        {jobs.data?.map(job=><article className="panel" key={job.id}><div className="row"><div><h2>{job.title}</h2><p className="row-tags"><span className={'tag '+mediaTone(job.state)}>{mediaLabel(job.state)}</span><span className="tag">{job.attempts} of 3 attempts</span><span className="tag">{job.published?'Published':'Draft'}</span></p>{job.error&&<p className="muted">Error · {job.error}</p>}</div>{job.state==='failed'&&<button className="primary" disabled={busy} onClick={()=>action(async()=>{await request('/jobs/'+job.id+'/retry','POST');await jobs.refetch()},'Job queued again.')}>Retry job</button>}</div><details><summary>Job details</summary><dl className="facts"><dt>Job ID</dt><dd>{job.id}</dd><dt>{job.state==='retry'||job.state==='queued'?'Next attempt':'Last scheduled'}</dt><dd>{new Date(job.available_at).toLocaleString()}</dd>{job.state==='running'&&job.lease_until&&<><dt>Lease until</dt><dd>{new Date(job.lease_until).toLocaleString()}</dd></>}<dt>Output</dt><dd>{job.duration?`${Math.round(job.duration)} s${job.metadata?.width?` · source ${job.metadata.width}×${job.metadata.height}`:''} · 480p H.264 MP4`:'No rendition yet'}</dd><dt>Thumbnail</dt><dd>{job.has_thumbnail?'Generated':'Not generated'}</dd></dl></details></article>)}</section>}
      </>}
    </main><footer>StreamSphere</footer>
  </>
}

export function QueryStatus({query,empty}:{query:{isPending:boolean;isError:boolean;error:unknown;data?:unknown[];refetch:()=>unknown};empty:string}){
  if(query.isPending) return <p role="status">Loading…</p>
  if(query.isError) return <p role="alert">{message(query.error)} <button onClick={()=>query.refetch()}>Retry</button></p>
  return query.data?.length ? null : <p>{empty}</p>
}

const fixturePattern=/^(Prompt \d+ (upload|draft)|Processing check|E2E )/i
function isFixture(title:string){return fixturePattern.test(title)}
function roleLabel(role:string){return ({viewer:'Viewer',editor:'Content editor',operations:'Media operations',support:'Subscription support',admin:'Administrator'} as Record<string,string>)[role]||role}
function mediaLabel(state?:string|null){return ({queued:'Queued for processing',running:'Processing',retry:'Waiting to retry',failed:'Processing failed',ready:'Video ready'} as Record<string,string>)[state||'']||'No video yet'}
function mediaTone(state?:string|null){return state==='ready'?'ok':state==='failed'?'bad':state?'busy':''}
function matchesStudioFilter(item:Title,filter:string){switch(filter){case 'published':return item.published;case 'draft':return !item.published;case 'ready':return !item.published&&item.media_state==='ready';case 'processing':return ['queued','running','retry'].includes(item.media_state||'');case 'failed':return item.media_state==='failed';case 'none':return !item.media_state;default:return true}}
