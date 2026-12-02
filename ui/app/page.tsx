'use client'
import { FormEvent, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'

const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
const roles=['viewer','editor','operations','support','admin']
type Title={id:string;title:string;description:string;category:string;theme:string;playable:boolean;seconds?:number;published:boolean}
type Account={id:string;email:string;role:string;state:string;enabled:boolean}
type Me={email:string;role:string;subscription?:{state:string;expires_at:string}}
type Catalog={items:Title[];categories:string[];next:boolean}
type Playback={id:string;url:string;seconds:number}
type Playlist={id:string;name:string;items:{id:string;title:string}[]}
type Job={id:string;title:string;state:string;attempts:number;error?:string}
class RequestError extends Error {
  constructor(message:string, readonly status:number){super(message)}
}
async function request<T>(path:string, method='GET', data?:unknown):Promise<T>{
  const init:RequestInit={method,cache:'no-store'}
  if(data instanceof FormData) init.body=data
  else if(data!==undefined){init.headers={'Content-Type':'application/json'};init.body=JSON.stringify(data)}
  const response=await fetch('/api/v1'+path,init)
  if(response.status===204) return undefined as T
  const result=await response.json()
  if(!response.ok) throw new RequestError(result.error || 'The request failed.',response.status)
  return result
}
function message(error:unknown){return error instanceof Error ? error.message : 'Something went wrong.'}
function data(event:FormEvent<HTMLFormElement>){event.preventDefault();return new FormData(event.currentTarget)}
export default function Page(){return <QueryClientProvider client={client}><StreamSphere/></QueryClientProvider>}
function StreamSphere(){
  const cache=useQueryClient()
  const me=useQuery({queryKey:['me'],queryFn:()=>request<Me>('/me'),retry:false,staleTime:Infinity})
  const [view,setView]=useState('Discover')
  const [title,setTitle]=useState<Title>()
  const [playback,setPlayback]=useState<Playback>()
  const [search,setSearch]=useState('')
  const [searchInput,setSearchInput]=useState('')
  const [loginMode,setLoginMode]=useState<'login'|'register'>('login')
  const [category,setCategory]=useState('')
  const [page,setPage]=useState(1)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const lastSave=useRef(0)
  const video=useRef<HTMLVideoElement>(null)
  const catalog=useQuery({queryKey:['catalog',search,category,page],enabled:!!me.data,queryFn:()=>request<Catalog>('/catalog?'+new URLSearchParams({search,category,page:String(page)}))})
  const lists=useQuery({queryKey:['playlists'],enabled:!!me.data && (view==='Playlists'||!!title),queryFn:()=>request<Playlist[]>('/playlists')})
  const staff=useQuery({queryKey:['staff'],enabled:!!me.data && view==='Studio',queryFn:()=>request<Title[]>('/editor/content')})
  const accounts=useQuery({queryKey:['accounts'],enabled:!!me.data && view==='Accounts',queryFn:()=>request<Account[]>('/support/accounts')})
  const jobs=useQuery({queryKey:['jobs'],enabled:!!me.data && view==='Operations',queryFn:()=>request<Job[]>('/jobs'),refetchInterval:4000})
  const recommendations=useQuery({queryKey:['recommendations'],enabled:!!me.data && view==='Discover',queryFn:()=>request<{items:Title[];watch_seconds:number}>('/recommendations')})
  async function action(run:()=>Promise<unknown>, success=''){
    setBusy(true);setError('');setNotice('')
    try{await run();setNotice(success)}
    catch(cause){setError(message(cause))}
    finally{setBusy(false)}
  }
  function navigate(next:string){setView(next);setTitle(undefined);setPlayback(undefined);setError('');setNotice('')}
  async function save(seconds:number,id:string){
    try{await request('/playback/'+id+'/progress','PUT',{seconds})}
    catch(cause){setError(message(cause))}
  }
  function show(item:Title){setTitle(item);setPlayback(undefined);setError('')}
  const access=me.data?.role
  const staffViews=[...(['editor','admin'].includes(access||'')?['Studio']:[]),...(['operations','admin'].includes(access||'')?['Operations']:[]),...(['support','admin'].includes(access||'')?['Accounts']:[])]
  const cards=catalog.data?.items || []
  const featured=cards[0]
  return <>
    <a className="skip" href="#main">Skip to content</a>
    <header><a className="wordmark" href="/">Stream<span>Sphere</span></a>{me.data && <nav aria-label="Main navigation">{['Discover','Playlists','Account',...staffViews].map(item=><button key={item} aria-current={view===item?'page':undefined} onClick={()=>navigate(item)}>{item}</button>)}</nav>}</header>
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
        <button className="back" onClick={()=>{setTitle(undefined);setPlayback(undefined);void catalog.refetch()}}>Back to discovery</button>
        <p className="eyebrow">{title.category}</p><h1>{title.title}</h1><p className="lede">{title.description}</p>
        {playback ? <video ref={video} autoPlay controls playsInline src={playback.url} onLoadedMetadata={event=>{event.currentTarget.currentTime=Math.min(playback.seconds,event.currentTarget.duration||0)}} onTimeUpdate={event=>{if(Date.now()-lastSave.current>=5000){lastSave.current=Date.now();void save(event.currentTarget.currentTime,playback.id)}}} onPause={event=>void save(event.currentTarget.currentTime,playback.id)} onSeeked={event=>void save(event.currentTarget.currentTime,playback.id)} onError={()=>setError('Playback was interrupted. Return to discovery and try again.')}/> :
          <button className="primary" disabled={!title.playable||busy} onClick={()=>action(async()=>{setPlayback(await request<Playback>('/playback/'+title.id,'POST'));lastSave.current=Date.now()})}>{!title.playable?'Processing media':title.seconds?'Resume playback':'Play film'}</button>}
        {lists.data?.length ? <form className="inline" onSubmit={event=>{const values=data(event);void action(async()=>{await request('/playlists/'+values.get('playlist')+'/items/'+title.id,'PUT');await lists.refetch()},'Added to playlist.')}}><label>Save to playlist<select name="playlist">{lists.data.map(list=><option value={list.id} key={list.id}>{list.name}</option>)}</select></label><button disabled={busy}>Add</button></form> : <button onClick={()=>navigate('Playlists')}>Create a playlist to save this film</button>}
      </section> : view==='Discover' ? <>
        {featured && !search && !category && page===1 && <section className={'feature '+featured.theme}><p className="eyebrow">Featured · {featured.category}</p><h1>{featured.title}</h1><p className="lede">{featured.description}</p><button className="primary" onClick={()=>show(featured)}>Explore film</button></section>}
        <section className="shelf"><div className="shelf-head"><h2>Explore the collection</h2><form className="inline" onSubmit={event=>{event.preventDefault();setSearch(searchInput.trim());setPage(1)}}><label>Search titles<input value={searchInput} onChange={event=>setSearchInput(event.target.value)} type="search" maxLength={100}/></label><button>Search</button><label>Category<select value={category} onChange={event=>{setCategory(event.target.value);setPage(1)}}><option value="">All categories</option>{catalog.data?.categories.map(item=><option key={item}>{item}</option>)}</select></label></form></div>
        {catalog.isPending ? <p role="status">Loading the collection…</p> : catalog.isError ? <p role="alert">{message(catalog.error)} <button onClick={()=>catalog.refetch()}>Retry</button></p> : !cards.length ? <p>No titles match your filters.</p> : <div className="grid">{cards.map(item=><button className="card" key={item.id} onClick={()=>show(item)}><div aria-hidden="true" className={'poster '+item.theme}/><strong>{item.title}</strong><span>{item.category}{item.seconds?' · Continue watching':''}</span></button>)}</div>}
        {(page>1||catalog.data?.next)&&<div className="inline"><button disabled={page<=1} onClick={()=>setPage(page-1)}>Previous</button><span>Page {page}</span><button disabled={!catalog.data?.next} onClick={()=>setPage(page+1)}>Next</button></div>}</section>
        {!!recommendations.data?.items.length && <section className="shelf"><h2>Recommended for you</h2><div className="grid">{recommendations.data.items.map(item=><button className="card" key={item.id} onClick={()=>show(item)}><div aria-hidden="true" className={'poster '+item.theme}/><strong>{item.title}</strong><span>{item.category}</span></button>)}</div></section>}
      </> : view==='Playlists' ? <section className="shelf"><h1>Playlists</h1><form className="inline" onSubmit={event=>{const values=data(event);void action(async()=>{await request('/playlists','POST',{name:values.get('name')});await lists.refetch()},'Playlist created.')}}><label>Playlist name<input name="name" required maxLength={80}/></label><button className="primary" disabled={busy}>Create playlist</button></form>
        <QueryStatus query={lists} empty="You have no playlists yet."/>
        {lists.data?.map(list=><article className="panel" key={list.id}><h2>{list.name}</h2><form className="inline" onSubmit={event=>{const values=data(event);void action(async()=>{await request('/playlists/'+list.id,'PATCH',{name:values.get('name')});await lists.refetch()},'Playlist renamed.')}}><label>New name<input name="name" defaultValue={list.name} required maxLength={80}/></label><button disabled={busy}>Rename</button><button type="button" disabled={busy} onClick={()=>action(async()=>{await request('/playlists/'+list.id,'DELETE');await lists.refetch()},'Playlist deleted.')}>Delete playlist</button></form>
        {list.items.length===0 && <p>No films in this playlist.</p>}{list.items.map(item=><div className="row" key={item.id}><span>{item.title}</span><button disabled={busy} onClick={()=>action(async()=>{await request('/playlists/'+list.id+'/items/'+item.id,'DELETE');await lists.refetch()},'Film removed.')}>Remove</button></div>)}</article>)}</section>
      : view==='Account' ? <section className="shelf"><h1>Account</h1><article className="panel"><p>{me.data.email}</p><p>Role · {me.data.role}</p><p>Subscription · {me.data.subscription?.state||'None'}</p>{me.data.subscription && <p>Expires · {new Date(me.data.subscription.expires_at).toLocaleDateString()}</p>}<button disabled={busy||me.data.subscription?.state!=='active'} onClick={()=>action(async()=>{await request('/subscription/cancel','POST');await me.refetch();await cache.invalidateQueries()},'Subscription canceled at the end of its current term.')}>Cancel subscription</button> <button disabled={busy} onClick={()=>action(async()=>{await request('/subscription/dev-checkout','POST',undefined);await me.refetch()},'Sandbox subscription renewed.')}>Renew sandbox subscription</button> <button onClick={()=>action(async()=>{await request('/logout','POST');cache.removeQueries();navigate('Discover');await me.refetch()})} disabled={busy}>Sign out</button></article></section>
      : view==='Studio' ? <section className="shelf"><h1>Content studio</h1><form className="panel" onSubmit={event=>{const form=event.currentTarget;const values=data(event);void action(async()=>{await request('/editor/content','POST',Object.fromEntries(values));form.reset();await staff.refetch()},'Draft created.')}}><h2>Create a draft</h2><label>Title<input name="title" required maxLength={120}/></label><label>Category<input name="category" required maxLength={50}/></label><label>Description<textarea name="description" required maxLength={2000}/></label><button className="primary" disabled={busy}>Create draft</button></form>
        <QueryStatus query={staff} empty="No content yet."/>
        {staff.data?.map(item=><article className="panel" key={item.id}><div className="row"><div><h2>{item.title}</h2><p>{item.published?'Published':'Draft'}</p></div><button disabled={busy} onClick={()=>action(async()=>{await request('/editor/content/'+item.id,'PATCH',{published:!item.published});await staff.refetch();await catalog.refetch()},item.published?'Unpublished.':'Published.')}>{item.published?'Unpublish':'Publish'}</button></div><form className="inline" onSubmit={event=>{const values=data(event);void action(()=>request('/editor/content/'+item.id+'/upload','POST',values),'Upload accepted for processing.')}}><label>Upload media<input name="media" type="file" accept="video/mp4,video/quicktime,video/webm" required/></label><button disabled={busy}>Upload</button></form></article>)}</section>
      : view==='Accounts' ? <section className="shelf"><h1>{access==='admin'?'User administration':'Subscription support'}</h1><QueryStatus query={accounts} empty="No accounts found."/>
        {accounts.data?.map(account=><article className="panel" key={account.id}><h2>{account.email}</h2><p>Subscription · {account.state||'None'} · {account.enabled?'Entitled':'Access disabled'}</p><div className="inline"><button disabled={busy} onClick={()=>action(async()=>{await request('/support/accounts/'+account.id,'PUT',{enabled:!account.enabled});await accounts.refetch()},'Entitlement updated.')}>{account.enabled?'Expire access':'Grant 30 days'}</button>{access==='admin'&&account.email!==me.data.email&&<label>Role<select value={account.role} disabled={busy} onChange={event=>{const role=event.target.value;void action(async()=>{await request('/admin/accounts/'+account.id,'PATCH',{role});await accounts.refetch()},'Role updated.')}}>{roles.map(role=><option key={role}>{role}</option>)}</select></label>}</div></article>)}</section>
      : <section className="shelf"><h1>Media operations</h1><QueryStatus query={jobs} empty="No processing jobs yet."/>
        {jobs.data?.map(job=><article className="panel row" key={job.id}><div><h2>{job.title}</h2><p>{job.state} · {job.attempts} attempt(s)</p>{job.error&&<p>{job.error}</p>}</div>{job.state==='failed'&&<button disabled={busy} onClick={()=>action(async()=>{await request('/jobs/'+job.id+'/retry','POST');await jobs.refetch()},'Job queued again.')}>Retry job</button>}</article>)}</section>}
      </>}
    </main><footer>StreamSphere</footer>
  </>
}

function QueryStatus({query,empty}:{query:{isPending:boolean;isError:boolean;error:unknown;data?:unknown[];refetch:()=>unknown};empty:string}){
  if(query.isPending) return <p role="status">Loading…</p>
  if(query.isError) return <p role="alert">{message(query.error)} <button onClick={()=>query.refetch()}>Retry</button></p>
  return query.data?.length ? null : <p>{empty}</p>
}
