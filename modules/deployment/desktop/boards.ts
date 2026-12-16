import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {identify} from '../../discovery/portals/index.ts'
import {excluded} from './preferences.ts'
import type {Listing,Preferences} from './preferences.ts'

const pin='51f070815866c31d53b59750bc60e1df2cb54af3'
const hosts:Record<string,string>={greenhouse:'boards-api.greenhouse.io',lever:'api.lever.co',ashby:'api.ashbyhq.com'}
type Entry={name:string,careers_url:string,enabled?:boolean}
export type Board={name:string,careers_url:string,provider:string,key:string}
type Raw=Listing & {url:string,listingIdentity?:{ats_provider:string,board_slug:string,posting_id:string},postedAt?:number}
export type Opening=Listing & {id:string,url:string,board:Board,postedAt?:number}
type Reader=(url:string)=>Promise<unknown>
type Provider={fetch:(entry:Entry,ctx:{fetchJson:Reader})=>Promise<Raw[]>}

export async function loadProviders(checkout:string) {
  const git=(...args:string[])=>execFileSync('/usr/bin/git',['-C',checkout,...args],{encoding:'utf8',env:{PATH:'/usr/bin:/bin',TMPDIR:'/private/tmp'},stdio:['ignore','pipe','pipe']}).trim()
  if (git('rev-parse','HEAD')!==pin || git('status','--porcelain','--untracked-files=no','--','providers','lib','templates/portals.example.yml'))
    throw Error('Career-Ops board adapters changed. Review the checkout before scanning.')
  const providers:Record<string,Provider>={}
  for (const id of Object.keys(hosts)) {
    const file=pathToFileURL(join(checkout,'providers',id+'.mjs'))
    providers[id]=(await import(file.href)).default
  }
  return providers
}

export function boards(entries:Entry[],prefs:Preferences) {
  const unique=new Map<string,Board>()
  for (const entry of entries) {
    if (typeof entry?.name!=='string' || !entry.name.trim() || entry.enabled===false || excluded(prefs,entry.name)) continue
    const board=identify(entry.careers_url)
    if (!board || (entry.enabled!==undefined && entry.enabled!==true)) continue
    if (!unique.has(board.key)) unique.set(board.key,{...board,name:entry.name})
  }
  return [...unique.values()]
}

export async function publicJson(url:string) {
  const response=await fetch(url,{method:'GET',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(18000)})
  if (!response.ok || !response.body) throw Error('board-unavailable')
  const chunks:Uint8Array[]=[]
  let size=0
  for await (const chunk of response.body) {
    size+=chunk.length
    if (size>24*1024*1024) throw Error('board-too-large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function readBoard(board:Board,provider:Provider,read:Reader):Promise<Opening[]> {
  const slug=new URL(board.careers_url).pathname.slice(1)
  const feed=async(url:string)=>{
    const u=new URL(url)
    if (u.origin!=='https://'+hosts[board.provider] || u.username || u.password || !u.pathname.split('/').includes(slug))
      throw Error('unexpected-board')
    const data=await read(u.href) as {jobs?:{isListed?:boolean}[]}
    if (board.provider==='ashby' && Array.isArray(data?.jobs))
      return {...data,jobs:data.jobs.filter((j:{isListed?:boolean})=>j?.isListed!==false)}
    return data
  }
  const rows=await provider.fetch({name:board.name,careers_url:board.careers_url},{fetchJson:feed})
  const openings:Opening[]=[]
  for (const row of rows) {
    const identity=row?.listingIdentity
    if (!identity || identity.ats_provider!==board.provider || identity.board_slug!==slug ||
        !/^[a-zA-Z0-9_-]{1,120}$/.test(identity.posting_id) || row.company!==board.name ||
        ![row.title,row.description].every(v=>typeof v==='string' && !!v.trim())) continue
    const ref=identify(row.url)
    if (!ref || ref.key!==board.key) continue
    const url=new URL(row.url)
    const expected='/'+slug+(board.provider==='greenhouse'?'/jobs/':'/')+identity.posting_id
    if (url.pathname.replace(/\/$/,'')!==expected) continue
    openings.push({...row,board,id:board.key+':'+identity.posting_id,url:url.origin+expected})
  }
  return openings
}
