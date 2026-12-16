import {join} from 'node:path'
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import fixture from '../../../fixtures/rust.json' with {type:'json'}
import type {Model} from '../../../contracts/v1.ts'
import {compile} from '../../profile/index.ts'
import {match} from '../../matching/index.ts'
import {create as drafting} from '../../drafting/index.ts'
import {create as history,readApplicationVersion} from '../../history/index.ts'
import {run} from '../../runner/index.ts'
import {create as discovery} from '../../runner/discovery/index.ts'
import {create as metered} from '../../discovery/exa/index.ts'
import {create as social} from '../../discovery/social/index.ts'
import {samplePdf} from './sample-pdf.ts'
import {updatePortals} from './portals.ts'
export {restore,updatePortals} from './portals.ts'
import {worker} from './worker.ts'
export {worker}

type Flags={exa?:boolean,social?:boolean,research?:boolean,'direct-x'?:boolean,portals?:boolean}
type Scanner=Parameters<typeof discovery>[0]
type Meter=Parameters<typeof metered>[0]
type Configuration=Pick<Scanner,'root'|'clock'|'nativeScan'|'confirmPosting'|'tracked'|'queries'|'exclusions'> &
  Pick<Meter,'approved'|'domains'|'locations'> & {
    flags?:Flags,channels?:string[],manual?:Parameters<typeof social>[0]['manual'],
    access?:Omit<Parameters<typeof worker>[0],'clock'|'enabled'>,
    fixtureTransport?:Meter['transport']
  }

export function configure(options:Configuration) {
  const {clock,root,flags={},access,fixtureTransport,approved,domains,locations}=options
  const transport=access?worker({...access,clock,enabled:flags.exa===true || flags.research===true || flags.social===true}):fixtureTransport
  const x=metered({root,clock,approved,domains,locations,transport:transport??(async()=>{throw Error('unavailable')})})
  const sources=social({root,clock,manual:options.manual,channels:options.channels??['github'],search:x.search})
  const scanner=discovery({
    root,clock,stats:x.stats,nativeScan:options.nativeScan,confirmPosting:options.confirmPosting,
    queries:options.queries,tracked:options.tracked,exclusions:options.exclusions,
    search:flags.exa===true?x.search:undefined,collect:flags.social===true?sources.collect:undefined,
    dismissed:sources.dismissed
  })
  return {
    scan:scanner.scan,
    dismiss:sources.dismiss,
    research:flags.research===true?x.research:async()=>[],
    report() {
      const report=scanner.report()
      report.counts['paid-calls']=x.stats.calls
      report.counts['cache-hits']=x.stats.hits
      return {...report,held:[...(flags['direct-x']?['direct-x']:[]),...(x.stats.stopped?['exa']:[])]}
    }
  }
}

const question='What have you built with Rust?'
const fact=fixture.profile.evidence[0]
const claim={text:fact.text,'evidence-ids':[fact.id]}
const local:Model=async task=>{
  if (task==='match') return {decision:'draft',reason:'project-evidence-match','resume-id':'backend','evidence-ids':['p1']}
  if (task!=='draft') throw Error('manual-only')
  return {resume:[claim],letter:[{...claim,text:'I built a personal HTTP server using Rust and Tokio.'}],
    answers:[{question,answer:claim}]}
}
const board={key:'lever:luna',name:'Luna Labs',provider:'lever',careers_url:'https://jobs.lever.co/luna'}
const opening={...fixture.jobs[0],company:board.name,id:'lever:luna:1',url:board.careers_url+'/1'}
const second={...opening,id:'lever:luna:2',url:board.careers_url+'/2',title:'Systems Engineer'}
const initial='tracked_companies:\n  - name: Example Labs\n    careers_url: https://example.invalid\n'
const appended=initial+'  - name: "Luna Labs"\n    provider: lever\n    careers_url: "https://jobs.lever.co/luna"\n    enabled: true\n'
const mirror='https://mirror.invalid/jobs/1'

export async function dryRun({root,clock,flags={}}:{root:string,clock:()=>Date,flags?:Flags}) {
  const state=join(root,'state'),artifactsRoot=join(root,'artifacts')
  const portalPath=join(root,'portals.yml')
  mkdirSync(root,{recursive:true,mode:0o700})
  if (!existsSync(portalPath)) writeFileSync(portalPath,initial,{mode:0o600,flag:'wx'})
  const config=readFileSync(portalPath,'utf8')
  if (config!==initial && config!==appended) throw Error('unexpected-fixture-config')
  const tracked=config===appended
  const scanner=configure({root:state,clock,flags,approved:['Rust','Rust Developer hiring','Systems Engineer hiring','engineering'],
    domains:['luna.invalid','github.com'],fixtureTransport:async packet=>{
      if (packet.query==='engineering') return [{url:'https://luna.invalid/team',title:'Our team uses Kubernetes.',verified:true}]
      if (packet.query==='rust') return [{url:mirror,title:'Rust Developer at Luna Labs'}]
      if (packet.query==='rust developer hiring') return [{url:'https://github.com/example/example/issues/1',title:'Hiring Rust developers. Details to follow.'}]
      return []
    },
    tracked:tracked?[board]:[],exclusions:fixture.profile['excluded-companies'],
    queries:[{query:'Rust',domains:['luna.invalid'],board:board.key}],
    nativeScan:async()=>({jobs:tracked?[...fixture.jobs,opening,second]:fixture.jobs,outcomes:tracked?{[board.key]:'success'}:{}}),
    confirmPosting:async lead=>lead['source-url']===mirror?{job:opening,verified:true,open:true,
      board:{provider:'lever','board-id':'luna',verified:true,company:opening.company,url:opening.url}}:null})
  const h=history({root:join(root,'history'),artifactsRoot,clock})
  const d=drafting({artifactsRoot,renderer:samplePdf,questions:[question]})
  const result=await run(fixture.profile,{...h,compile,scan:scanner.scan,match,draft:d.draft,notify:async()=>{}},
    local,null,{root:state,artifactsRoot},clock)
  const reviews=[]
  const research=[]
  for (const job of result.jobs) {
    if (!job.digest || job.state!=='pending-owner') continue
    const version=await readApplicationVersion(artifactsRoot,job['job-id'],job.digest)
    if (version.digest!==job.digest) throw Error('stale-digest')
    reviews.push(version)
    if (flags.research && version.record.job.company===board.name && !research.length)
      research.push(...await scanner.research('luna.invalid','engineering'))
  }
  const report=scanner.report()
  let updated=false
  if (flags.portals && report.proposals.length) {
    updated=await updatePortals({root,enabled:true,proposal:report.proposals[0],
      inspect:async()=>({tracked:[{name:'Example Labs'}],exclusions:fixture.profile['excluded-companies']}),
      resolve:async()=>board,approve:(_,after)=>after===appended,validate:async path=>readFileSync(path,'utf8')===appended})
  }
  return {...report,updated,reviews,research,jobs:result.jobs,
    notices:result.notices.filter(n=>n.status==='delivered').length}
}
