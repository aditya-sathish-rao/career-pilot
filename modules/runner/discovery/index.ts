import {join} from 'node:path'
import {mkdirSync} from 'node:fs'
import type {Plan,Job} from '../../../contracts/v1.ts'
import {create as snapshot} from '../../discovery/index.ts'
import {publicLink,readState,saveState} from '../../discovery/exa/index.ts'
import type {Lead,Request} from '../../discovery/exa/index.ts'
import {cleanLead,leadKey} from '../../discovery/social/index.ts'
import {covered,proposeBoard} from '../../discovery/portals/index.ts'
import type {Board,Tracked,Outcomes} from '../../discovery/portals/index.ts'

type Confirmation={verified:boolean,open:boolean,job:Job,board?:Board}
type Options={
  root:string,clock:()=>Date,
  nativeScan:(plan:Plan)=>Promise<{jobs:Job[],outcomes?:Outcomes}>,
  confirmPosting:(lead:Lead)=>Promise<Confirmation|null>,
  collect?:(plan:Plan)=>Promise<Lead[]>,dismissed?:()=>Set<string>,
  search?:(request:Request)=>Promise<Lead[]>,queries?:(Request & {board?:string})[],
  stats?:{calls:number,hits:number},tracked?:Tracked[],exclusions?:string[]
}
type Proposal=NonNullable<ReturnType<typeof proposeBoard>>
type State={pending:Record<string,Lead>,origins:Record<string,Lead[]>}
function emptyReport() {
  return {counts:{'paid-calls':0,'cache-hits':0,'skipped-board-queries':0,'confirmed-jobs':0,
    'unresolved-leads':0,'new-leads':0,duplicates:0,conflicts:0,unavailable:0,additions:0},
    leads:[] as (Lead & {key:string})[],proposals:[] as Proposal[]}
}

function valid(job:Job) {
  return publicLink(job?.url) && [job.id,job.title,job.description,job.company].every(
    s=>typeof s==='string' && s.trim()===s && s.length>0 && !s.includes('\0'))
}

export function create(options:Options) {
  const {root,clock,search,collect,tracked=[],exclusions=[]}=options
  const path=join(root,'discovery.json')
  let report=emptyReport()
  async function scan(plan:Plan) {
    report=emptyReport()
    const {counts,proposals}=report
    if (!plan.titles.length && !plan.keywords.length) return []
    const native=await options.nativeScan(plan)
    if (!search && !collect) return native.jobs
    let state:State
    let dismissed:Set<string>
    try {
      state=readState<State>(path,{pending:{},origins:{}})
      if (!state.pending || !state.origins) throw Error('invalid-discovery-state')
      dismissed=options.dismissed?.()??new Set<string>()
      for (const key of dismissed) delete state.pending[key]
    } catch {
      counts.unavailable++
      return native.jobs
    }
    const leads=new Map<string,Lead[]>()
    async function gather(fetch:()=>Promise<Lead[]>,source?:string) {
      try {
        for (const row of await fetch()) {
          const lead=cleanLead(row,source??row.source??'manual',clock())
          if (!lead) continue
          const key=leadKey(lead)
          if (!dismissed.has(key)) leads.set(key,[...leads.get(key)??[],lead])
        }
      } catch { counts.unavailable++ }
    }
    if (collect) await gather(()=>collect(plan))
    const active=new Set([...plan.titles,...plan.keywords].map(t=>t.toLowerCase()))
    const seen=new Set<string>()
    if (search) for (const {board,...request} of options.queries??plan.queries.map(query=>({query,board:undefined}))) {
      if (!active.has(request.query.toLowerCase())) continue
      const key=JSON.stringify([board,request.query.toLowerCase(),request.location,[...request.domains??[]].sort()])
      if (seen.has(key)) continue
      seen.add(key)
      if (covered(board,native.outcomes??{})) { counts['skipped-board-queries']++; continue }
      await gather(()=>search(request),'exa')
    }
    const verified:{key:string,lead:Lead,job:Job,board?:Board}[]=[]
    for (const [key,sources] of leads) {
      const lead=sources[0]
      try {
        const result=await options.confirmPosting(structuredClone(lead))
        if (result?.verified===true && result.open===false) {
          delete state.pending[key]
          continue
        }
        if (result?.verified===true && result.open===true && valid(result.job)) {
          verified.push({key,lead,job:result.job,board:result.board})
          continue
        }
      } catch { counts.unavailable++ }
      if (!state.pending[key]) counts['new-leads']++
      state.pending[key]??=lead
    }
    const records=[...native.jobs,...verified.map(v=>v.job)]
    const port=snapshot({records})
    const candidates=await port.scan(plan)
    const blocked=new Set(port.conflicts().flatMap(c=>c.records.map(r=>r.id)))
    const jobs=candidates.filter(j=>!blocked.has(j.id))
    counts.conflicts=blocked.size
    const ids=new Set(jobs.map(j=>j.id))
    const nativeIds=new Set(native.jobs.map(j=>j.id))
    counts.additions=jobs.filter(j=>!nativeIds.has(j.id)).length
    counts.duplicates=records.filter(j=>ids.has(j.id)).length-jobs.length
    counts['confirmed-jobs']=jobs.length
    for (const {key,job,board} of verified) {
      if (!ids.has(job.id)) continue
      delete state.pending[key]
      const origins=state.origins['job:'+job.id]??=[]
      for (const lead of leads.get(key)??[]) {
        if (!origins.some(item=>item.source===lead.source && item['source-url']===lead['source-url'])) origins.push(lead)
      }
      if (board && board.company===job.company && board.url===job.url) {
        const proposal=proposeBoard(board,[...tracked,...proposals],exclusions)
        if (proposal) proposals.push(proposal)
      }
    }
    for (const job of native.jobs) {
      const origins=state.origins['job:'+job.id]??=[]
      if (!origins.some(item=>item.source==='native')) origins.push({source:'native','source-url':job.url,excerpt:job.title,'observed-at':clock().toISOString()})
    }
    report.leads=Object.entries(state.pending).map(([key,lead])=>({...lead,key}))
    counts['unresolved-leads']=report.leads.length
    counts['paid-calls']=options.stats?.calls??0
    counts['cache-hits']=options.stats?.hits??0
    mkdirSync(root,{recursive:true,mode:0o700})
    saveState(path,state)
    return jobs
  }
  return {scan,report:()=>structuredClone(report)}
}
