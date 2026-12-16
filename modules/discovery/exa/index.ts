import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'

export type Lead = {
  source:string, 'source-url':string, excerpt:string, 'observed-at':string,
  'posted-at'?:string, 'employer-url'?:string, role?:string
}
export type Request = {query:string, domains?:string[], location?:string}
type Packet = {query:string, type:'lite', numResults:number, includeDomains?:string[], userLocation?:string}
type Options = {
  root:string, clock:()=>Date, approved:string[], domains:string[], locations?:string[],
  transport:(packet:Packet,signal:AbortSignal)=>Promise<unknown>, limit?:number, timeoutMs?:number
}
type Hit = {url:string,title:string,verified:boolean}
type Ledger = {day:string,calls:number,social:number,cache:Record<string,{at:number,rows:Hit[]}>}

export function readState<T>(path:string, initial:T):T {
  try { return JSON.parse(readFileSync(path,'utf8')) }
  catch(error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return initial
    throw Error('state-unavailable')
  }
}

export function saveState(path:string, data:unknown) {
  const temp = path+'.'+randomUUID()
  writeFileSync(temp,JSON.stringify(data),{mode:0o600,flag:'wx',flush:true})
  renameSync(temp,path)
}

export function publicLink(value:unknown):value is string {
  if (typeof value !== 'string' || value.length>2048 || !URL.canParse(value)) return false
  const u=new URL(value)
  return u.protocol==='https:' && !u.username && !u.password && !u.port &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) && !/\.(local|internal|localhost|lan)$/.test(u.hostname)
}

function normalize(value:string) {
  return value.trim().toLowerCase().replace(/\s+/g,' ')
}

function parse(rows:unknown):Hit[] {
  if (!Array.isArray(rows) || rows.length>5) throw Error('invalid-results')
  return rows.map(row=>{
    if (!publicLink(row?.url) || typeof row.title!=='string' || !row.title.trim()) throw Error('invalid-hit')
    return {url:row.url,title:row.title.trim().slice(0,400),verified:row.verified===true}
  })
}

export function create(options:Options) {
  const {root,clock,transport,limit=10,timeoutMs=5000}=options
  const path=join(root,'exa.json')
  const approved=new Set(options.approved.map(normalize))
  const stats={calls:0,hits:0,stopped:false,'social-limited':false}
  async function lookup(request:Request, research:boolean, social:boolean) {
    const query=normalize(request.query)
    const domains=[...new Set((request.domains??[]).map(normalize))].sort()
    const location=request.location?.toUpperCase()
    if (!approved.has(query) || !/^[a-z][a-z +#-]{0,95}$/.test(query) ||
        domains.some(d=>!options.domains.includes(d) || !publicLink('https://'+d) || new URL('https://'+d).hostname!==d) ||
        (location && (!/^[A-Z]{2}$/.test(location) || !options.locations?.includes(location)))) return []
    const packet:Packet={query,type:'lite',numResults:5}
    if (domains.length) packet.includeDomains=domains
    if (location) packet.userLocation=location
    const key=JSON.stringify([research?'research':'search',packet])
    const now=clock()
    const day=now.toISOString().slice(0,10)
    const ledger=readState<Ledger>(path,{day,calls:0,social:0,cache:{}})
    if (!/^\d{4}-\d\d-\d\d$/.test(ledger.day) || ledger.day>day ||
        ![ledger.calls,ledger.social].every(n=>Number.isSafeInteger(n)&&n>=0) ||
        !ledger.cache || typeof ledger.cache!=='object' || Array.isArray(ledger.cache)) throw Error('invalid-ledger')
    if (day>ledger.day) Object.assign(ledger,{day,calls:0,social:0})
    const hit=ledger.cache[key]
    if (hit && +now>=hit.at && +now-hit.at<(research?72:12)*3600000) {
      stats.hits++
      return parse(hit.rows).map(row=>({...row,at:new Date(hit.at).toISOString()}))
    }
    if (stats.stopped || !Number.isInteger(limit) || ledger.calls>=Math.min(limit,10)) {
      stats.stopped=true
      return []
    }
    if (social && ledger.social>=5) {
      stats['social-limited']=true
      return []
    }
    mkdirSync(root,{recursive:true,mode:0o700})
    ledger.calls++
    if (social) ledger.social++
    saveState(path,ledger)
    stats.calls++
    const controller=new AbortController()
    let timer:NodeJS.Timeout|undefined
    try {
      const timeout=new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>{controller.abort(); reject(Error('timeout'))},timeoutMs)
      })
      const rows=parse(await Promise.race([transport(packet,controller.signal),timeout]))
      const latest=readState<Ledger>(path,ledger)
      latest.cache[key]={at:+now,rows}
      for (const [k,v] of Object.entries(latest.cache)) if (+now-v.at>=72*3600000) delete latest.cache[k]
      saveState(path,latest)
      return rows.map(row=>({...row,at:now.toISOString()}))
    } finally { clearTimeout(timer) }
  }
  async function safeLookup(request:Request,research:boolean,social:boolean) {
    try { return await lookup(request,research,social) }
    catch { stats.stopped=true; return [] }
  }
  return {
    stats,
    async search(request:Request,social=false):Promise<Lead[]> {
      const rows=await safeLookup(request,false,social)
      return rows.map(r=>({source:'exa','source-url':r.url,excerpt:r.title,'observed-at':r.at}))
    },
    async research(domain:string,topic:string) {
      const rows=await safeLookup({query:topic,domains:[domain]},true,false)
      return rows.filter(r=>r.verified && new URL(r.url).hostname===domain)
        .map(r=>({'company-domain':domain,'source-url':r.url,excerpt:r.title,'retrieved-at':r.at}))
    }
  }
}
