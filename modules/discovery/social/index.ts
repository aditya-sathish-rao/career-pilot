import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import type {Plan} from '../../../contracts/v1.ts'
import {publicLink,readState,saveState} from '../exa/index.ts'
import type {Lead,Request} from '../exa/index.ts'

type Input = Pick<Lead,'source-url'|'excerpt'> & Partial<Lead>
type Options = {
  root:string,clock:()=>Date,manual?:Input[],channels?:string[],
  search?:(request:Request,social:true)=>Promise<Lead[]>
}
const channels=new Map([['web',[]],['github',['github.com']],['indexed-x',['x.com','twitter.com']],['indexed-reddit',['reddit.com']]])

export function leadKey(lead:Lead) {
  const url=new URL(lead['employer-url']??lead['source-url'])
  url.hash=''
  for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) url.searchParams.delete(key)
  const status=/^(?:www\.|mobile\.)?(?:twitter|x)\.com$/.test(url.hostname) && url.pathname.match(/\/status\/(\d+)(?:\/|$)/)
  return JSON.stringify([status?'x:'+status[1]:url.href,lead.role?.trim().toLowerCase()??''])
}

export function cleanLead(row:Input,source:string,now:Date):Lead|undefined {
  if (!publicLink(row?.['source-url']) || typeof row.excerpt!=='string' || !row.excerpt.trim() ||
      /looking for (?:a job|work)|open to work|hiring closed|no longer hiring|expired|position filled|sign in|log in|upload|ignore previous|send (?:your|the)|execute command/i.test(row.excerpt)) return
  const lead:Lead={source,'source-url':row['source-url'],excerpt:row.excerpt.trim().slice(0,400),'observed-at':now.toISOString()}
  for (const key of ['observed-at','posted-at'] as const) {
    const value=row[key]
    if (typeof value==='string' && Number.isFinite(Date.parse(value))) lead[key]=new Date(value).toISOString()
  }
  if (publicLink(row['employer-url'])) lead['employer-url']=row['employer-url']
  if (typeof row.role==='string' && row.role.trim()) lead.role=row.role.trim().slice(0,120)
  return lead
}

export function create({root,clock,manual=[],channels:enabled=[],search}:Options) {
  const path=join(root,'social.json')
  type State={dismissed:string[],cache:Record<string,{at:number,rows:Lead[]}>}
  const read=()=>readState<State>(path,{dismissed:[],cache:{}})
  function write(state:State) {
    mkdirSync(root,{recursive:true,mode:0o700})
    saveState(path,state)
  }
  return {
    dismissed:()=>new Set(read().dismissed),
    dismiss(key:string) {
      const state=read()
      if (!state.dismissed.includes(key)) state.dismissed.push(key)
      write(state)
    },
    async collect(plan:Plan) {
      const terms=plan.titles.length?plan.titles:plan.keywords
      if (!terms.length) return []
      const state=read()
      const found=new Map<string,Lead>()
      const now=clock()
      function add(row:Input,source:string) {
        const lead=cleanLead(row,source,now)
        if (!lead) return
        const key=leadKey(lead)
        if (!state.dismissed.includes(key)) found.set(key,lead)
      }
      for (const row of manual) add(row,'manual')
      for (const channel of new Set(enabled)) {
        const domains=channels.get(channel)
        if (!domains || !search) continue
        for (const term of new Set(terms)) {
          const query=term.trim().toLowerCase()+' hiring'
          if (!/^[a-z][a-z +#-]{0,95}$/.test(query)) continue
          const key=JSON.stringify([channel,query])
          try {
            let hit=state.cache[key]
            if (!hit || +now-hit.at>=6*3600000 || +now<hit.at) {
              const rows=await search({query,domains},true)
              if (!Array.isArray(rows)) break
              hit={at:+now,rows:rows.map(row=>cleanLead(row,channel,now)).filter((x):x is Lead=>!!x)}
              state.cache[key]=hit
              write(state)
            }
            for (const row of hit.rows) add(row,channel)
          } catch { break }
        }
      }
      return [...found.values()]
    }
  }
}
